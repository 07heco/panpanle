<script setup lang="ts">
import { sessionToken } from './browser-session';
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { errorMessage } from './api';
import { accountRequest } from './community-api';

type Position = { name?: string; shares: number; price?: number; mktValue?: number };
type Entry = { nickname: string; avatar?: string; me: boolean; total: number; day: number | null; week: number | null; all: number | null;
  positions?: Record<string, Position> };
const metric = shallowRef<'day' | 'week' | 'all'>('all');
const metrics = [
  { key: 'all', title: '总榜', label: '总收益率' }, { key: 'week', title: '周榜', label: '周收益率' },
  { key: 'day', title: '日榜', label: '日收益率' },
] as const;
const medals = ['🥇', '🥈', '🥉'];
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
function changed() {
  if (sessionToken() !== token.value) void refresh();
}
onMounted(() => {
  void refresh();
  document.addEventListener('panpanle:account-changed', changed);
});
onBeforeUnmount(() => {
  generation++;
  document.removeEventListener('panpanle:account-changed', changed);
});
</script>

<template>
  <section class="returns-layout" aria-label="模拟盘收益榜">
    <p v-if="!token" class="notice"><a href="/account/?panel=login&amp;returnTo=%2Freturns%2F">登录后查看收益榜</a></p>
    <template v-else>
      <div class="order-subtabs" role="group" aria-label="榜单">
        <button v-for="option in metrics" :key="option.key" type="button" :class="{ active: metric === option.key }"
          :aria-pressed="metric === option.key" @click="metric = option.key">{{ option.title }}</button>
        <button class="refresh" type="button" :disabled="loading" @click="refresh">↻ 刷新</button>
      </div>
      <p v-if="message" class="notice" role="alert">{{ message }}</p>
      <p v-else-if="loading" class="notice" role="status">正在读取存档收益…</p>
      <p v-else-if="!ranked.length" class="notice">当前榜单暂无可统计的存档。</p>
      <section v-else class="workspace-table">
        <p class="rank-message">按收益率高低排名。日榜以昨收、周榜以本周一前、总榜以初始资金为基准。</p>
        <div class="rank-scroll" tabindex="0">
          <table id="profit-rank-table">
            <thead><tr><th scope="col">排名</th><th scope="col">用户</th><th scope="col">总资产</th><th scope="col">{{ metrics.find(item => item.key === metric)?.label }}</th></tr></thead>
            <tbody><tr v-for="(row, index) in ranked" :key="index" :class="{ own: row.me }">
              <td><span :aria-label="'第 ' + (index + 1) + ' 名'">{{ medals[index] ?? index + 1 }}</span></td>
              <td>
                <div class="rank-user">
                  <img v-if="row.avatar" :src="row.avatar" alt="" width="22" height="22">
                  <span v-else class="avatar" aria-hidden="true">{{ row.nickname.slice(0, 1) }}</span>
                  {{ row.nickname }} <b v-if="row.me">（我）</b>
                </div>
              </td>
              <td class="num">{{ amount.format(row.total) }}</td>
              <td class="num" :class="{ up: Number(row[metric]) > 0, down: Number(row[metric]) < 0 }">{{ row[metric]?.toFixed(2) }}%</td>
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
  </section>
</template>

<style scoped>
.returns-layout { padding: 8px 10px; }
.refresh { margin-left: auto; }
.rank-message { padding: 8px 10px 10px; text-align: right; color: var(--dim); }
.rank-scroll { overflow: auto; }
#profit-rank-table :is(th, td):nth-child(2) { text-align: left; }
#profit-rank-table :is(th, td):first-child { width: 70px; }
#profit-rank-table tr.own { background: rgb(234 179 8 / 8%); }
.rank-user { display: flex; align-items: center; gap: 6px; }
.rank-user :is(img, .avatar) { width: 22px; height: 22px; border-radius: 50%; object-fit: cover; }
.avatar { display: grid; place-items: center; color: white; background: #2865d8; }
.rank-user b { color: var(--yellow); }
.notice { padding: 8px 10px; }
.notice summary { cursor: pointer; }
.notice ul { padding-left: 20px; }
</style>
