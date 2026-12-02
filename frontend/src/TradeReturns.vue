<script setup lang="ts">
import { sessionToken } from './browser-session';
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import WorkspaceHeader from './WorkspaceHeader.vue';
import { errorMessage } from './api';
import { accountRequest } from './community-api';

type Position = { name?: string; shares: number; price?: number; mktValue?: number };
type Entry = { nickname: string; me: boolean; total: number; day: number | null; week: number | null; all: number | null;
  positions?: Record<string, Position> };
const metric = shallowRef<'day' | 'week' | 'all'>('all');
const entries = shallowRef<Entry[]>([]);
const loading = shallowRef(false);
const message = shallowRef('');
const token = shallowRef(sessionToken());
const ranked = computed(() => [...entries.value].filter(row => row[metric.value] != null)
  .sort((a, b) => b[metric.value]! - a[metric.value]!));
const ownPositions = computed(() => entries.value.find(entry => entry.me)?.positions);
const amount = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let generation = 0;

async function refresh() {
  const request = ++generation;
  token.value = sessionToken();
  entries.value = [];
  message.value = '';
  loading.value = !!token.value;
  if (!token.value) return;
  try {
    const result = await accountRequest<{ list: Entry[] }>('rank/list');
    if (request === generation) entries.value = result.list;
  } catch (cause) {
    if (request === generation) message.value = errorMessage(cause);
  } finally {
    if (request === generation) loading.value = false;
  }
}
function changed(event: StorageEvent) {
  if (event.key === null || event.key === 'tdx_token') void refresh();
}
onMounted(() => {
  void refresh();
  window.addEventListener('storage', changed);
});
onBeforeUnmount(() => {
  generation++;
  window.removeEventListener('storage', changed);
});
</script>

<template>
  <WorkspaceHeader />
  <main>
    <header class="page-header"><h1>模拟盘收益榜</h1><a href="/account/">账户总览</a></header>
    <p v-if="!token" class="notice"><a href="/account/">登录后查看收益榜</a></p>
    <template v-else>
      <div class="history-controls">
        <label>榜单 <select v-model="metric"><option value="all">总收益</option><option value="week">本周</option><option value="day">当日</option></select></label>
        <button type="button" :disabled="loading" @click="refresh">刷新</button>
      </div>
      <p v-if="message" class="notice" role="alert">{{ message }}</p>
      <p v-else-if="loading" class="notice" role="status">正在读取存档收益…</p>
      <p v-else-if="!ranked.length" class="notice">当前榜单暂无可统计的存档。</p>
      <section v-else class="workspace-table">
        <p class="rank-message">以服务端已保存的模拟盘和北京时间计算。</p>
        <div class="rank-scroll" tabindex="0">
          <table>
            <thead><tr><th scope="col">排名</th><th scope="col">昵称</th><th scope="col">总资产</th><th scope="col">收益率</th></tr></thead>
            <tbody><tr v-for="(row, index) in ranked" :key="index">
              <td>{{ index + 1 }}</td><td>{{ row.nickname }}{{ row.me ? '（我）' : '' }}</td>
              <td>{{ amount.format(row.total) }}</td><td>{{ row[metric]?.toFixed(2) }}%</td>
            </tr></tbody>
          </table>
        </div>
      </section>
      <details v-if="ownPositions" class="notice">
        <summary>我的持仓明细</summary>
        <ul v-if="Object.keys(ownPositions).length">
          <li v-for="(position, secid) in ownPositions" :key="secid">
            {{ position.name || secid }} · {{ position.shares }} 股 · {{ amount.format(position.mktValue ?? (position.price ?? 0) * position.shares) }} 元
          </li>
        </ul>
        <p v-else>暂无持仓。</p>
      </details>
    </template>
  </main>
</template>
