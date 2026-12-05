const express = require('express');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readJson, writeJson } = require('./account-state');
const { readRealtimeStats } = require('./community-realtime');

const maxImageBytes = 5 * 1024 * 1024;
const imageName = /^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/;
const imagePrefix = '/api/community/img/';
const clip = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function mountCommunity(app, directory, checkToken, accounts, saveAccounts, eventLog = null) {
  const file = path.join(directory, 'community.json');
  const moderationFile = path.join(directory, 'community-moderation.json');
  const uploads = path.join(directory, 'community-uploads');
  const uploadParser = express.json({ limit: '7mb' });
  const writeWindows = new Map();
  const duplicatePosts = new Map();
  const limits = { 'community/post': 60, 'community/comment': 20, 'community/upload': 10, 'community/like': 120 };
  function guardWrite(endpoint, user) {
    const limit = limits[endpoint];
    if (!limit) return null;
    const now = Date.now();
    const key = endpoint + ':' + user;
    const recent = (writeWindows.get(key) || []).filter(time => now - time < 60000);
    if (recent.length >= limit) throw new Error('操作过于频繁，请稍后再试');
    return { key, recent, now };
  }
  function isAdmin(req, user) {
    const admin = String(process.env.PANPANLE_ADMIN_USER || '').trim();
    const remote = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    return Boolean(user && admin && user === admin && ['127.0.0.1', '::1'].includes(remote));
  }
  function moderation() { return readJson(moderationFile, { reports: [], mutes: {}, notifications: {}, follows: {} }); }
  const analyticsId = value => createHash('sha256').update(String(value)).digest('hex');
  function logAction(action, user, req, details = {}) {
    eventLog?.append({ event: 'community', action, user, ...details,
      ip: req?.ip, ua: req?.headers?.['user-agent'] });
  }
  function notify(target, item) {
    if (!target || target === item.actor) return;
    const meta = moderation();
    const items = meta.notifications[target] ||= [];
    items.push({ id: randomUUID(), ...item, time: Date.now(), read: false });
    if (items.length > 100) items.splice(0, items.length - 100);
    writeJson(moderationFile, meta);
  }
  function storedImage(url, user) {
    if (typeof url !== 'string' || !url.startsWith(imagePrefix)) return false;
    const filename = url.slice(imagePrefix.length);
    if (!imageName.test(filename)) return false;
    return readJson(path.join(uploads, filename + '.json'), null)?.user === user;
  }
  function removeUnreferencedImages(images, data) {
    const used = new Set();
    for (const posts of Object.values(data)) {
      if (!Array.isArray(posts)) continue;
      for (const post of posts) for (const url of post.images || []) used.add(url);
    }
    for (const account of Object.values(accounts)) if (account.profile?.avatar) used.add(account.profile.avatar);
    for (const url of images) {
      if (used.has(url) || typeof url !== 'string' || !url.startsWith(imagePrefix)) continue;
      const filename = url.slice(imagePrefix.length);
      if (!imageName.test(filename)) continue;
      try {
        fs.rmSync(path.join(uploads, filename), { force: true });
        fs.rmSync(path.join(uploads, filename + '.json'), { force: true });
      } catch {
        // Image cleanup is best-effort after the community record is safely saved.
      }
    }
  }
  function route(endpoint, run, parser = (_req, _res, next) => next()) {
    app.post('/api/user/' + endpoint, parser, (req, res) => {
      const user = checkToken(req);
      if (!user) return res.json({ code: 1, msg: '请先登录' });
      try {
        const write = guardWrite(endpoint, user);
        const result = run(req.body, user, req);
        if (write) {
          write.recent.push(write.now);
          writeWindows.set(write.key, write.recent);
        }
        return res.json({ code: 0, ...result });
      } catch (error) {
        const event = endpoint === 'profile/save' ? 'profile'
          : ['community/post', 'community/post/edit', 'community/post/delete'].includes(endpoint) ? 'post'
            : ['community/comment', 'community/comment/delete'].includes(endpoint) ? 'comment' : '';
        if (event) eventLog?.append({ event, user, ok: false, reason: error.code || 'operation-failed', ip: req.ip, ua: req.headers?.['user-agent'] });
        const msg = error.code || error instanceof SyntaxError ? '数据暂不可用，请重试' : error.message;
        return res.json({ code: 1, msg });
      }
    });
  }
  route('profile/get', (_, user) => ({ profile: accounts[user].profile || {} }));
  route('profile/save', (body, user, req) => {
    const { avatar = '' } = body;
    if (avatar && !storedImage(avatar, user)) throw new Error('请重新上传本账号的头像');
    const birthday = clip(body.birthday, 10);
    if (birthday) {
      const date = new Date(birthday + 'T00:00:00Z');
      if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== birthday || birthday < '1900-01-01'
        || birthday > new Date(Date.now() + 28800000).toISOString().slice(0, 10)) throw new Error('生日日期无效');
    }
    const profile = { nickname: clip(body.nickname, 20), bio: clip(body.bio, 200),
      region: clip(body.region, 20), birthday, avatar };
    const previous = accounts[user].profile;
    accounts[user].profile = profile;
    try { saveAccounts(); } catch (error) { accounts[user].profile = previous; throw error; }
    eventLog?.append({ event: 'profile', user, ok: true, fields: Object.keys(profile).filter(key => profile[key]), ip: req.ip, ua: req.headers?.['user-agent'] });
    return { profile };
  });
  route('community/upload', (body, user) => {
    const match = /^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(body.data || '');
    if (!match) throw new Error('请选择 PNG、JPEG、GIF 或 WebP 图片');
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length > maxImageBytes) throw new Error('单张图片不能超过 5 MB');
    const ext = imageType(bytes);
    if (!ext || ext !== match[1].toLowerCase().replace('jpeg', 'jpg')) throw new Error('图片内容与格式不匹配');
    const name = randomUUID() + '.' + ext;
    fs.mkdirSync(uploads, { recursive: true });
    fs.writeFileSync(path.join(uploads, name), bytes, { flag: 'wx' });
    writeJson(path.join(uploads, name + '.json'), { user });
    return { url: imagePrefix + name };
  }, (req, res, next) => uploadParser(req, res, error => {
    if (error) return res.json({ code: 1, msg: error.status === 413 ? '单张图片不能超过 5 MB' : '上传内容格式有误' });
    next();
  }));
  app.get(imagePrefix + ':name', (req, res) => {
    if (!imageName.test(req.params.name)) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff');
    res.sendFile(req.params.name, { root: uploads, maxAge: '1d' }, error => {
      if (error && !res.headersSent) res.sendStatus(error.status || 404);
    });
  });

  function bucket(body) {
    const scope = body.scope || 'all';
    const key = clip(body.key, 40);
    if (scope === 'all') return 'all';
    if (scope === 'stock' && /^\d{1,2}\.\d{6}$/.test(key)) return 'stock:' + key;
    if (['industry', 'region'].includes(scope) && /^(BK\d+|(?:hangye|diyu)_[\w]+)$/i.test(key)) return scope + ':' + key;
    throw new Error('请选择有效的社区范围');
  }
  function hasUnselectedScope(body) {
    return ['stock', 'industry', 'region'].includes(body.scope) && !clip(body.key, 40);
  }
  const author = user => ({ nickname: accounts[user]?.profile?.nickname || '用户',
    avatar: accounts[user]?.profile?.avatar || '', deleted: Boolean(accounts[user]?.deletedAt) });
  function decorateComments(entry, user) {
    const byId = new Map(entry.comments.map(comment => [comment.id, comment]));
    return entry.comments.map(comment => {
      const parent = byId.get(comment.parentCommentId);
      return { id: comment.id, ...author(comment.user), isAuthor: comment.user === entry.user, mine: comment.user === user,
        canDelete: comment.user === user || entry.user === user, text: comment.text, time: comment.time,
        ...(parent ? { parentCommentId: parent.id, replyToNickname: author(parent.user).nickname } : {}) };
    });
  }
  const decorate = (entry, user) => ({
    id: entry.id, ...author(entry.user), mine: entry.user === user,
    text: entry.text, images: entry.images, time: entry.time, editedAt: entry.editedAt || 0,
    likes: entry.likes.length, liked: entry.likes.includes(user),
    comments: decorateComments(entry, user),
  });
  const compareNewest = (left, right) => Number(right.time) - Number(left.time)
    || (left.id === right.id ? 0 : left.id < right.id ? 1 : -1);
  route('community/list', (body, user, req) => {
    const admin = isAdmin(req, user);
    const keyword = clip(body.keyword, 40).toLowerCase();
    const sort = ['hot', 'recommended'].includes(body.sort) ? body.sort : 'newest';
    const data = readJson(file, {});
    const follows = sort === 'recommended' ? moderation().follows[user] || [] : [];
    const source = sort === 'recommended'
      ? follows.flatMap(key => Array.isArray(data[key]) ? data[key] : [])
      : (data[bucket(body)] || []);
    const posts = source.filter(post => (!post.hidden || post.user === user || admin)
      && (!keyword || post.text.toLowerCase().includes(keyword)));
    if (body.limit === undefined) return { posts: posts.slice().sort(compareNewest).slice(0, 100).map(post => decorate(post, user)) };

    const limit = Number(body.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('每页数量须为 1~50');
    let cursor = null;
    if (body.cursor !== undefined && body.cursor !== null) {
      if (typeof body.cursor !== 'string' || body.cursor.length > 256) throw new Error('分页位置无效');
      try { cursor = JSON.parse(Buffer.from(body.cursor, 'base64url').toString('utf8')); }
      catch { throw new Error('分页位置无效'); }
      if (!cursor || !Number.isFinite(cursor.time) || typeof cursor.id !== 'string' || !cursor.id || cursor.id.length > 80
        || (cursor.sort !== undefined && !['newest', 'hot'].includes(cursor.sort))
        || (['hot', 'recommended'].includes(cursor.sort) && !Number.isInteger(cursor.likes))) {
        throw new Error('分页位置无效');
      }
    }
    if (cursor && cursor.sort && cursor.sort !== sort) throw new Error('分页位置无效');
    const rankScore = post => sort === 'recommended' ? post.likes.length + post.comments.length * 2 : post.likes.length;
    const compare = sort === 'hot' || sort === 'recommended'
      ? ((left, right) => rankScore(right) - rankScore(left) || compareNewest(left, right))
      : compareNewest;
    const ordered = posts.slice().sort(compare).filter(post => {
      if (!cursor) return true;
      if (sort === 'hot' || sort === 'recommended') {
        const score = rankScore(post);
        return score < cursor.likes || (score === cursor.likes && (Number(post.time) < cursor.time
          || (Number(post.time) === cursor.time && post.id < cursor.id)));
      }
      return Number(post.time) < cursor.time || (Number(post.time) === cursor.time && post.id < cursor.id);
    });
    const page = ordered.slice(0, limit + 1);
    const hasMore = page.length > limit;
    const visible = page.slice(0, limit);
    const last = visible[visible.length - 1];
    const nextCursor = hasMore && last
      ? Buffer.from(JSON.stringify({ time: Number(last.time), id: last.id, sort, ...(sort === 'hot' || sort === 'recommended' ? { likes: rankScore(last) } : {}) })).toString('base64url')
      : null;
    return { posts: visible.map(post => decorate(post, user)), nextCursor };
  });
  function edit(endpoint, apply) {
    route('community/' + endpoint, (body, user, req) => {
      const data = readJson(file, {});
      const key = bucket(body);
      const posts = data[key] ||= [];
      const result = apply(posts, body, user, req);
      writeJson(file, data);
      return result;
    });
  }
  edit('post', (posts, body, user, req) => {
    const meta = moderation();
    if ((meta.mutes[user] || 0) > Date.now()) throw new Error('账号暂时无法发帖或评论');
    const text = clip(body.text, 1000);
    const images = Array.isArray(body.images) ? body.images : [];
    if (images.length > 3 || images.some(url => !storedImage(url, user))) throw new Error('请上传本账号的图片，最多三张');
    if (!text && !images.length) throw new Error('请输入正文或上传图片');
    const duplicateKey = user + ':' + bucket(body) + ':' + text + ':' + images.join('|');
    const previous = duplicatePosts.get(duplicateKey);
    if (previous && Date.now() - previous < 60000) throw new Error('请勿短时间重复发布相同内容');
    duplicatePosts.set(duplicateKey, Date.now());
    for (const [key, time] of duplicatePosts) if (Date.now() - time >= 60000) duplicatePosts.delete(key);
    const latestTime = posts.reduce((latest, item) => Math.max(latest, Number(item.time) || 0), 0);
    const post = { id: randomUUID(), user, text, images, time: Math.max(Date.now(), latestTime + 1), comments: [], likes: [] };
    posts.push(post);
    if (posts.length > 500) posts.shift();
    eventLog?.append({ event: 'post', user, ok: true, scope: body.scope || 'all', key: body.key || '', count: images.length, ip: req.ip, ua: req.headers?.['user-agent'] });
    logAction('post', user, req, { scope: body.scope || 'all', key: body.key || '', postId: analyticsId(post.id), contentLength: text.length });
    return { post: decorate(post, user) };
  });
  function editPost(endpoint, apply) {
    edit(endpoint, (posts, body, user, req) => {
      const post = posts.find(item => item.id === body.postId);
      if (!post) throw new Error('帖子不存在');
      return apply(post, body, user, req);
    });
  }
  editPost('comment', (post, body, user, req) => {
    const meta = moderation();
    if ((meta.mutes[user] || 0) > Date.now()) throw new Error('账号暂时无法发帖或评论');
    const text = clip(body.text, 500);
    if (!text) throw new Error('请输入评论');
    const parentCommentId = clip(body.parentCommentId, 80);
    const parent = parentCommentId ? post.comments.find(comment => comment.id === parentCommentId) : null;
    if (parentCommentId && !parent) throw new Error('被回复的评论不存在');
    post.comments.push({ id: randomUUID(), user, text, time: Date.now(), ...(parent ? { parentCommentId: parent.id } : {}) });
    if (post.comments.length > 200) post.comments.shift();
    notify(parent?.user || post.user, { type: 'comment', actor: user, postId: post.id, text: text.slice(0, 80) });
    eventLog?.append({ event: 'comment', user, ok: true, ip: req.ip, ua: req.headers?.['user-agent'] });
    logAction('comment', user, req, { scope: req.body?.scope || 'all', key: req.body?.key || '', postId: analyticsId(post.id), contentLength: text.length });
    return { count: post.comments.length };
  });
  editPost('post/edit', (post, body, user, req) => {
    if (post.user !== user) throw new Error('只能编辑自己的帖子');
    const text = clip(body.text, 1000);
    if (!text && !(post.images || []).length) throw new Error('请输入正文或保留图片');
    post.text = text;
    post.editedAt = Date.now();
    logAction('post_edit', user, req, { scope: body.scope || 'all', key: body.key || '', postId: analyticsId(post.id), contentLength: text.length });
    return { post: decorate(post, user) };
  });
  editPost('comment/delete', (post, body, user, req) => {
    const index = post.comments.findIndex(comment => comment.id === body.commentId);
    if (index < 0) throw new Error('评论不存在');
    const comment = post.comments[index];
    if (comment.user !== user && post.user !== user) throw new Error('无权删除这条评论');
    post.comments.splice(index, 1);
    for (const reply of post.comments) if (reply.parentCommentId === comment.id) {
      if (comment.parentCommentId) reply.parentCommentId = comment.parentCommentId;
      else delete reply.parentCommentId;
    }
    logAction('comment_delete', user, req, { scope: body.scope || 'all', key: body.key || '', postId: analyticsId(post.id) });
    return { deleted: true };
  });
  route('community/post/delete', (body, user, req) => {
    const data = readJson(file, {});
    const key = bucket(body);
    const posts = data[key] || [];
    const index = posts.findIndex(item => item.id === body.postId);
    if (index < 0) throw new Error('帖子不存在');
    if (posts[index].user !== user) throw new Error('只能删除自己的帖子');
    const [post] = posts.splice(index, 1);
    writeJson(file, data);
    removeUnreferencedImages(post.images || [], data);
    logAction('post_delete', user, req, { scope: body.scope || 'all', key: body.key || '', postId: analyticsId(post.id) });
    return { deleted: true };
  });
  editPost('like', (post, body, user, req) => {
    const liked = body.liked === true;
    const wasLiked = post.likes.includes(user);
    if (liked && !post.likes.includes(user)) {
      post.likes.push(user);
      notify(post.user, { type: 'like', actor: user, postId: post.id, text: '' });
    }
    if (!liked) post.likes = post.likes.filter(name => name !== user);
    if (wasLiked !== liked) logAction(liked ? 'like' : 'unlike', user, req,
      { scope: body.scope || 'all', key: body.key || '', postId: analyticsId(post.id) });
    return { liked, likes: post.likes.length };
  });
  route('community/report', (body, user, req) => {
    const key = bucket(body);
    const data = readJson(file, {});
    const post = (data[key] || []).find(item => item.id === body.postId);
    if (!post) throw new Error('帖子不存在');
    if (post.user === user) throw new Error('不能举报自己的帖子');
    const meta = moderation();
    if (meta.reports.some(item => item.postId === post.id && item.key === key && item.user === user)) throw new Error('你已举报过这条帖子');
    meta.reports.push({ id: randomUUID(), key, postId: post.id, targetUser: post.user, user, reason: clip(body.reason, 120), time: Date.now(), status: 'open' });
    if (meta.reports.length > 2000) meta.reports.splice(0, meta.reports.length - 2000);
    writeJson(moderationFile, meta);
    logAction('report', user, req, { scope: body.scope || 'all', key: body.key || '', postId: analyticsId(post.id) });
    return { reported: true };
  });
  route('community/moderation/list', (body, user, req) => {
    if (!isAdmin(req, user)) throw new Error('无权查看社区举报');
    return { reports: moderation().reports.slice(-200).reverse() };
  });
  route('community/moderation/action', (body, user, req) => {
    if (!isAdmin(req, user)) throw new Error('无权管理社区内容');
    const action = String(body.action || '');
    const data = readJson(file, {});
    const key = bucket(body);
    const post = (data[key] || []).find(item => item.id === body.postId);
    const meta = moderation();
    if (action === 'mute' || action === 'unmute') {
      const target = clip(body.targetUser, 20);
      if (!target || target === user) throw new Error('禁言目标无效');
      if (action === 'mute') {
        const duration = Number(body.durationMinutes);
        if (!Number.isInteger(duration) || duration < 1 || duration > 10080) throw new Error('禁言时长须为 1~10080 分钟');
        meta.mutes[target] = Date.now() + duration * 60000;
        logAction('mute', user, req, { targetId: analyticsId(target), durationMinutes: duration });
        const items = meta.notifications[target] ||= [];
        items.push({ id: randomUUID(), type: 'mute', actor: user, postId: '', text: '账号已被临时禁言', time: Date.now(), read: false });
        if (items.length > 100) items.splice(0, items.length - 100);
      } else {
        delete meta.mutes[target];
        logAction('unmute', user, req, { targetId: analyticsId(target) });
      }
    } else {
      if (!post) throw new Error('帖子不存在');
      if (action === 'hide') post.hidden = true;
      else if (action === 'restore') delete post.hidden;
      else throw new Error('管理操作无效');
      writeJson(file, data);
      logAction(action, user, req, { scope: body.scope || 'all', key: body.key || '', postId: analyticsId(post.id), targetId: analyticsId(post.user) });
      if (post.user !== user) {
        const items = meta.notifications[post.user] ||= [];
        items.push({ id: randomUUID(), type: action, actor: user, postId: post.id,
          text: action === 'hide' ? '帖子已被管理员隐藏' : '帖子已被管理员恢复', time: Date.now(), read: false });
        if (items.length > 100) items.splice(0, items.length - 100);
      }
      for (const report of meta.reports) if (report.postId === post.id && report.key === key && report.status === 'open') report.status = action === 'hide' ? 'hidden' : 'restored';
    }
    writeJson(moderationFile, meta);
    return { updated: true };
  });
  route('community/notifications', (body, user) => {
    const meta = moderation();
    const items = meta.notifications[user] || [];
    return { notifications: items.slice().reverse(), unread: items.filter(item => !item.read).length };
  });
  route('community/notifications/read', (body, user) => {
    const meta = moderation();
    const items = meta.notifications[user] || [];
    const ids = new Set(Array.isArray(body.ids) ? body.ids.filter(id => typeof id === 'string').slice(0, 100) : []);
    for (const item of items) if (!ids.size || ids.has(item.id)) item.read = true;
    writeJson(moderationFile, meta);
    return { unread: items.filter(item => !item.read).length };
  });
  route('community/follows', (body, user) => ({ follows: moderation().follows[user] || [] }));
  route('community/follows/toggle', (body, user, req) => {
    const key = bucket(body);
    if (key === 'all') throw new Error('总社区不支持关注');
    const meta = moderation();
    const follows = meta.follows[user] ||= [];
    const index = follows.indexOf(key);
    if (index >= 0) follows.splice(index, 1);
    else if (follows.length < 100) follows.push(key);
    else throw new Error('最多关注 100 个社区范围');
    writeJson(moderationFile, meta);
    logAction(index >= 0 ? 'unfollow' : 'follow', user, req, { scope: body.scope || 'all', key: body.key || '' });
    return { follows, followed: index < 0 };
  });
  route('community/activity', (body, user) => {
    const data = readJson(file, {});
    const kind = ['posts', 'comments', 'likes'].includes(body.kind) ? body.kind : 'posts';
    const rows = [];
    for (const [key, posts] of Object.entries(data)) {
      if (!Array.isArray(posts)) continue;
      for (const post of posts) {
        if (kind === 'posts' && post.user === user) rows.push({ key, postId: post.id, kind, time: post.time, text: post.text });
        if (kind === 'comments') for (const comment of post.comments || []) if (comment.user === user) rows.push({ key, postId: post.id, kind, commentId: comment.id, time: comment.time, text: comment.text });
        if (kind === 'likes' && post.likes.includes(user)) rows.push({ key, postId: post.id, kind, time: post.time, text: post.text });
      }
    }
    rows.sort((left, right) => Number(right.time) - Number(left.time));
    return { activity: rows.slice(0, 100) };
  });
  route('community/analytics', (body, user) => {
    const resultFile = path.join(directory, 'community-stats.json');
    const payload = readJson(resultFile, null);
    if (!payload || !Array.isArray(payload.scopes) || !Array.isArray(payload.hotPosts)) {
      return { available: false, scopes: [], hotPosts: [] };
    }
    const key = bucket(body);
    const scopeKey = key === 'all' ? 'all:all' : key;
    const scopes = payload.scopes.filter(item => item.scopeKey === scopeKey);
    const ranked = payload.hotPosts.filter(item => item.scopeKey === scopeKey).slice(0, 10);
    const current = readJson(file, {})[key] || [];
    const byHash = new Map(current.filter(post => !post.hidden).map(post => [analyticsId(post.id), post]));
    const hotPosts = ranked.flatMap(item => {
      const post = byHash.get(item.postId);
      return post ? [{ ...decorate(post, user), score: item.score, commentCount: item.comments, likeCount: item.likes }] : [];
    });
    return { available: true, generatedAt: Number(payload.generatedAt) || 0, engine: String(payload.engine || ''), scopes, hotPosts };
  });
  route('community/realtime-analytics', body => {
    if (process.env.PANPANLE_REALTIME_ANALYTICS !== '1') {
      return { enabled: false, available: false, scopes: [], engine: '', generatedAt: 0 };
    }
    const payload = readRealtimeStats(path.join(directory, 'community-realtime-stats.json'));
    if (!payload) return { enabled: true, available: false, scopes: [], engine: '', generatedAt: 0 };
    if (hasUnselectedScope(body)) {
      return { enabled: true, available: true, generatedAt: payload.generatedAt, engine: payload.engine, scopes: [] };
    }
    const key = bucket(body);
    const scopeKey = key === 'all' ? 'all:all' : key;
    return {
      enabled: true,
      available: true,
      generatedAt: payload.generatedAt,
      engine: payload.engine,
      scopes: payload.scopes.filter(item => item.scopeKey === scopeKey),
    };
  });
}

module.exports = { mountCommunity };
