<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import MarketRegionMap from './MarketRegionMap.vue';
import { apiJson } from './api';

type Overview = { total: number; listed?: number; up: number; flat: number; down: number; avg: number;
  buckets: { label: string; count: number; direction: number }[]; source: string; ts: number; dataTs?: number; stale: boolean; complete?: boolean };
type Region = { code: string; name: string; pct: number | null; count?: number };
type Response = { code: number; msg?: string; source?: string; cachedAge?: number; cachedAt?: number };
type RegionResponse = Response & { list: Region[]; ts?: number };
const overview = shallowRef<Overview>();
const regions = shallowRef<Region[]>([]);
const regionSource = shallowRef('');
const overviewError = shallowRef('');
const regionError = shallowRef('');
const ascendingRegions = computed(() => [...regions.value].sort((a, b) => (a.pct ?? Infinity) - (b.pct ?? Infinity)));
const refreshing = shallowRef(false);
const regionView = shallowRef<'ranking' | 'map'>('ranking');
const largest = computed(() => Math.max(1, ...(overview.value?.buckets.map(bucket => bucket.count) ?? [])));
const dateTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
const shanghaiClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', weekday: 'short', hour: '2-digit', minute: '2-digit' });
const formatPercent = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) + '%' : '—';
const tone = (value: number | null | undefined) => !value ? '' : value > 0 ? 'gain' : 'loss';
let timer: ReturnType<typeof setTimeout>;
let refreshRequest: AbortController | undefined;

function refreshDelay() {
  const parts = shanghaiClock.formatToParts(new Date());
  const weekday = parts.find(part => part.type === 'weekday')?.value;
  const hhmm = parts.filter(part => part.type === 'hour' || part.type === 'minute').map(part => part.value).join(':');
  const active = weekday && !['Sat', 'Sun'].includes(weekday) && ((hhmm >= '09:15' && hhmm < '11:31') || (hhmm >= '13:00' && hhmm < '15:01'));
  return active ? 15000 : 300000;
}

async function refresh() {
  clearTimeout(timer);
  refreshRequest?.abort();
  const controller = refreshRequest = new AbortController();
  const options = { signal: controller.signal, cache: 'no-store' as const };
  refreshing.value = true;
  const [market, boards] = await Promise.allSettled([
    apiJson<Overview & Response>('/api/market/overview', options),
    loadRegions(options),
  ]);
  if (controller.signal.aborted) return;
  if (market.status === 'fulfilled' && market.value.code === 0) {
    overview.value = market.value;
    overviewError.value = '';
  } else {
    overviewError.value = (market.status === 'fulfilled' && market.value.msg) || '涨跌分布暂不可用。';
  }
  if (boards.status === 'fulfilled' && boards.value.code === 0 && boards.value.list.length) {
    regions.value = [...boards.value.list].sort((a, b) => (b.pct ?? -Infinity) - (a.pct ?? -Infinity));
    regionSource.value = ({ eastmoney: '东方财富', sina: '新浪', 'sina-cache': '新浪缓存', 'em-cache': '东方财富缓存', 'local-calc': '本地行情计算' } as Record<string, string>)[boards.value.source ?? ''] ?? '';
    if (boards.value.cachedAt != null) regionSource.value += ` · 记录于 ${dateTime.format(boards.value.cachedAt)}`;
    else if (boards.value.ts != null) regionSource.value += ` · 更新于 ${dateTime.format(boards.value.ts)}`;
    if (boards.value.cachedAge != null) regionSource.value += ` · 已缓存 ${boards.value.cachedAge} 分钟`;
    regionError.value = '';
  } else {
    regionError.value = '地区行情暂不可用。';
  }
  refreshing.value = false;
  if (!document.hidden) timer = setTimeout(refresh, refreshDelay());
}

async function loadRegions(options: { signal: AbortSignal; cache: 'no-store' }): Promise<RegionResponse> {
  try {
    const live = await apiJson<RegionResponse>('/api/market/region', options);
    if (live.code === 0 && Array.isArray(live.list) && live.list.length) return live;
  } catch (error) {
    if (options.signal.aborted) throw error;
  }
  return apiJson<RegionResponse>('/api/sectors?type=region', options);
}

function openRegion(region: Region) {
  location.assign('/terminal/?' + new URLSearchParams({ region: region.code, name: region.name }));
}

function visibilityChanged() {
  if (document.hidden) clearTimeout(timer);
  else void refresh();
}

onMounted(() => {
  void refresh();
  document.addEventListener('visibilitychange', visibilityChanged);
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  refreshRequest?.abort();
  document.removeEventListener('visibilitychange', visibilityChanged);
});
</script>

<template>
  <main class="market-page">
    <header class="market-head">
      <h1>市场概览</h1>
      <p v-if="overview" class="market-message">
        有效样本 {{ overview.total }}<template v-if="overview.listed && overview.listed >= overview.total"> / {{ overview.listed }}</template> 只
        · {{ overview.source === 'light' ? '轻量行情' : overview.source === 'sample' ? '首批样本' : overview.source === 'skeleton' ? '基础行情' : '整表快照' }}
        {{ overview.complete ? '' : ' · 部分覆盖' }}{{ overview.stale && overview.dataTs ? ' · 报价较早' : '' }}
        {{ overview.stale && !overview.dataTs && overview.source !== 'sample' ? '（较早缓存）' : '' }}
        · {{ overview.dataTs ? '最新报价 ' + dateTime.format(overview.dataTs) : '缓存记录 ' + dateTime.format(overview.ts) }}
      </p>
      <button class="market-button" type="button" aria-label="刷新行情" :disabled="refreshing" @click="refresh">刷新</button>
      <a class="market-button market-community" href="/community/">社区</a>
    </header>
    <div class="market-layout" :data-region-view="regionView">
      <div class="market-summary">
        <section class="market-card">
          <h2>全市场个股涨跌分布</h2>
          <p v-if="overviewError" class="market-message" role="status">{{ overviewError }}{{ overview ? ' 下方保留上次结果。' : '' }}</p>
          <p v-else-if="!overview && refreshing" class="market-message" role="status">正在读取行情样本…</p>
          <template v-if="overview">
            <ol class="breadth" aria-label="各涨跌幅区间股票数">
              <li v-for="bucket in overview.buckets" :key="bucket.label" :class="tone(bucket.direction)">
                <div class="bar-track">
                  <div class="bar-value" :style="{ height: bucket.count / largest * 100 + '%' }">
                    <strong>{{ bucket.count }}</strong>
                  </div>
                </div>
                <span>{{ bucket.label }}</span>
              </li>
            </ol>
            <div class="breadth-summary">
              上涨 <strong class="gain">{{ overview.up }}</strong>
              平盘 <strong>{{ overview.flat }}</strong>
              下跌 <strong class="loss">{{ overview.down }}</strong>
              平均涨跌 <strong :class="tone(overview.avg)">{{ formatPercent(overview.avg) }}</strong>
            </div>
            <div class="breadth-share" aria-hidden="true">
              <span v-for="(count, index) in [overview.up, overview.flat, overview.down]" :key="index"
                :style="{ flexGrow: count }"></span>
            </div>
          </template>
        </section>
        <div class="region-view-switch" role="group" aria-label="地区行情视图">
          <button type="button" :aria-pressed="regionView === 'ranking'" aria-controls="market-region-ranking"
            @click="regionView = 'ranking'">地区榜</button>
          <button type="button" :aria-pressed="regionView === 'map'" aria-controls="market-region-map"
            @click="regionView = 'map'">地图</button>
        </div>
        <section id="market-region-ranking" class="market-card rankings">
          <h2>地区涨跌榜</h2>
          <p v-if="regionError" class="market-message" role="status">{{ regionError }}{{ regions.length ? ' 下方保留上次结果。' : '' }}</p>
          <p v-if="regionSource" class="market-message">{{ regionSource }}</p>
          <div v-if="regions.length" class="region-columns">
            <ol v-for="{label, rows} in [{label: '涨跌幅由高到低', rows: regions}, {label: '涨跌幅由低到高', rows: ascendingRegions}]"
              :key="label" class="region-ranking" :aria-label="label">
              <li class="rank-title" aria-hidden="true">{{ label }}</li>
              <li v-for="(region, index) in rows" :key="region.code">
                <button class="rank-button" type="button" @click="openRegion(region)">
                  <span><span class="place" aria-hidden="true">{{ index + 1 }}</span>{{ region.name }}</span>
                  <span :class="tone(region.pct)">{{ formatPercent(region.pct) }}</span>
                </button>
              </li>
            </ol>
          </div>
        </section>
      </div>
      <section id="market-region-map" class="market-card map-card">
        <header class="map-heading">
          <h2>地区涨跌分布</h2>
          <p class="market-message">地区板块涨跌幅 · <strong>双击省份进入该地区板块</strong></p>
        </header>
        <p v-if="regionError" class="market-message" role="status">{{ regionError }}{{ regions.length ? ' 下方保留上次结果。' : '' }}</p>
        <p v-if="regionSource" class="market-message">{{ regionSource }}</p>
        <MarketRegionMap :regions="regions" @open="openRegion" />
      </section>
    </div>
  </main>
</template>

<style scoped>
.market-page {
  --muted: var(--dim);
  --surface: var(--panel2);
  --gain: var(--up);
  --loss: var(--down);
  width: 100%; flex: 1; min-height: 0; overflow: auto; padding: 16px 18px 20px; font-size: 13px;
  background: var(--bg);
}
body:not(.view-market) .market-page { display: none; }
.gain { color: var(--gain); }
.loss { color: var(--loss); }
.market-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px 12px; margin-bottom: 14px; }
.market-head h1 { font-size: 23px; white-space: nowrap; }
.market-message { color: var(--muted); }
.market-button { margin-left: auto; padding: 4px 12px; border: 1px solid var(--border); border-radius: 6px; color: var(--text); background: var(--surface); cursor: pointer; white-space: nowrap; }
.market-button:disabled { opacity: .55; cursor: progress; }
.market-community { display: none; }
.market-layout { display: grid; grid-template-columns: minmax(320px, 2fr) minmax(0, 3fr); align-items: start; gap: 14px; }
.market-summary { min-width: 0; display: grid; gap: 14px; }
.region-view-switch { display: none; }
.market-card { padding: 10px 14px 12px; background: var(--panel); border: 1px solid var(--border); border-radius: 7px; min-width: 0; }
.market-card h2 { font-size: 14px; line-height: 1.4; margin-bottom: 10px; }
.map-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; }
.map-heading strong { color: var(--yellow); }
.breadth { display: flex; align-items: stretch; gap: 2px; height: 216px; padding: 16px 0 0; margin: 0; list-style: none; }
.breadth li { display: flex; flex: 1; min-width: 0; flex-direction: column; align-items: center; }
.breadth li > span { margin-top: 7px; color: var(--muted); white-space: nowrap; font-size: 10px; }
.bar-track { flex: 1; width: 100%; display: flex; justify-content: center; align-items: flex-end; }
.bar-value { position: relative; width: 56%; max-width: 54px; min-width: 5px; border-radius: 2px 2px 0 0; background: #5b6472; }
.bar-value strong { position: absolute; left: 50%; top: -16px; transform: translateX(-50%); font: bold 12px Consolas, monospace; }
.gain .bar-value { background: #cd6770; }
.loss .bar-value { background: #499c80; }
.breadth-summary { margin-top: 10px; color: var(--muted); }
.breadth-summary strong { margin-right: 12px; font: bold 15px Consolas, monospace; }
.breadth-share { display: flex; height: 9px; margin-top: 8px; border-radius: 3px; overflow: hidden; background: #232b38; }
.breadth-share span:first-child { background: #ef4444; }
.breadth-share span:nth-child(2) { background: #5b6472; }
.breadth-share span:last-child { background: #22c55e; }
.region-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; margin-top: 6px; }
.region-ranking { max-height: 446px; overflow: auto; list-style: none; margin: 0; padding: 0; }
.rank-title { color: var(--accent); padding: 4px 0; }
.rank-button { width: 100%; display: flex; align-items: center; justify-content: space-between; padding: 3px 4px; border: 0; border-bottom: 1px solid var(--border); background: none; color: inherit; cursor: pointer; font: inherit; }
.rank-button:hover { background: var(--surface); }
.place { display: inline-block; width: 24px; color: var(--muted); text-align: left; }
@media (max-width: 900px) {
  .market-layout { grid-template-columns: minmax(0, 1fr); }
  .region-view-switch { display: flex; gap: 6px; }
  .region-view-switch button { min-height: 44px; padding-inline: 12px; border: 1px solid var(--border); border-radius: 5px; color: var(--text); background: var(--surface); cursor: pointer; }
  .region-view-switch button[aria-pressed="true"] { color: var(--yellow); border-color: var(--yellow); }
  .market-layout[data-region-view="map"] .rankings,
  .market-layout[data-region-view="ranking"] .map-card { display: none; }
  .region-ranking { max-height: none; overflow: visible; }
}
@media (max-width: 760px) {
  .market-page { padding-inline: 10px; }
  .market-card { padding-inline: 8px; border-radius: 6px; }
  .region-columns { gap: 10px; }
  .rank-button, .market-button { min-height: 44px; }
  .market-head { align-items: center; gap: 8px; }
  .market-head > .market-message { order: 1; flex-basis: 100%; }
  .market-community { display: inline-flex; align-items: center; margin-left: 0; text-decoration: none; }
  .breadth { height: 148px; }
  .breadth li > span { white-space: normal; text-align: center; }
}
</style>
