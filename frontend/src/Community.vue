<script setup lang="ts">
import { sessionToken } from './browser-session';
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import { apiJson, errorMessage } from './api';
import { accountRequest, uploadCommunityImage } from './community-api';

type Comment = { id: string; nickname: string; text: string; time?: number; avatar?: string; deleted?: boolean; isAuthor?: boolean; mine?: boolean; canDelete?: boolean; parentCommentId?: string; replyToNickname?: string };
type CommentThread = { key: string; comment: Comment; replies: Comment[]; visibleComments: Comment[]; remaining: number; expanded: boolean };
type Post = Comment & { avatar: string; images: string[]; likes: number; liked: boolean; mine?: boolean; editedAt?: number; comments: Comment[] };
type Board = { code: string; name: string };
type Report = { id: string; key: string; postId: string; targetUser: string; user: string; reason: string; time: number; status: string };
type Notification = { id: string; type: string; text: string; time: number; read: boolean };
type AnalyticsPost = { id: string; text: string; likeCount: number; commentCount: number; score: number; time: number };
type Analytics = { available: boolean; generatedAt?: number; engine?: string; scopes: { scopeKey: string; posts: number; comments: number; likes: number; participants: number; score: number }[]; hotPosts: AnalyticsPost[] };
type RealtimeAnalytics = { enabled: boolean; available: boolean; generatedAt?: number; engine?: string; scopes: { scopeKey: string; windowStart: number; windowEnd: number; posts: number; comments: number; likes: number; participants: number }[] };
const params = new URLSearchParams(location.search);
const loginUrl = '/account/?' + new URLSearchParams({
  panel: 'login',
  returnTo: location.pathname + location.search,
});
const token = shallowRef(sessionToken());
const requestedScope = params.get('scope');
const scopes = [
  { key: 'stock', label: '个股社区' }, { key: 'industry', label: '行业社区' },
  { key: 'region', label: '地区社区' }, { key: 'all', label: '总社区' },
] as const;
const postDay = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' });
const postClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function displayPostTime(timestamp: number) {
  const day = postDay.format(timestamp);
  const label = day === postDay.format() ? '今天' : day;
  return label + ' ' + postClock.format(timestamp);
}
const scope = shallowRef(params.has('secid') ? 'stock' : requestedScope === 'region' || requestedScope === 'industry' ? requestedScope : 'all');
const board = shallowRef(params.get('secid') || params.get('key') || '');
const boards = shallowRef<Board[]>([]);
const text = shallowRef('');
const keyword = shallowRef('');
const sort = shallowRef<'newest' | 'hot' | 'recommended'>('newest');
const files = shallowRef<File[]>([]);
const list = shallowRef<Post[]>([]);
const busy = shallowRef(false);
const loading = shallowRef(false);
const nextCursor = shallowRef<string | null>(null);
const message = shallowRef('');
const commentTo = shallowRef('');
const replyingTo = shallowRef<Comment | null>(null);
const commentText = shallowRef('');
const expandedReplies = shallowRef<Record<string, boolean>>({});
const editingPost = shallowRef('');
const editText = shallowRef('');
const reports = shallowRef<Report[]>([]);
const moderator = shallowRef(false);
const notifications = shallowRef<Notification[]>([]);
const unread = shallowRef(0);
const showNotifications = shallowRef(false);
const follows = shallowRef<string[]>([]);
const activityKind = shallowRef<'posts' | 'comments' | 'likes' | ''>('');
const activity = shallowRef<{ text: string; time: number; kind: string }[]>([]);
const analytics = shallowRef<Analytics>({ available: false, scopes: [], hotPosts: [] });
const realtimeAnalytics = shallowRef<RealtimeAnalytics>({ enabled: false, available: false, scopes: [] });
const selection = computed(() => ({ scope: scope.value, key: scope.value === 'all' ? '' : board.value }));
const selectionReady = computed(() => selection.value.scope === 'all' || Boolean(selection.value.key));
const selectionPrompt = computed(() => scope.value === 'stock' ? '请输入证券代码' : '请选择板块');
function groupComments(comments: Comment[]) {
  const byId = new Map(comments.map(comment => [comment.id, comment]));
  const rootIdFor = (id: string) => {
    let current = byId.get(id);
    const visited = new Set<string>();
    while (current?.parentCommentId) {
      if (visited.has(current.id)) return current.id;
      visited.add(current.id);
      const parent = byId.get(current.parentCommentId);
      if (!parent) return current.id;
      current = parent;
    }
    return current?.id || id;
  };
  const roots = comments.filter(comment => rootIdFor(comment.id) === comment.id);
  const threads = roots.map(comment => ({ comment, replies: [] as Comment[] }));
  const byRoot = new Map(threads.map(thread => [thread.comment.id, thread]));
  for (const comment of comments) {
    const rootId = rootIdFor(comment.id);
    if (rootId === comment.id) continue;
    byRoot.get(rootId)?.replies.push(comment);
  }
  return threads;
}
const commentThreads = computed(() => {
  const byPost = new Map<string, CommentThread[]>();
  for (const post of list.value) {
    byPost.set(post.id, groupComments(post.comments).map(thread => {
      const key = post.id + ':' + thread.comment.id;
      const expanded = Boolean(expandedReplies.value[key]);
      const shownReplies = expanded ? thread.replies : thread.replies.slice(0, 2);
      return { ...thread, key, visibleComments: [thread.comment, ...shownReplies],
        remaining: thread.replies.length - shownReplies.length, expanded };
    }));
  }
  return byPost;
});
let listRequest = 0;
let boardRequest = 0;
let notificationTimer = 0;
let realtimeAnalyticsTimer = 0;
let analyticsRequest = 0;
let realtimeAnalyticsRequest = 0;

async function refresh(append = false) {
  if (append && !nextCursor.value) return;
  const request = ++listRequest;
  const current = selection.value;
  const cursor = append ? nextCursor.value : null;
  if (!append) {
    list.value = [];
    nextCursor.value = null;
    expandedReplies.value = {};
  }
  if (!token.value || (current.scope !== 'all' && !current.key)) { loading.value = false; return; }
  loading.value = true;
  try {
    const result = await accountRequest<{ posts: Post[]; nextCursor?: string | null }>('community/list', {
      ...current, keyword: keyword.value, sort: sort.value, limit: 30, ...(cursor ? { cursor } : {}),
    });
    if (request === listRequest) {
      list.value = append ? [...list.value, ...result.posts] : result.posts;
      nextCursor.value = result.nextCursor || null;
    }
  } catch (cause) {
    if (request === listRequest) message.value = errorMessage(cause);
  } finally {
    if (request === listRequest) loading.value = false;
  }
}

async function refreshVisible() {
  const visibleCount = list.value.length;
  await refresh();
  while (nextCursor.value && list.value.length < visibleCount) await refresh(true);
}

async function refreshReports() {
  if (!token.value) return;
  try {
    const result = await accountRequest<{ reports: Report[] }>('community/moderation/list', {});
    reports.value = result.reports;
    moderator.value = true;
  } catch {
    moderator.value = false;
    reports.value = [];
  }
}

async function refreshNotifications() {
  if (!token.value) return;
  try {
    const result = await accountRequest<{ notifications: Notification[]; unread: number }>('community/notifications', {});
    notifications.value = result.notifications;
    unread.value = result.unread;
  } catch {
    notifications.value = [];
    unread.value = 0;
  }
}

async function refreshFollows() {
  try { follows.value = (await accountRequest<{ follows: string[] }>('community/follows', {})).follows; } catch { follows.value = []; }
}

async function refreshAnalytics() {
  const request = ++analyticsRequest;
  if (!selectionReady.value) {
    analytics.value = { available: false, scopes: [], hotPosts: [] };
    return;
  }
  try {
    const result = await accountRequest<Analytics>('community/analytics', selection.value);
    if (request === analyticsRequest) analytics.value = result;
  } catch {
    if (request === analyticsRequest) analytics.value = { available: false, scopes: [], hotPosts: [] };
  }
}

function setRealtimeAnalyticsPolling(enabled: boolean) {
  window.clearInterval(realtimeAnalyticsTimer);
  realtimeAnalyticsTimer = enabled && Boolean(token.value) && selectionReady.value
    ? window.setInterval(() => void refreshRealtimeAnalytics(true), 30000)
    : 0;
}

async function refreshRealtimeAnalytics(keepCurrent = false) {
  const request = ++realtimeAnalyticsRequest;
  if (!keepCurrent) realtimeAnalytics.value = { enabled: realtimeAnalytics.value.enabled, available: false, scopes: [] };
  try {
    const result = await accountRequest<RealtimeAnalytics>('community/realtime-analytics', selection.value);
    if (request === realtimeAnalyticsRequest) {
      realtimeAnalytics.value = result;
      setRealtimeAnalyticsPolling(result.enabled);
    }
  } catch {
    if (request === realtimeAnalyticsRequest) {
      const enabled = Boolean(token.value);
      realtimeAnalytics.value = { enabled, available: false, scopes: [] };
      setRealtimeAnalyticsPolling(enabled);
    }
  }
}

async function toggleFollow() {
  await act(async () => { await accountRequest('community/follows/toggle', selection.value); await refreshFollows(); });
}

async function loadActivity(kind: 'posts' | 'comments' | 'likes') {
  activityKind.value = kind;
  const result = await accountRequest<{ activity: { text: string; time: number; kind: string }[] }>('community/activity', { kind });
  activity.value = result.activity;
}

async function markNotificationsRead() {
  if (!notifications.value.length || !unread.value) return;
  await accountRequest('community/notifications/read', { ids: notifications.value.filter(item => !item.read).map(item => item.id) });
  notifications.value = notifications.value.map(item => ({ ...item, read: true }));
  unread.value = 0;
}

function selectScope(next: typeof scopes[number]['key']) {
  if (scope.value === next) return;
  board.value = next === 'stock' ? params.get('secid') || '' : '';
  scope.value = next;
  void changeScope();
}

async function changeScope() {
  const request = ++boardRequest;
  boards.value = [];
  if (!['industry', 'region'].includes(scope.value)) return;
  const current = scope.value;
  try {
    const data = await apiJson<{ code: number; list: Board[] }>('/api/sectors?type=' + current);
    if (request !== boardRequest) return;
    if (data.code !== 0 || !data.list.length) throw new Error('板块列表暂不可用');
    boards.value = data.list;
  } catch (cause) {
    if (request === boardRequest) message.value = errorMessage(cause);
  }
}

function search() {
  void refresh();
}

async function act(work: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  message.value = '';
  try { await work(); await refreshVisible(); }
  catch (cause) { message.value = errorMessage(cause); }
  finally { busy.value = false; }
}

function choose(event: Event) {
  const input = event.target as HTMLInputElement;
  files.value = Array.from(input.files || []).slice(0, 3);
  input.value = '';
}

function publish() {
  const current = selection.value;
  const owner = token.value;
  return act(async () => {
    const images = [];
    for (const file of files.value) {
      if (owner !== sessionToken()) throw new Error('登录账号已切换');
      images.push(await uploadCommunityImage(file));
    }
    if (owner !== sessionToken()) throw new Error('登录账号已切换');
    await accountRequest('community/post', { ...current, text: text.value, images });
    text.value = '';
    files.value = [];
  });
}

function comment(post: Post) {
  const targetId = replyingTo.value?.id;
  const threadId = targetId && groupComments(post.comments)
    .find(item => item.comment.id === targetId || item.replies.some(replyItem => replyItem.id === targetId))?.comment.id;
  let submitted = false;
  return act(async () => {
    await accountRequest('community/comment', { ...selection.value, postId: post.id, text: commentText.value,
      ...(targetId ? { parentCommentId: targetId } : {}) });
    submitted = true;
    commentTo.value = '';
    commentText.value = '';
    replyingTo.value = null;
  }).then(() => {
    if (submitted && threadId) expandedReplies.value = { ...expandedReplies.value, [post.id + ':' + threadId]: true };
  });
}

function reply(post: Post, item: Comment) {
  commentTo.value = post.id;
  replyingTo.value = item;
  commentText.value = '';
}

function openComment(post: Post) {
  commentTo.value = post.id;
  replyingTo.value = null;
  commentText.value = '';
}

function cancelComment() {
  commentTo.value = '';
  replyingTo.value = null;
  commentText.value = '';
}

function cancelReply() {
  replyingTo.value = null;
  commentText.value = '';
}

function toggleReplies(key: string) {
  const next = { ...expandedReplies.value };
  if (next[key]) delete next[key];
  else next[key] = true;
  expandedReplies.value = next;
}

function beginEdit(post: Post) {
  editingPost.value = post.id;
  editText.value = post.text;
}

function saveEdit(post: Post) {
  const text = editText.value;
  return act(async () => {
    await accountRequest('community/post/edit', { ...selection.value, postId: post.id, text });
    editingPost.value = '';
    editText.value = '';
  });
}

function removePost(post: Post) {
  if (!window.confirm('确定删除这条帖子？')) return;
  return act(async () => {
    await accountRequest('community/post/delete', { ...selection.value, postId: post.id });
  });
}

function removeComment(post: Post, item: Comment) {
  if (!window.confirm('确定删除这条评论？')) return;
  return act(async () => {
    await accountRequest('community/comment/delete', { ...selection.value, postId: post.id, commentId: item.id });
  });
}

function like(post: Post) {
  return act(async () => { await accountRequest('community/like', { ...selection.value, postId: post.id, liked: !post.liked }); });
}

function report(post: Post) {
  const reason = window.prompt('请输入举报原因（可选）', '')
  if (reason === null) return;
  return act(async () => {
    await accountRequest('community/report', { ...selection.value, postId: post.id, reason });
  });
}

function moderate(item: Report, action: 'hide' | 'restore') {
  return act(async () => {
    await accountRequest('community/moderation/action', { scope: item.key.split(':')[0], key: item.key.split(':').slice(1).join(':'), postId: item.postId, action });
    await refreshReports();
  });
}

function muteReporterTarget(item: Report) {
  return act(async () => {
    await accountRequest('community/moderation/action', { action: 'mute', targetUser: item.targetUser, durationMinutes: 1440 });
    message.value = '已临时禁言 24 小时';
    await refreshReports();
  });
}

function accountChanged() {
  const next = sessionToken();
  if (next === token.value) return;
  token.value = next;
  text.value = commentText.value = commentTo.value = '';
  replyingTo.value = null;
  expandedReplies.value = {};
  editingPost.value = editText.value = '';
  files.value = [];
  message.value = '';
  void refresh();
  void refreshRealtimeAnalytics();
}

watch(selection, () => {
  message.value = '';
  commentTo.value = commentText.value = '';
  replyingTo.value = null;
  expandedReplies.value = {};
  editingPost.value = editText.value = '';
  void refresh();
  void refreshAnalytics();
  void refreshRealtimeAnalytics();
});
onMounted(() => {
  void changeScope();
  void refresh();
  void refreshAnalytics();
  void refreshRealtimeAnalytics();
  void refreshReports();
  void refreshNotifications();
  void refreshFollows();
  notificationTimer = window.setInterval(refreshNotifications, 60000);
  document.addEventListener('panpanle:account-changed', accountChanged);
});
onBeforeUnmount(() => {
  listRequest++;
  boardRequest++;
  analyticsRequest++;
  realtimeAnalyticsRequest++;
  window.clearInterval(notificationTimer);
  window.clearInterval(realtimeAnalyticsTimer);
  document.removeEventListener('panpanle:account-changed', accountChanged);
});
</script>

<template>
  <section class="community-layout">
    <header class="community-head">
      <div>
        <span class="eyebrow"><i aria-hidden="true"></i> PANPANLE COMMUNITY</span>
        <h2>市场观点，<em>有据可依</em></h2>
        <p>围绕个股、行业与地区，和真实投资者交流每一个关键判断。</p>
      </div>
      <button v-if="token" class="icon-button" type="button" aria-label="刷新帖子" :disabled="busy || loading" @click="() => refresh()"><span aria-hidden="true">↻</span></button>
    </header>
    <p v-if="!token" class="notice"><a :href="loginUrl">登录后查看社区</a></p>
    <template v-else>
      <div class="scope-tabs" role="group" aria-label="范围">
        <button v-for="item in scopes" :key="item.key" type="button" :aria-pressed="scope === item.key"
          :disabled="busy" @click="selectScope(item.key)">{{ item.label }}</button>
      </div>
      <section class="notification-panel">
        <button type="button" :aria-expanded="showNotifications" @click="showNotifications = !showNotifications">通知{{ unread ? ` (${unread})` : '' }}</button>
        <div v-if="showNotifications" class="notification-list">
          <p v-if="!notifications.length" class="notice">暂无通知。</p>
          <p v-for="item in notifications" :key="item.id" :class="{ unread: !item.read }">{{ item.text || (item.type === 'comment' ? '有人评论了你的帖子' : item.type === 'like' ? '有人点赞了你的帖子' : '社区内容状态已更新') }}</p>
          <button v-if="unread" type="button" @click="markNotificationsRead">全部标为已读</button>
        </div>
      </section>
      <div class="community-tools">
        <button v-if="scope !== 'all' && board" type="button" :disabled="busy" @click="toggleFollow">{{ follows.includes(scope + ':' + board) ? '取消关注' : '关注范围' }}</button>
        <button type="button" @click="loadActivity('posts')">我的帖子</button>
        <button type="button" @click="loadActivity('comments')">我的评论</button>
        <button type="button" @click="loadActivity('likes')">我的点赞</button>
      </div>
      <div v-if="activityKind" class="activity-panel">
        <p v-if="!activity.length" class="notice">暂无记录。</p>
        <p v-for="item in activity" :key="item.time + item.text">{{ item.text }} <time>{{ displayPostTime(item.time) }}</time></p>
      </div>
      <section v-if="moderator" class="moderation-panel" aria-label="社区举报管理">
        <header><strong>举报管理</strong><button type="button" :disabled="busy" @click="refreshReports">刷新</button></header>
        <p v-if="!reports.length" class="notice">暂无举报记录。</p>
        <div v-for="item in reports" :key="item.id" class="report-row">
          <span>{{ item.reason || '未填写原因' }} · {{ item.status === 'open' ? '待处理' : item.status === 'hidden' ? '已隐藏' : '已恢复' }}</span>
          <button v-if="item.status !== 'hidden'" type="button" :disabled="busy" @click="moderate(item, 'hide')">隐藏</button>
          <button v-else type="button" :disabled="busy" @click="moderate(item, 'restore')">恢复</button>
          <button type="button" :disabled="busy" @click="muteReporterTarget(item)">禁言 24 小时</button>
        </div>
      </section>
      <div v-if="scope !== 'all'" class="scope-fields">
        <label v-if="scope === 'stock'">证券代码（如 1.600000）
          <input :value="board" :disabled="busy" @change="board = ($event.target as HTMLInputElement).value.trim()">
        </label>
        <label v-if="scope === 'industry' || scope === 'region'">板块
          <select v-model="board" :disabled="busy"><option value="">请选择板块</option>
            <option v-for="item in boards" :key="item.code" :value="item.code">{{ item.name }}</option>
          </select>
        </label>
      </div>
      <p v-if="message" class="notice" role="alert">{{ message }}</p>
      <section class="analytics-panel" aria-labelledby="community-analytics-title">
        <header class="analytics-header"><div><span class="analytics-kicker">COMMUNITY PULSE</span><h3 id="community-analytics-title">社区热度</h3></div>
          <span v-if="analytics.available" class="analytics-updated">更新于 {{ displayPostTime(analytics.generatedAt || 0) }}</span></header>
        <p v-if="!selectionReady" class="analytics-empty">{{ selectionPrompt }}后查看社区热度</p>
        <p v-else-if="!analytics.available" class="analytics-empty">分析数据尚未生成</p>
        <p v-else-if="!analytics.scopes.length" class="analytics-empty">当前范围暂无社区热度</p>
        <template v-else>
          <dl v-for="item in analytics.scopes" :key="item.scopeKey" class="analytics-metrics">
            <div><dt>帖子</dt><dd>{{ item.posts }}</dd></div><div><dt>评论</dt><dd>{{ item.comments }}</dd></div>
            <div><dt>点赞</dt><dd>{{ item.likes }}</dd></div><div><dt>参与用户</dt><dd>{{ item.participants }}</dd></div>
            <div class="heat-score"><dt>热度</dt><dd>{{ item.score }}</dd></div>
          </dl>
          <div v-if="analytics.hotPosts.length" class="analytics-hot"><strong>热门讨论</strong>
            <article v-for="(post, index) in analytics.hotPosts" :key="post.id" class="analytics-post">
              <span class="analytics-rank">{{ String(index + 1).padStart(2, '0') }}</span><p>{{ post.text }}</p>
              <small>热度 {{ post.score }} · {{ post.commentCount }} 条评论 · {{ post.likeCount }} 个赞</small>
            </article>
          </div>
        </template>
      </section>
      <section v-if="realtimeAnalytics.enabled" class="analytics-panel realtime-panel" aria-labelledby="community-realtime-title">
        <header class="analytics-header"><div><span class="analytics-kicker">KAFKA · FLINK</span><h3 id="community-realtime-title">实时互动</h3></div>
          <span v-if="realtimeAnalytics.available && realtimeAnalytics.generatedAt" class="analytics-updated">5 分钟窗口 · 更新于 {{ displayPostTime(realtimeAnalytics.generatedAt) }}</span></header>
        <p v-if="!selectionReady" class="analytics-empty">{{ selectionPrompt }}后查看实时互动</p>
        <p v-else-if="!realtimeAnalytics.available" class="analytics-empty">实时分析暂不可用</p>
        <dl v-else-if="realtimeAnalytics.scopes.length" class="analytics-metrics realtime-metrics">
          <div><dt>发帖</dt><dd>{{ realtimeAnalytics.scopes[0].posts }}</dd></div>
          <div><dt>评论</dt><dd>{{ realtimeAnalytics.scopes[0].comments }}</dd></div>
          <div><dt>点赞</dt><dd>{{ realtimeAnalytics.scopes[0].likes }}</dd></div>
          <div><dt>参与用户</dt><dd>{{ realtimeAnalytics.scopes[0].participants }}</dd></div>
        </dl>
        <p v-if="realtimeAnalytics.available && realtimeAnalytics.scopes.length" class="realtime-window">统计窗口 {{ displayPostTime(realtimeAnalytics.scopes[0].windowStart) }} 至 {{ displayPostTime(realtimeAnalytics.scopes[0].windowEnd) }}</p>
        <p v-else-if="realtimeAnalytics.available" class="analytics-empty">当前范围暂无实时互动</p>
      </section>
      <template v-if="scope === 'all' || board">
        <div class="feed-controls">
          <form @submit.prevent="search"><label>搜索帖子 <input v-model="keyword" maxlength="40" placeholder="关键词"></label><button type="submit" :disabled="busy">搜索</button></form>
          <label>排序 <select v-model="sort" :disabled="busy" @change="search"><option value="newest">最新</option><option value="hot">热门</option><option value="recommended">关注推荐</option></select></label>
        </div>
        <form class="compose" @submit.prevent="publish">
          <textarea v-model="text" aria-label="正文" :disabled="busy" maxlength="1000" rows="2" placeholder="分享你的观点…（文字 / 图片）"></textarea>
          <div class="compose-actions">
            <label class="upload">📷 添加图片 <input type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp" :disabled="busy" @change="choose"></label>
            <span>图片 {{ files.length }}/3</span>
            <button v-if="files.length" type="button" :disabled="busy" @click="files = []">清除</button>
            <button class="publish" type="submit" :disabled="busy || (!text.trim() && !files.length)">发布</button>
          </div>
        </form>
        <p v-if="loading" class="notice" role="status">正在读取帖子…</p>
        <p v-else-if="!list.length && !message" class="notice">当前范围暂无帖子。</p>
        <article v-for="post in list" :key="post.id" class="post">
          <header class="post-author">
            <img v-if="post.avatar" :src="post.avatar" alt="" width="20" height="20">
            <span v-else class="avatar" aria-hidden="true">{{ post.nickname.slice(0, 1) }}</span>
            <strong>{{ post.nickname }}<span v-if="post.deleted">（已注销）</span></strong>
            <time v-if="post.time" :datetime="new Date(post.time).toISOString()">{{ displayPostTime(post.time) }}</time>
          </header>
          <p v-if="editingPost !== post.id" class="post-text">{{ post.text }} <small v-if="post.editedAt">（已编辑）</small></p>
          <form v-else class="form-panel" @submit.prevent="saveEdit(post)">
            <label>编辑正文 <textarea v-model="editText" :disabled="busy" maxlength="1000" rows="3"></textarea></label>
            <button type="submit" :disabled="busy || !editText.trim()">保存修改</button>
            <button type="button" :disabled="busy" @click="editingPost = ''; editText = ''">取消</button>
          </form>
          <img v-for="image in post.images" :key="image" :src="image" alt="帖子图片" class="post-image" loading="lazy">
          <div class="section-actions">
            <button type="button" :aria-pressed="post.liked" :disabled="busy" @click="like(post)">点赞 {{ post.likes }}</button>
            <button type="button" :disabled="busy" @click="openComment(post)">评论 {{ post.comments.length }}</button>
            <button v-if="post.mine" type="button" aria-label="编辑帖子" :disabled="busy" @click="beginEdit(post)">编辑</button>
            <button v-if="post.mine" type="button" aria-label="删除帖子" :disabled="busy" @click="removePost(post)">删除</button>
            <button v-else type="button" aria-label="举报帖子" :disabled="busy" @click="report(post)">举报</button>
          </div>
          <section class="comment-section" aria-label="评论列表">
            <header class="comment-summary"><strong>评论</strong><span>{{ post.comments.length }}</span></header>
            <div class="comment-list" role="list">
              <div v-for="thread in commentThreads.get(post.id) || []" :key="thread.comment.id" class="comment-thread">
                <div v-for="item in thread.visibleComments" :key="item.id" class="comment-row" :class="{ 'comment-reply': item.parentCommentId }" role="listitem">
                  <img v-if="item.avatar" :src="item.avatar" alt="" class="comment-avatar">
                  <span v-else class="comment-avatar comment-avatar-placeholder" aria-hidden="true">{{ item.nickname.slice(0, 1) }}</span>
                  <div class="comment-content">
                    <div class="comment-meta">
                      <strong class="comment-author">{{ item.nickname }}<span v-if="item.deleted">（已注销）</span></strong>
                      <span v-if="item.isAuthor" class="author-badge">作者</span>
                    </div>
                    <p class="comment-body"><span v-if="item.replyToNickname" class="reply-target">回复 {{ item.replyToNickname }}：</span>{{ item.text }}</p>
                    <div class="comment-footer">
                      <time v-if="item.time" :datetime="new Date(item.time).toISOString()">{{ displayPostTime(item.time) }}</time>
                      <button class="comment-action" type="button" aria-label="回复评论" :disabled="busy" @click="reply(post, item)">回复</button>
                      <button v-if="item.canDelete" class="comment-action comment-action-danger" type="button" aria-label="删除评论" :disabled="busy" @click="removeComment(post, item)">删除</button>
                    </div>
                  </div>
                </div>
                <button v-if="thread.replies.length > 2" class="reply-disclosure" type="button" :aria-expanded="thread.expanded" @click="toggleReplies(thread.key)">
                  {{ thread.expanded ? '收起回复' : `展开剩余 ${thread.remaining} 条回复` }}
                </button>
              </div>
            </div>
          </section>
          <div v-if="commentTo === post.id" class="comment-compose-wrap">
            <div v-if="replyingTo" class="reply-context">
              <span>回复 <strong>{{ replyingTo.nickname }}</strong></span>
              <button type="button" class="comment-action" :disabled="busy" @click="cancelReply">取消回复</button>
            </div>
            <form class="comment-composer" @submit.prevent="comment(post)">
              <label class="comment-composer-field">
                <span class="visually-hidden">评论内容</span>
                <textarea v-model="commentText" :aria-label="replyingTo ? `回复 ${replyingTo.nickname}` : '评论内容'" :placeholder="replyingTo ? `回复 ${replyingTo.nickname}` : '说点什么…'" :disabled="busy" maxlength="500" rows="1"></textarea>
              </label>
              <button class="comment-send" type="submit" aria-label="发送评论" :disabled="busy || !commentText.trim()">发送</button>
              <button class="comment-action comment-cancel" type="button" :disabled="busy" @click="cancelComment">取消</button>
            </form>
          </div>
        </article>
        <button v-if="nextCursor" type="button" class="load-more" :disabled="busy || loading" @click="() => refresh(true)">
          {{ loading ? '正在加载…' : '加载更多' }}
        </button>
      </template>
    </template>
  </section>
</template>

<style scoped>
.community-layout { width: 100%; max-width: 1120px; margin: 0 auto; padding: 30px 28px 48px; }
.community-head { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 24px; padding-bottom: 20px; border-bottom: 1px solid color-mix(in srgb, var(--border) 72%, transparent); }
.community-head h2 { margin: 8px 0 5px; color: #f2f5f8; font-size: 30px; line-height: 1.2; }
.community-head h2 em { color: #f1c75b; font-style: normal; }
.community-head p { color: #9aa8b9; font-size: 13px; }
.eyebrow { display: inline-flex; align-items: center; gap: 7px; color: #7c91a9; font-size: 10px; font-weight: 700; letter-spacing: .16em; }
.eyebrow i { display: block; width: 7px; height: 7px; border-radius: 50%; background: #55d39a; box-shadow: 0 0 0 4px rgb(85 211 154 / 13%); }
.icon-button { width: 38px; height: 38px; padding: 0; border-radius: 10px; font-size: 19px; }
.scope-tabs, .scope-fields, .compose-actions, .post-author, .section-actions { display: flex; align-items: center; gap: 6px; }
.feed-controls, .feed-controls form { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.feed-controls { justify-content: space-between; margin: 8px 0; }
.scope-tabs, .scope-fields { margin-bottom: 7px; }
.moderation-panel { margin: 8px 0; padding: 7px 0; border-block: 1px solid var(--border); }
.notification-panel { position: relative; margin: 6px 0; }
.community-tools { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
.activity-panel { padding: 5px 0; border-bottom: 1px solid var(--border); }
.activity-panel p { margin: 4px 0; }
.notification-list { max-width: 520px; padding: 6px 0; }
.notification-list p { margin: 3px 0; padding: 4px 6px; }
.notification-list .unread { color: var(--yellow); }
.moderation-panel header, .report-row { display: flex; align-items: center; gap: 6px; }
.moderation-panel header button { margin-left: auto; }
.report-row { flex-wrap: wrap; padding: 4px 0; }
.report-row span { flex: 1; min-width: 160px; }
.scope-fields { row-gap: 8px; }
.scope-tabs button[aria-pressed="true"] { color: #f1c75b; border-color: #d7ac43; background: rgb(241 199 91 / 12%); }
.scope-fields, .compose-actions, time { color: var(--dim); }
.compose, .post { margin-top: 10px; padding: 16px; border: 1px solid #2b394b; border-radius: 12px; background: linear-gradient(145deg, #18212c, #141b24); box-shadow: 0 8px 24px rgb(0 0 0 / 13%); }
.compose { border-color: #3b4b5d; }
.compose textarea { min-height: 74px; padding: 12px; border-radius: 8px; background: #101720; }
.compose-actions { margin-top: 8px; padding-top: 8px; }
.upload { position: relative; color: #93c5fd; cursor: pointer; }
.upload:focus-within { outline: 1px solid var(--accent); }
.upload input { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
.publish { margin-left: auto; }
.publish:not(:disabled) { background: #e8bd51; border-color: #e8bd51; color: #18202a; font-weight: 700; }
.post-author :is(img, .avatar) { width: 32px; height: 32px; border-radius: 9px; object-fit: cover; }
.avatar { display: grid; place-items: center; background: #2e6fd1; color: white; font-weight: 700; }
.post-author time { margin-left: auto; font-size: 11px; }
.post-text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 5px 0; }
.post-image { display: inline-block; width: auto; max-width: min(100%, 240px); max-height: 200px; margin-right: 6px; object-fit: contain; }
.section-actions { margin-top: 14px; padding-top: 10px; border-top: 1px solid color-mix(in srgb, var(--border) 75%, transparent); }
.comment-section { margin-top: 16px; }
.comment-summary { display: flex; align-items: baseline; gap: 6px; padding: 12px 0 8px; color: #e5edf6; font-size: 14px; }
.comment-summary span { color: #8193a7; font-size: 12px; font-variant-numeric: tabular-nums; }
.comment-list { border-top: 1px solid #273547; }
.comment-thread + .comment-thread { border-top: 1px solid #273547; }
.comment-row { display: grid; grid-template-columns: 40px minmax(0, 1fr); align-items: flex-start; gap: 12px; padding: 15px 0; border-bottom: 1px solid #273547; }
.comment-row:last-child { border-bottom: 0; }
.comment-reply { padding-left: 48px; }
.comment-avatar { flex: none; width: 40px; height: 40px; border-radius: 50%; object-fit: cover; }
.comment-avatar-placeholder { display: grid; place-items: center; background: #315d8c; color: white; font-size: 14px; font-weight: 700; }
.comment-content { min-width: 0; }
.comment-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; min-height: 20px; }
.comment-author { color: #aebdcd; font-size: 14px; font-weight: 650; }
.author-badge { padding: 2px 6px; border-radius: 999px; background: rgb(241 199 91 / 15%); color: #f1c75b; font-size: 10px; font-weight: 700; }
.comment-body { margin: 4px 0 8px; color: #edf2f7; font-size: 15px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.reply-target { color: #91a9c3; }
.comment-footer { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; color: #8193a7; font-size: 11px; }
.comment-footer time { color: inherit; font-variant-numeric: tabular-nums; }
.comment-action { min-height: 28px; padding: 3px 6px; border-color: transparent; background: transparent; color: #9aabbc; font-size: 12px; }
.comment-action:hover:not(:disabled) { color: #f1c75b; background: #202c3a; transform: none; }
.comment-action-danger:hover:not(:disabled) { color: #f08b8b; }
.reply-disclosure { margin: 0 0 10px 52px; padding: 3px 0; border-color: transparent; background: transparent; color: #8ea6be; font-size: 12px; }
.reply-disclosure:hover:not(:disabled) { border-color: transparent; background: transparent; color: #f1c75b; transform: none; }
.comment-compose-wrap { margin-top: 12px; }
.reply-context { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 8px 6px; color: #91a9c3; font-size: 12px; }
.reply-context strong { color: #d5dfeb; font-weight: 600; }
.comment-composer { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 4px; padding: 6px 8px 6px 14px; border: 1px solid #2b394b; border-radius: 999px; background: #101720; }
.comment-composer:focus-within { border-color: #536b84; }
.comment-composer-field { min-width: 0; }
.comment-composer textarea { display: block; min-height: 42px; max-height: 112px; padding: 10px 4px; border: 0; border-radius: 999px; outline: 0; background: transparent; font-size: 14px; line-height: 1.45; resize: vertical; }
.comment-composer textarea:focus { border-color: transparent; }
.comment-send { min-height: 42px; padding: 7px 14px; border-color: #e8bd51; border-radius: 999px; background: #e8bd51; color: #18202a; font-size: 13px; font-weight: 700; }
.comment-send:hover:not(:disabled) { border-color: #f1c75b; background: #f1c75b; color: #18202a; transform: none; }
.comment-send:disabled { border-color: #394655; background: #293442; color: #8193a7; }
.comment-cancel { min-width: 42px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.section-actions [aria-pressed="true"] { color: #ffb84d; }
button, :is(input, textarea, select) { padding: 7px 10px; border: 1px solid #314154; border-radius: 8px; background: #151e29; color: var(--text); font: inherit; transition: border-color .18s, background .18s, transform .18s; }
button { cursor: pointer; }
button:hover:not(:disabled) { border-color: #637d9a; background: #1d2a38; transform: translateY(-1px); }
button:disabled { opacity: .6; }
textarea { width: 100%; resize: vertical; }
@media (max-width: 760px) {
  .community-layout { padding: 20px 14px 34px; }
  .community-head { margin-bottom: 18px; padding-bottom: 16px; }
  .community-head h2 { font-size: 25px; }
  .scope-tabs, .scope-fields, .compose-actions, .section-actions { flex-wrap: wrap; }
  .scope-fields label { width: 100%; }
  .community-layout :is(input:not([type="file"]), select, textarea) { max-width: 100%; font-size: 16px; }
  .community-layout button { min-height: 44px; }
  .comment-action { min-height: 44px; }
  .comment-composer { grid-template-columns: minmax(0, 1fr) auto auto; gap: 3px; padding: 5px 5px 5px 10px; }
  .comment-composer textarea { min-height: 44px; font-size: 16px; }
  .comment-send { min-height: 44px; }
  .comment-cancel { min-height: 44px; padding-inline: 6px; }
  .analytics-metrics { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .realtime-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .analytics-post { grid-template-columns: 24px 1fr; }
  .analytics-post small { grid-column: 2; }
}
.notice { padding: 8px 0; }
.load-more { display: block; min-width: 120px; margin: 10px auto; }
.analytics-panel { margin: 16px 0 10px; padding: 16px; border: 1px solid #2b394b; border-radius: 12px; background: #151e29; }
.analytics-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.analytics-kicker { color: #6e89a4; font-size: 10px; font-weight: 700; letter-spacing: .14em; }
.analytics-header h3 { margin: 4px 0 0; font-size: 17px; color: #edf2f7; }
.analytics-updated { color: #8193a7; font-size: 11px; }
.analytics-empty { margin: 12px 0 0; color: #8999aa; }
.analytics-metrics { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; margin: 14px 0 0; }
.analytics-metrics div { padding: 8px 10px; border: 1px solid #29394a; border-radius: 8px; background: #111923; }
.analytics-metrics dt { color: #8193a7; font-size: 11px; }
.analytics-metrics dd { margin: 2px 0 0; color: #e3ebf4; font-size: 18px; font-weight: 700; }
.analytics-metrics .heat-score dd { color: #f1c75b; }
.realtime-panel { border-color: #315b58; }
.realtime-panel .analytics-kicker { color: #63c9a9; }
.realtime-metrics { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.realtime-window { margin: 10px 0 0; color: #8193a7; font-size: 11px; }
.analytics-hot { margin-top: 14px; }
.analytics-hot > strong { color: #bac8d6; font-size: 12px; }
.analytics-post { display: grid; grid-template-columns: 28px 1fr auto; gap: 8px; align-items: baseline; padding: 8px 0; border-bottom: 1px solid #273547; }
.analytics-post:last-child { border-bottom: 0; }
.analytics-rank { color: #d6ac52; font-variant-numeric: tabular-nums; }
.analytics-post p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.analytics-post small { color: #8193a7; font-size: 11px; }
.notification-panel, .activity-panel, .moderation-panel { padding: 14px 16px; border: 1px solid #2b394b; border-radius: 12px; background: #151e29; }
.notification-list p, .activity-panel p, .report-row { border-bottom: 1px solid #273547; padding: 8px 0; }
.notification-list p:last-child, .activity-panel p:last-child, .report-row:last-child { border-bottom: 0; }
.feed-controls { margin: 16px 0 8px; }
.feed-controls form { gap: 8px; }
.feed-controls input { min-width: 180px; }
.section-actions button { color: #a9b6c6; background: transparent; border-color: transparent; }
.section-actions button:hover:not(:disabled) { color: #f1c75b; background: #202c3a; }
</style>
