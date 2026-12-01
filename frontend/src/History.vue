<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { ElButton } from 'element-plus';
import 'element-plus/es/components/button/style/css';
import WorkspaceHeader from './WorkspaceHeader.vue';
import { apiJson, errorMessage } from './api';
import { stockLink } from './offline-data';

type Meta = { dates: string[]; first: string; last: string; n_stocks?: number; source?: 'mysql'; error?: string };
const fields = { code: '代码', name: '名称', ind: '行业', c: '收盘', chg: '涨跌幅', tr: '换手率', amt: '成交额', mv: '市值', qc: '前复权' };
type Field = keyof typeof fields;
type DayRow = Record<Field, string | number | null> & { code: string; name: string };
type Day = { date: string; total: number; rows: DayRow[]; error?: string };
type Bar = { d: string; c: number; qc?: number | null; v?: number };
const meta = ref<Meta>();
const date = ref('');
const industries = ref<string[]>([]);
const industry = ref('');
const limit = ref('50');
const minChange = ref<number | ''>('');
const minAmount = ref<number | ''>('');
const sort = ref<Field>('amt');
const direction = ref<'asc' | 'desc'>('desc');
const status = ref('');
const error = ref('');
const day = ref<Day>();
const from = ref('');
const to = ref('');
const stock = ref('');
const stockStatus = ref('');
const canvas = ref<HTMLCanvasElement>();
let dayRequest = 0;
let stockRequest = 0;
const dateIndex = computed(() => meta.value?.dates.indexOf(date.value) ?? -1);

async function load() {
  error.value = '';
  status.value = '正在连接历史行情服务…';
  try {
    const result = await apiJson<Meta>('/api/hist/meta');
    if (result.error || !result.dates?.length) throw new Error(result.error || '历史服务没有返回交易日');
    meta.value = result;
    const preferred = new URLSearchParams(location.search).get('date') || '';
    date.value = result.dates.includes(preferred) ? preferred : result.last;
    to.value = result.last;
    from.value = result.dates[Math.max(0, result.dates.length - 250)];
    status.value = result.dates.length + ' 个交易日 · ' + result.first + ' 至 ' + result.last + (result.source === 'mysql' ? ' · MySQL 日线' : '');
    void apiJson<{ inds?: string[] }>('/api/hist/inds')
      .then(value => { industries.value = value.inds ?? []; }, () => {});
    await queryDay();
  } catch (cause) {
    meta.value = undefined;
    status.value = '';
    error.value = errorMessage(cause);
  }
}

async function queryDay() {
  const request = ++dayRequest;
  error.value = '';
  const params = new URLSearchParams({ date: date.value, top: limit.value, sort: sort.value, dir: direction.value });
  if (industry.value) params.set('ind', industry.value);
  if (minChange.value !== '') params.set('min_chg', String(minChange.value));
  if (minAmount.value !== '') params.set('min_amt', String(minAmount.value));
  try {
    const result = await apiJson<Day>('/api/hist/day?' + params);
    if (request !== dayRequest) return;
    if (result.error) throw new Error(result.error);
    day.value = result;
  } catch (cause) {
    if (request === dayRequest) error.value = errorMessage(cause);
  }
}

function step(amount: number) {
  const target = meta.value?.dates[dateIndex.value + amount];
  if (target) { date.value = target; void queryDay(); }
}

function changeSort(field: Field) {
  direction.value = field === sort.value ? (direction.value === 'asc' ? 'desc' : 'asc')
    : ['code', 'name', 'ind'].includes(field) ? 'asc' : 'desc';
  sort.value = field;
  void queryDay();
}

function value(row: DayRow, field: Field) {
  const raw = row[field];
  if (typeof raw !== 'number') return raw ?? '—';
  return raw.toFixed(field === 'mv' ? 0 : field === 'amt' ? 1 : field === 'qc' ? 3 : 2)
    + (field === 'chg' || field === 'tr' ? '%' : '');
}

function draw(rows: Bar[]) {
  const element = canvas.value;
  if (!element) return;
  const context = element.getContext('2d');
  if (!context) return;
  const { width, height } = element;
  context.clearRect(0, 0, width, height);
  if (!rows.length) return;
  const prices = rows.map(row => row.qc || row.c);
  const minimum = Math.min(...prices);
  const range = Math.max(...prices) - minimum || 1;
  const volume = Math.max(...rows.map(row => row.v ?? 0)) || 1;
  const x = (index: number) => 12 + (width - 24) * index / Math.max(1, rows.length - 1);
  context.fillStyle = '#4874ae';
  rows.forEach((row, index) => {
    const bar = 28 * (row.v ?? 0) / volume;
    context.fillRect(x(index), height - 16 - bar, Math.max(1, width / rows.length / 2), bar);
  });
  context.strokeStyle = '#f0b90b';
  context.lineWidth = 2;
  context.beginPath();
  prices.forEach((price, index) => {
    const y = 10 + (height - 62) * (1 - (price - minimum) / range);
    if (index) context.lineTo(x(index), y);
    else context.moveTo(x(index), y);
  });
  context.stroke();
}

async function queryStock() {
  const query = stock.value.trim();
  if (!query) return;
  const request = ++stockRequest;
  stockStatus.value = '正在查询…';
  try {
    let code = query;
    if (!/^\d{6}$/.test(query)) {
      const search = await apiJson<{ hits?: { code: string }[] }>('/api/hist/search?' + new URLSearchParams({ q: query }));
      code = search.hits?.[0]?.code ?? '';
      if (!code) throw new Error('未找到该股票');
    }
    const params = new URLSearchParams({ code, from: from.value, to: to.value });
    const result = await apiJson<{ name: string; rows?: Bar[]; adjustment?: 'qfq' | 'raw' | 'unknown'; error?: string }>('/api/hist/stock?' + params);
    if (request !== stockRequest) return;
    if (result.error || !result.rows?.length) throw new Error(result.error || '该区间暂无数据');
    const adjusted = result.rows.map(row => row.qc ?? 0).filter(value => value > 0);
    const first = adjusted[0] ?? result.rows[0].c;
    const last = adjusted.at(-1) ?? result.rows.at(-1)!.c;
    const basis = result.adjustment === 'raw' ? '（不复权）' :
      result.adjustment === 'unknown' ? '（复权口径未知）' : '';
    stockStatus.value = result.name + ' · ' + result.rows.length + ' 个交易日 · 区间收益 '
      + (first > 0 ? ((last / first - 1) * 100).toFixed(1) + '%' : '—') + basis;
    await nextTick();
    if (request === stockRequest) draw(result.rows);
  } catch (cause) {
    if (request !== stockRequest) return;
    stockStatus.value = errorMessage(cause);
    draw([]);
  }
}

onMounted(load);
</script>

<template>
  <WorkspaceHeader />
  <main>
    <header class="page-header">
      <h1>历史查询</h1>
      <a :href="'/?view=hist' + (date ? '&date=' + encodeURIComponent(date) : '')">经典查询与涨停天数统计</a>
    </header>
    <p v-if="status" class="metadata" role="status">{{ status }}</p>
    <p v-if="meta?.source === 'mysql'" class="metadata">成交额和市值以亿元显示，缺少的字段显示为“—”。</p>
    <p v-if="error" class="notice" role="alert">{{ error }}</p>
    <div v-if="error && !meta" class="section-actions"><ElButton @click="load">重试连接</ElButton></div>
    <template v-if="meta">
      <form class="history-controls" @submit.prevent="queryDay">
        <label>交易日 <input v-model="date" type="date" :min="meta.first" :max="meta.last" required /></label>
        <label>行业 <select v-model="industry"><option value="">全部</option><option v-for="item in industries" :key="item">{{ item }}</option></select></label>
        <label>显示 <select v-model="limit"><option>30</option><option>50</option><option>100</option><option>200</option></select></label>
        <label>最低涨跌幅 <input v-model="minChange" type="number" step="any" /></label>
        <label>最低成交额 <input v-model="minAmount" type="number" min="0" step="any" /></label>
        <ElButton native-type="submit" type="primary">查询</ElButton>
        <ElButton :disabled="dateIndex <= 0" @click="step(-1)">上一日</ElButton>
        <ElButton :disabled="dateIndex >= meta.dates.length - 1" @click="step(1)">下一日</ElButton>
      </form>
      <section v-if="day" class="workspace-table">
        <h2>{{ day.date }} · 命中 {{ day.total }} 只</h2>
        <div class="rank-scroll" tabindex="0">
          <table>
            <thead><tr><th v-for="(label, field) in fields" :key="field" scope="col">
              <button type="button" class="history-sort" @click="changeSort(field)">{{ label }}{{ sort === field ? (direction === 'asc' ? ' ▲' : ' ▼') : '' }}</button>
            </th></tr></thead>
            <tbody>
              <tr v-for="row in day.rows" :key="row.code">
                <td>{{ row.code }}</td><td><a :href="stockLink(row.code, row.name)">{{ row.name }}</a></td>
                <td v-for="field in (['ind', 'c', 'chg', 'tr', 'amt', 'mv', 'qc'] as const)" :key="field">{{ value(row, field) }}</td>
              </tr>
              <tr v-if="!day.rows.length"><td colspan="9">暂无匹配记录</td></tr>
            </tbody>
          </table>
        </div>
      </section>
      <form class="history-controls" @submit.prevent="queryStock">
        <label>个股代码或名称 <input v-model="stock" required /></label>
        <label>起始日 <input v-model="from" type="date" :min="meta.first" :max="to" required /></label>
        <label>结束日 <input v-model="to" type="date" :min="from" :max="meta.last" required /></label>
        <ElButton native-type="submit">查看区间走势</ElButton>
      </form>
      <p class="metadata" role="status">{{ stockStatus }}</p>
      <canvas ref="canvas" v-show="stockStatus" class="history-chart" width="720" height="190" aria-label="区间价格和成交量" />
    </template>
  </main>
</template>
