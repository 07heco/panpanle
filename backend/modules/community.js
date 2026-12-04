const express = require('express');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readJson, writeJson } = require('./account-state');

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
  const uploads = path.join(directory, 'community-uploads');
  const uploadParser = express.json({ limit: '7mb' });
  function storedImage(url, user) {
    if (typeof url !== 'string' || !url.startsWith(imagePrefix)) return false;
    const filename = url.slice(imagePrefix.length);
    if (!imageName.test(filename)) return false;
    return readJson(path.join(uploads, filename + '.json'), null)?.user === user;
  }
  function route(endpoint, run, parser = (_req, _res, next) => next()) {
    app.post('/api/user/' + endpoint, parser, (req, res) => {
      const user = checkToken(req);
      if (!user) return res.json({ code: 1, msg: '请先登录' });
      try {
        return res.json({ code: 0, ...run(req.body, user, req) });
      } catch (error) {
        const event = endpoint === 'profile/save' ? 'profile' : endpoint === 'community/post' ? 'post' : endpoint === 'community/comment' ? 'comment' : '';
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
  const author = user => ({ nickname: accounts[user]?.profile?.nickname || user.slice(0, 1) + '***',
    avatar: accounts[user]?.profile?.avatar || '', deleted: Boolean(accounts[user]?.deletedAt) });
  const decorate = (entry, user) => ({
    id: entry.id, ...author(entry.user), text: entry.text, images: entry.images, time: entry.time,
    likes: entry.likes.length, liked: entry.likes.includes(user),
    comments: entry.comments.map(comment => ({ id: comment.id, ...author(comment.user), text: comment.text, time: comment.time })),
  });
  route('community/list', (body, user) => ({
    posts: (readJson(file, {})[bucket(body)] || []).slice(-100).reverse().map(post => decorate(post, user)),
  }));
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
    const text = clip(body.text, 1000);
    const images = Array.isArray(body.images) ? body.images : [];
    if (images.length > 3 || images.some(url => !storedImage(url, user))) throw new Error('请上传本账号的图片，最多三张');
    if (!text && !images.length) throw new Error('请输入正文或上传图片');
    const post = { id: randomUUID(), user, text, images, time: Date.now(), comments: [], likes: [] };
    posts.push(post);
    if (posts.length > 500) posts.shift();
    eventLog?.append({ event: 'post', user, ok: true, scope: body.scope || 'all', key: body.key || '', count: images.length, ip: req.ip, ua: req.headers?.['user-agent'] });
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
    const text = clip(body.text, 500);
    if (!text) throw new Error('请输入评论');
    post.comments.push({ id: randomUUID(), user, text, time: Date.now() });
    if (post.comments.length > 200) post.comments.shift();
    eventLog?.append({ event: 'comment', user, ok: true, ip: req.ip, ua: req.headers?.['user-agent'] });
    return { count: post.comments.length };
  });
  editPost('like', (post, body, user) => {
    const liked = body.liked === true;
    if (liked && !post.likes.includes(user)) post.likes.push(user);
    if (!liked) post.likes = post.likes.filter(name => name !== user);
    return { liked, likes: post.likes.length };
  });
}

module.exports = { mountCommunity };
