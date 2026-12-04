<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ElButton, ElInput } from 'element-plus';
import 'element-plus/es/components/button/style/css';
import 'element-plus/es/components/input/style/css';
import { hashPassword } from '../password-hash.mjs';
import WorkspaceHeader from './WorkspaceHeader.vue';
import AccountProfile from './AccountProfile.vue';
import { errorMessage, postJson } from './api';

type Result = { code: number; msg?: string; user?: string; token?: string };
type Position = { name?: string; shares: number; mktValue?: number; price?: number; frozen?: number };
type Entry = { t?: number; name?: string; secid?: string; side?: string; price?: number; shares?: number; status?: string; frozen?: number };
type State = { cash: number; positions?: Record<string, Position>; orders?: Entry[]; pending?: Entry[]; trades?: Entry[] };
type Performance = { day: number | null; week: number | null; all: number | null; total: number; frozen: number; marketValue: number };
const user = ref('');
const username = ref(localStorage.getItem('tdx_remember_user') ?? '');
const remember = ref(true);
const password = ref('');
const newPassword = ref('');
const changeOpen = ref(false);
const profileOpen = ref(false);
const pending = ref(false);
const error = ref('');
const message = ref('');
const state = ref<State | null>(null);
const performance = ref<Performance>();
const tokenKey = 'tdx_token';
const cash = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const positionValue = (position: Position) => position.mktValue ?? (position.price ?? 0) * position.shares;
const marketValue = computed(() => Object.values(state.value?.positions ?? {}).reduce((total, position) => total + positionValue(position), 0));
const frozen = computed(() => (state.value?.pending ?? []).reduce((total, order) => total + (order.side === 'B' ? order.frozen || 0 : 0), 0));
const orders = computed(() => [...(state.value?.pending ?? []), ...(state.value?.orders ?? [])]);
const symbolName = (entry: Entry) => entry.name || entry.secid || '—';
const timeLabel = (t?: number) => t ? new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '—';

async function run(work: () => Promise<void>) {
  if (pending.value) return;
  pending.value = true;
  error.value = '';
  message.value = '';
  try { await work(); } catch (cause) { error.value = errorMessage(cause); }
  finally { pending.value = false; }
}

function check<T extends Result>(result: T): T {
  if (result.code !== 0) throw new Error(result.msg || '操作失败');
  return result;
}

async function loadAccount() {
  const token = localStorage.getItem(tokenKey);
  if (!token) return;
  const session = await postJson<Result>('/api/user/session', { token });
  if (token !== localStorage.getItem(tokenKey)) return;
  if (session.code !== 0) {
    localStorage.removeItem(tokenKey);
    user.value = '';
    state.value = null;
    return;
  }
  user.value = session.user ?? '';
  const saved = check(await postJson<Result & { state?: State; notice?: string; performance?: Performance }>(
    '/api/trade/getstate', { token, versioned: true, performance: true }));
  if (token !== localStorage.getItem(tokenKey)) return;
  state.value = saved.state ?? null;
  performance.value = saved.performance;
  if (saved.notice) message.value = saved.notice;
}

function signIn(action: 'login' | 'register') {
  return run(async () => {
    const name = username.value.trim();
    if (!name || !password.value) throw new Error('请输入账号和密码');
    if (action === 'register' && password.value.length < 6) throw new Error('密码至少 6 位');
    const hash = await hashPassword(password.value);
    const result = check(await postJson<Result>('/api/user/' + action, { user: name, hash }));
    if (!result.token) throw new Error('登录响应缺少会话');
    localStorage.setItem(tokenKey, result.token);
    if (remember.value) localStorage.setItem('tdx_remember_user', name);
    else localStorage.removeItem('tdx_remember_user');
    password.value = '';
    await loadAccount();
  });
}

function signOut() {
  return run(async () => {
    check(await postJson<Result>('/api/user/logout', { token: localStorage.getItem(tokenKey) }));
    localStorage.removeItem(tokenKey);
    user.value = '';
    state.value = null;
    changeOpen.value = false;
    profileOpen.value = false;
    password.value = '';
    newPassword.value = '';
  });
}

function changePassword() {
  return run(async () => {
    if (!password.value || newPassword.value.length < 6) throw new Error('请输入原密码，新密码至少 6 位');
    const [oldHash, newHash] = await Promise.all([hashPassword(password.value), hashPassword(newPassword.value)]);
    check(await postJson<Result>('/api/user/password', { token: localStorage.getItem(tokenKey), oldHash, newHash }));
    password.value = '';
    newPassword.value = '';
    changeOpen.value = false;
    message.value = '密码已修改。';
  });
}

function sessionChanged(event: StorageEvent) {
  if (event.key !== null && event.key !== tokenKey) return;
  user.value = '';
  state.value = null;
  profileOpen.value = changeOpen.value = false;
  error.value = message.value = '';
  void loadAccount().catch(cause => { error.value = errorMessage(cause); });
}
onMounted(() => {
  void run(loadAccount);
  window.addEventListener('storage', sessionChanged);
});
onBeforeUnmount(() => window.removeEventListener('storage', sessionChanged));
</script>

<template>
  <WorkspaceHeader />
  <main>
    <header class="page-header">
      <h1>{{ user ? '账户总览' : '用户登录' }}</h1>
      <a href="/?view=user">经典账户页</a>
    </header>
    <p v-if="error" class="notice" role="alert">{{ error }}</p>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <form v-if="!user" class="form-panel" @submit.prevent="signIn('login')">
      <label>账号 <ElInput v-model="username" aria-label="账号" autocomplete="username" maxlength="20" /></label>
      <label>密码 <ElInput v-model="password" aria-label="密码" autocomplete="current-password" type="password" show-password /></label>
      <label class="checkbox-label"><input v-model="remember" type="checkbox" /> 记住账号</label>
      <div class="form-actions">
        <ElButton native-type="submit" type="primary" :loading="pending">登录</ElButton>
        <ElButton :disabled="pending" @click="signIn('register')">注册</ElButton>
      </div>
    </form>
    <template v-else>
      <div class="section-actions">
        <strong>{{ user }}</strong>
        <a href="/?view=user&panel=record">账户档案与安全摘要</a>
        <a href="/?view=user&panel=trade">打开模拟交易</a>
        <ElButton :disabled="pending" @click="run(loadAccount)">刷新</ElButton>
        <ElButton :disabled="pending" @click="changeOpen = !changeOpen">修改密码</ElButton>
        <ElButton :disabled="pending" @click="profileOpen = !profileOpen">个人资料</ElButton>
        <a href="/community/">社区</a>
        <a href="/returns/">模拟盘收益榜</a>
        <ElButton :disabled="pending" @click="signOut">退出</ElButton>
      </div>
      <AccountProfile v-if="profileOpen" :key="user" />
      <form v-if="changeOpen" class="form-panel" @submit.prevent="changePassword">
        <label>原密码 <ElInput v-model="password" aria-label="原密码" type="password" autocomplete="current-password" /></label>
        <label>新密码 <ElInput v-model="newPassword" aria-label="新密码" type="password" autocomplete="new-password" /></label>
        <ElButton native-type="submit" type="primary" :loading="pending">确认修改</ElButton>
      </form>
      <p v-if="!state && !pending" class="notice">此账户暂无服务端模拟盘存档。</p>
      <template v-if="state">
        <dl class="stats">
          <div><dt>可用资金</dt><dd>{{ cash(state.cash) }}</dd></div>
          <div><dt>冻结资金</dt><dd>{{ cash(performance?.frozen ?? frozen) }}</dd></div>
          <div><dt>持仓市值</dt><dd>{{ cash(performance?.marketValue ?? marketValue) }}</dd></div>
          <div><dt>总资产</dt><dd>{{ cash(performance?.total ?? state.cash + frozen + marketValue) }}</dd></div>
          <div><dt>日收益率</dt><dd>{{ performance?.day != null ? performance.day.toFixed(2) + '%' : '—' }}</dd></div>
          <div><dt>周收益率</dt><dd>{{ performance?.week != null ? performance.week.toFixed(2) + '%' : '—' }}</dd></div>
        </dl>
        <section class="workspace-table">
          <h2>持仓</h2>
          <div class="rank-scroll" tabindex="0">
            <table>
              <thead><tr><th scope="col">证券</th><th scope="col">股数</th><th scope="col">市值</th></tr></thead>
              <tbody>
                <tr v-for="(position, secid) in state.positions" :key="secid">
                  <td>{{ position.name || secid }}</td>
                  <td>{{ position.shares }} <span v-if="position.frozen">（冻结 {{ position.frozen }} 股）</span></td>
                  <td>{{ cash(positionValue(position)) }}</td>
                </tr>
                <tr v-if="!Object.keys(state.positions ?? {}).length"><td colspan="3">暂无持仓</td></tr>
              </tbody>
            </table>
          </div>
        </section>
        <section v-for="[title, entries] in [['委托', orders], ['成交', state.trades ?? []]] as const" :key="title" class="workspace-table">
          <h2>{{ title }}</h2>
          <div class="rank-scroll" tabindex="0">
            <table>
              <thead><tr><th scope="col">证券</th><th scope="col">方向</th><th scope="col">价格</th><th scope="col">数量</th><th scope="col">时间</th><th scope="col">状态</th></tr></thead>
              <tbody>
                <tr v-for="(entry, index) in entries" :key="index">
                  <td>{{ symbolName(entry) }}</td><td>{{ entry.side === 'B' ? '买入' : entry.side === 'S' ? '卖出' : '—' }}</td>
                  <td>{{ entry.price == null ? '—' : cash(entry.price) }}</td><td>{{ entry.shares ?? '—' }}</td>
                  <td>{{ timeLabel(entry.t) }}</td><td>{{ entry.status || (title === '成交' ? '已成交' : '—') }}</td>
                </tr>
                <tr v-if="!entries.length"><td colspan="6">暂无{{ title }}</td></tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>
    </template>
  </main>
</template>
