<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import WorkspaceHeader from './WorkspaceHeader.vue';
import MarketRegionMap from './MarketRegionMap.vue';
import { apiJson } from './api';

type Overview = { total: number; listed?: number; up: number; flat: number; down: number; avg: number;
  buckets: { label: string; count: number; direction: number }[]; source: string; ts: number; dataTs?: number; stale: boolean; complete?: boolean };
type Region = { code: string; name: string; pct: number | null; count?: number };
type Stock = { code: string; symbol?: string; name: string; price?: number | null; pct?: number | null };
type Quote = { f12: string; f2?: number | null; f3?: number | null };
type Response = { code: number; msg?: string; source?: string; cachedAge?: number };
const overview = shallowRef<Overview>();
const regions = shallowRef<Region[]>([]);
const regionSource = shallowRef('');
const overviewError = shallowRef('');
const regionError = shallowRef('');
const current = shallowRef<Region>();
const tabs = shallowRef<Region[]>([]);
const stockRows = shallowRef<Stock[]>([]);
const stockStatus = shallowRef('');
const missingStockQuotes = computed(() => stockRows.value.some(stock => stock.price == null || stock.price <= 0));
const refreshing = shallowRef(false);
const largest = computed(() => Math.max(1, ...(overview.value?.buckets.map(bucket => bucket.count) ?? [])));
const dateTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
const shanghaiClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', weekday: 'short', hour: '2-digit', minute: '2-digit' });
const formatPercent = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) + '%' : '—';
const tone = (value: number | null | undefined) => !value ? '' : value > 0 ? 'gain' : 'loss';
const secid = (stock: Stock) => (stock.symbol?.startsWith('sh') || /^6/.test(stock.code) ? '1.' : '0.') + stock.code;
let timer: ReturnType<typeof setTimeout>;
let refreshRequest: AbortController | undefined;
let stockRequest: AbortController | undefined;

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
    apiJson<Response & { list: Region[] }>('/api/sectors?type=region', options),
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
    regionSource.value = ({ eastmoney: '东方财富', sina: '新浪', 'em-cache': '东方财富缓存', 'local-calc': '本地行情计算' } as Record<string, string>)[boards.value.source ?? ''] ?? '';
    if (boards.value.cachedAge != null) regionSource.value += ` · 缓存 ${boards.value.cachedAge} 分钟`;
    regionError.value = '';
  } else {
    regionError.value = '地区行情暂不可用。';
  }
  refreshing.value = false;
  if (!document.hidden) timer = setTimeout(refresh, refreshDelay());
}

async function openRegion(region: Region) {
  if (!tabs.value.some(tab => tab.code === region.code)) tabs.value = [...tabs.value, region];
  current.value = region;
  stockRows.value = [];
  stockStatus.value = '正在读取成分股…';
  stockRequest?.abort();
  const controller = stockRequest = new AbortController();
  try {
    const data = await apiJson<Response & { list: Stock[]; total: number; partial?: boolean }>(
      '/api/sector-stocks?node=' + encodeURIComponent(region.code), { signal: controller.signal }
    );
    if (controller.signal.aborted) return;
    if (data.code !== 0) throw new Error(data.msg || '成分股加载失败。');
    stockRows.value = data.list;
    stockStatus.value = data.list.length ? `已显示 ${data.list.length} 只${data.total > data.list.length ? '，板块共 ' + data.total + ' 只' : ''}` : '暂无成分股。';
    if (data.partial) stockStatus.value += ' · 名单部分加载';
    if (data.cachedAge != null && data.list.length) stockStatus.value += ` · 名单缓存 ${data.cachedAge} 分钟`;
    const ids = data.list.map(secid);
    for (let offset = 0; offset < ids.length && !controller.signal.aborted; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      try {
        const quotes = await apiJson<Response & { list: Quote[] }>(
          '/api/ulist?secids=' + encodeURIComponent(batch.join(',')) + '&fields=f2,f3,f12,f13,f14', { signal: controller.signal }
        );
        if (controller.signal.aborted || quotes.code !== 0) continue;
        const byCode = new Map(quotes.list.map(quote => [quote.f12, quote]));
        stockRows.value = stockRows.value.map(stock => {
          const quote = byCode.get(stock.code);
          return quote && typeof quote.f2 === 'number' && quote.f2 > 0
            ? { ...stock, price: quote.f2, pct: quote.f3 ?? stock.pct }
            : stock;
        });
      } catch {
        if (!controller.signal.aborted) stockStatus.value += ' · 部分交易报价未刷新';
        break;
      }
    }
  } catch {
    if (!controller.signal.aborted) stockStatus.value = '成分股加载失败，请重新选择该地区。';
  }
}

function showOverview() {
  stockRequest?.abort();
  current.value = undefined;
}

function closeRegion(region: Region) {
  tabs.value = tabs.value.filter(tab => tab.code !== region.code);
  if (current.value?.code === region.code) showOverview();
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
  stockRequest?.abort();
  document.removeEventListener('visibilitychange', visibilityChanged);
});
</script>

<template>
  <WorkspaceHeader />
  <main>
    <header class="page-header">
      <h1>市场概览</h1>
      <button class="market-button" type="button" :disabled="refreshing" @click="refresh">刷新行情</button>
    </header>
    <div v-if="tabs.length" class="market-tabs" aria-label="地区标签">
      <button class="market-button" type="button" :aria-pressed="!current" @click="showOverview">市场概览</button>
      <span v-for="tab in tabs" :key="tab.code" class="region-tab">
        <button class="market-button" type="button" :aria-pressed="current?.code === tab.code" @click="openRegion(tab)">{{ tab.name }}</button>
        <button class="market-button" type="button" :aria-label="'关闭' + tab.name" @click="closeRegion(tab)">×</button>
      </span>
    </div>
    <template v-if="!current">
      <section class="workspace-table">
        <h2>个股涨跌分布</h2>
        <p v-if="overviewError" class="market-message" role="status">{{ overviewError }}{{ overview ? ' 下方保留上次结果。' : '' }}</p>
        <p v-else-if="!overview && refreshing" class="market-message" role="status">正在读取行情样本…</p>
        <template v-if="overview">
          <p class="market-message">
            有效样本 {{ overview.total }}<template v-if="overview.listed && overview.listed >= overview.total"> / {{ overview.listed }}</template> 只
            · {{ overview.source === 'sample' ? '首批样本' : overview.source === 'skeleton' ? '基础行情' : '整表快照' }}
            {{ overview.complete ? '' : ' · 部分覆盖' }}{{ overview.stale && overview.dataTs ? ' · 报价较早' : '' }}
            {{ overview.stale && !overview.dataTs && overview.source !== 'sample' ? '（较早缓存）' : '' }}
            · {{ overview.dataTs ? '最新报价 ' + dateTime.format(overview.dataTs) : '缓存记录 ' + dateTime.format(overview.ts) }}
          </p>
          <dl class="stats breadth-stats">
            <div><dt>上涨</dt><dd class="gain">{{ overview.up }}</dd></div>
            <div><dt>平盘</dt><dd>{{ overview.flat }}</dd></div>
            <div><dt>下跌</dt><dd class="loss">{{ overview.down }}</dd></div>
            <div><dt>平均涨跌幅</dt><dd :class="tone(overview.avg)">{{ formatPercent(overview.avg) }}</dd></div>
          </dl>
          <ol class="breadth" aria-label="各涨跌幅区间股票数">
            <li v-for="bucket in overview.buckets" :key="bucket.label">
              <span>{{ bucket.label }}</span>
              <span class="bar-track"><span class="bar-value" :class="tone(bucket.direction)" :style="{ width: bucket.count / largest * 100 + '%' }"></span></span>
              <strong>{{ bucket.count }}</strong>
            </li>
          </ol>
        </template>
      </section>
      <section class="workspace-table">
        <h2>地区涨跌</h2>
        <p v-if="regionError" class="market-message" role="status">{{ regionError }}{{ regions.length ? ' 下方保留上次结果。' : '' }}</p>
        <p v-if="regionSource" class="market-message">{{ regionSource }}</p>
        <div class="region-layout">
          <MarketRegionMap :regions="regions" @open="openRegion" />
          <ol v-if="regions.length" class="region-ranking" aria-label="地区涨跌榜">
            <li v-for="region in regions" :key="region.code">
              <button class="market-button rank-button" type="button" @click="openRegion(region)">
                <span>{{ region.name }}</span><span :class="tone(region.pct)">{{ formatPercent(region.pct) }}</span>
              </button>
            </li>
          </ol>
        </div>
      </section>
    </template>
    <section v-else class="workspace-table">
      <h2>{{ current.name }}成分股</h2>
      <p class="market-message"><a :href="'/community/?scope=region&key=' + encodeURIComponent(current.code)">地区讨论</a></p>
      <p class="market-message" role="status">{{ stockStatus }}<template v-if="missingStockQuotes"> · 部分报价暂缺</template></p>
      <div v-if="stockRows.length" class="rank-scroll" tabindex="0">
        <table>
          <thead><tr><th scope="col">证券</th><th scope="col">代码</th><th scope="col">现价</th><th scope="col">涨跌幅</th></tr></thead>
          <tbody>
            <tr v-for="stock in stockRows" :key="stock.code">
              <td><a :href="'/terminal/?secid=' + secid(stock)">{{ stock.name }}</a></td>
              <td>{{ stock.code }}</td><td>{{ stock.price ?? '—' }}</td><td :class="tone(stock.pct)">{{ formatPercent(stock.pct) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>
</template>

<style scoped>
.market-button { min-height: 36px; padding-inline: 10px; border: 1px solid var(--border); border-radius: 4px; color: var(--text); background: var(--surface); cursor: pointer; font: inherit; }
.market-button:disabled { opacity: .55; cursor: progress; }
.market-button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
.market-tabs, .region-tab { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.market-message { padding: 8px 12px; color: var(--muted); }
.breadth-stats { grid-template-columns: repeat(auto-fit, minmax(min(110px, 100%), 1fr)); margin: 0 12px 12px; }
.breadth { padding: 0 12px 12px; list-style: none; }
.breadth li { display: grid; grid-template-columns: 90px 1fr 42px; gap: 8px; align-items: center; min-height: 24px; font-variant-numeric: tabular-nums; }
.bar-track { height: 9px; background: var(--surface); }
.bar-value { display: block; height: 100%; background: currentColor; }
.region-layout { display: grid; grid-template-columns: minmax(0, 2fr) minmax(190px, 1fr); padding: 12px; gap: 12px; }
.region-ranking { max-height: 480px; overflow: auto; list-style: none; margin: 0; padding: 0; }
.rank-button { width: 100%; display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
@media (max-width: 660px) {
  .region-layout { grid-template-columns: minmax(0, 1fr); }
  .market-button { min-height: 42px; }
}
</style>
