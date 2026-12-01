<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import WorkspaceHeader from './WorkspaceHeader.vue';
import { apiJson, errorMessage } from './api';
import { accountRequest, uploadCommunityImage } from './community-api';

type Comment = { id: string; nickname: string; text: string };
type Post = Comment & { avatar: string; images: string[]; likes: number; liked: boolean; comments: Comment[] };
type Board = { code: string; name: string };
const params = new URLSearchParams(location.search);
const token = shallowRef(localStorage.getItem('tdx_token'));
const requestedScope = params.get('scope');
const scope = shallowRef(params.has('secid') ? 'stock' : requestedScope === 'region' || requestedScope === 'industry' ? requestedScope : 'all');
const board = shallowRef(params.get('secid') || params.get('key') || '');
const boards = shallowRef<Board[]>([]);
const text = shallowRef('');
const files = shallowRef<File[]>([]);
const list = shallowRef<Post[]>([]);
const busy = shallowRef(false);
const loading = shallowRef(false);
const message = shallowRef('');
const commentTo = shallowRef('');
const commentText = shallowRef('');
const selection = computed(() => ({ scope: scope.value, key: scope.value === 'all' ? '' : board.value }));
let listRequest = 0;
let boardRequest = 0;

async function refresh() {
  const request = ++listRequest;
  const current = selection.value;
  list.value = [];
  if (!token.value || (current.scope !== 'all' && !current.key)) { loading.value = false; return; }
  loading.value = true;
  try {
    const result = await accountRequest<{ posts: Post[] }>('community/list', current);
    if (request === listRequest) list.value = result.posts;
  } catch (cause) {
    if (request === listRequest) message.value = errorMessage(cause);
  } finally {
    if (request === listRequest) loading.value = false;
  }
}

async function changeScope(event?: Event) {
  const request = ++boardRequest;
  if (event) board.value = '';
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

async function act(work: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  message.value = '';
  try { await work(); await refresh(); }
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
      if (owner !== localStorage.getItem('tdx_token')) throw new Error('登录账号已切换');
      images.push(await uploadCommunityImage(file));
    }
    if (owner !== localStorage.getItem('tdx_token')) throw new Error('登录账号已切换');
    await accountRequest('community/post', { ...current, text: text.value, images });
    text.value = '';
    files.value = [];
  });
}

function comment(post: Post) {
  return act(async () => {
    await accountRequest('community/comment', { ...selection.value, postId: post.id, text: commentText.value });
    commentTo.value = '';
    commentText.value = '';
  });
}

function like(post: Post) {
  return act(async () => { await accountRequest('community/like', { ...selection.value, postId: post.id, liked: !post.liked }); });
}

function accountChanged(event: StorageEvent) {
  if (event.key !== null && event.key !== 'tdx_token') return;
  token.value = localStorage.getItem('tdx_token');
  text.value = commentText.value = commentTo.value = '';
  files.value = [];
  message.value = '';
  void refresh();
}

watch(selection, () => {
  message.value = '';
  commentTo.value = commentText.value = '';
  void refresh();
});
onMounted(() => {
  void changeScope();
  void refresh();
  window.addEventListener('storage', accountChanged);
});
onBeforeUnmount(() => {
  listRequest++;
  boardRequest++;
  window.removeEventListener('storage', accountChanged);
});
</script>

<template>
  <WorkspaceHeader />
  <main>
    <h1>社区</h1>
    <p v-if="!token" class="notice"><a href="/account/">登录后查看社区</a></p>
    <template v-else>
      <div class="history-controls">
        <label>范围
          <select v-model="scope" :disabled="busy" @change="changeScope">
            <option value="all">全站</option><option value="stock">个股</option><option value="industry">行业</option><option value="region">地区</option>
          </select>
        </label>
        <label v-if="scope === 'stock'">证券代码（如 1.600000）
          <input :value="board" :disabled="busy" @change="board = ($event.target as HTMLInputElement).value.trim()">
        </label>
        <label v-if="scope === 'industry' || scope === 'region'">板块
          <select v-model="board" :disabled="busy"><option value="">请选择板块</option>
            <option v-for="item in boards" :key="item.code" :value="item.code">{{ item.name }}</option>
          </select>
        </label>
        <button type="button" :disabled="busy || loading" @click="refresh">刷新帖子</button>
      </div>
      <p v-if="message" class="notice" role="alert">{{ message }}</p>
      <template v-if="scope === 'all' || board">
        <form class="form-panel" @submit.prevent="publish">
          <label>正文 <textarea v-model="text" :disabled="busy" maxlength="1000" rows="3"></textarea></label>
          <label>图片（最多 3 张） <input type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp" :disabled="busy" @change="choose"></label>
          <p v-if="files.length">已选 {{ files.length }} 张 <button type="button" :disabled="busy" @click="files = []">清除</button></p>
          <button type="submit" :disabled="busy || (!text.trim() && !files.length)">发布</button>
        </form>
        <p v-if="loading" class="notice" role="status">正在读取帖子…</p>
        <p v-else-if="!list.length && !message" class="notice">当前范围暂无帖子。</p>
        <article v-for="post in list" :key="post.id" class="workspace-table post">
          <p class="post-author"><img v-if="post.avatar" :src="post.avatar" alt="" width="28" height="28"><strong>{{ post.nickname }}</strong></p>
          <p class="post-text">{{ post.text }}</p>
          <img v-for="image in post.images" :key="image" :src="image" alt="帖子图片" class="post-image" loading="lazy">
          <div class="section-actions">
            <button type="button" :aria-pressed="post.liked" :disabled="busy" @click="like(post)">点赞 {{ post.likes }}</button>
            <button type="button" :disabled="busy" @click="commentTo = post.id; commentText = ''">评论 {{ post.comments.length }}</button>
          </div>
          <p v-for="item in post.comments" :key="item.id" class="post-text"><strong>{{ item.nickname }}</strong> {{ item.text }}</p>
          <form v-if="commentTo === post.id" class="form-panel" @submit.prevent="comment(post)">
            <label>评论内容 <textarea v-model="commentText" :disabled="busy" maxlength="500" rows="2"></textarea></label>
            <button type="submit" :disabled="busy || !commentText.trim()">发送评论</button>
          </form>
        </article>
      </template>
    </template>
  </main>
</template>

<style scoped>
.post { padding: 12px; }
.post-author { display: flex; align-items: center; gap: 7px; }
.post-author img { border-radius: 50%; object-fit: cover; }
.post-text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 8px 0; }
.post-image { display: inline-block; width: auto; max-width: min(100%, 240px); max-height: 200px; margin-right: 6px; object-fit: contain; }
button { min-height: 34px; cursor: pointer; }
textarea { width: 100%; resize: vertical; }
</style>
