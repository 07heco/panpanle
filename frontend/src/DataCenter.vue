<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { ElButton, ElConfigProvider, ElDatePicker } from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import 'element-plus/es/components/button/style/css';
import 'element-plus/es/components/date-picker/style/css';
import RankTable from './RankTable.vue';
import { changeTone, displayChange, displayDate, displayNumber, displayVolume, readSummary, readYear } from './offline-data';
import type { DailyRank, Summary, YearRanks } from './offline-data';

const summary = shallowRef<Summary>();
const date = ref('');
const summaryLoading = ref(true);
const summaryError = ref('');
const loadingYear = ref(false);
const yearError = ref('');
const rank = shallowRef<DailyRank>();
const years = new Map<string, Promise<YearRanks>>();

const datePositions = computed(() => new Map(summary.value?.dates.map((day, index) => [day[0], index])));
const position = computed(() => datePositions.value.get(date.value) ?? -1);
const day = computed(() => summary.value?.dates[position.value]);
const classicLink = computed(() => '/?view=offline' + (date.value ? '&date=' + encodeURIComponent(date.value) : ''));
const limit = computed(() => summary.value?.top ?? 10);
const stats = computed(() => {
  if (!day.value) return [];
  const [selected, , up, down, flat, average, volume] = day.value;
  return [
    { label: '交易日', value: displayDate(selected) },
    { label: '上涨家数', value: displayNumber(up), tone: 'gain' },
    { label: '下跌家数', value: displayNumber(down), tone: 'loss' },
    { label: '平盘家数', value: displayNumber(flat) },
    { label: '平均涨跌幅', value: displayChange(average), tone: changeTone(average) },
    { label: '成交量合计', value: displayVolume(volume) },
  ];
});

function disabledDate(value: Date) {
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const dayOfMonth = String(value.getDate()).padStart(2, '0');
  return !datePositions.value.has(String(value.getFullYear()) + month + dayOfMonth);
}

function selectDate(value: string | null) {
  if (value && datePositions.value.has(value)) date.value = value;
}

function shiftDate(offset: number) {
  date.value = summary.value?.dates[position.value + offset]?.[0] ?? date.value;
}

async function refresh() {
  summaryLoading.value = true;
  summaryError.value = '';
  try {
    const result = await readSummary();
    const preferred = date.value || new URLSearchParams(location.search).get('date')?.replace(/-/g, '');
    years.clear();
    summary.value = result;
    date.value = result.dates.find(row => row[0] === preferred)?.[0] ?? result.dates[0]?.[0] ?? '';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    summaryError.value = '交易日统计加载失败（' + message + '）。';
  } finally {
    summaryLoading.value = false;
  }
}

watch([date, summary], async ([selected], _, onCleanup) => {
  let active = true;
  onCleanup(() => { active = false; });
  rank.value = undefined;
  yearError.value = '';
  loadingYear.value = Boolean(selected);
  if (!selected) return;

  const url = new URL(location.href);
  url.searchParams.set('date', selected);
  history.replaceState(history.state, '', url);
  const year = selected.slice(0, 4);
  let pending = years.get(year);
  if (!pending) {
    pending = readYear(year, summary.value?.batchId).catch(error => {
      if (years.get(year) === pending) years.delete(year);
      throw error;
    });
    years.set(year, pending);
  }

  try {
    const details = await pending;
    if (active) rank.value = details[selected];
  } catch (error) {
    if (active) {
      const message = error instanceof Error ? error.message : String(error);
      yearError.value = year + ' 年榜单加载失败（' + message + '），可刷新重试。';
    }
  } finally {
    if (active) loadingYear.value = false;
  }
});

onMounted(refresh);
</script>

<template>
  <ElConfigProvider :locale="zhCn">
    <header class="topbar">
      <div class="topbar-inner">
        <a class="brand" href="/terminal/">盘盘乐</a>
        <nav aria-label="页面导航">
          <a href="/terminal/">行情报价</a>
          <a :href="classicLink">旧版数据中心</a>
        </nav>
      </div>
    </header>
    <main>
      <header class="page-header">
        <div>
          <h1>数据中心</h1>
          <p v-if="summary" class="metadata">
            {{ summary.job }} · {{ summary.engine }}
            <template v-if="summary.batchId"> · 批次 {{ summary.batchId }}</template>
            · {{ displayNumber(summary.inputRows) }} 行 · {{ displayNumber(summary.days) }} 个交易日
          </p>
        </div>
        <ElButton :loading="summaryLoading" @click="refresh">刷新</ElButton>
      </header>

      <p v-if="summaryError" class="notice" role="alert">{{ summaryError }}</p>
      <p v-if="summaryLoading && !summary" class="notice" role="status">正在加载交易日统计…</p>
      <p v-else-if="summary && !summary.dates.length" class="notice">暂无交易日统计。</p>

      <template v-if="summary && day">
        <section class="date-bar" aria-label="交易日选择">
          <div class="date-controls">
            <ElButton :disabled="position >= summary.dates.length - 1" @click="shiftDate(1)">‹ 更早</ElButton>
            <ElDatePicker
              :model-value="date"
              type="date"
              format="YYYY-MM-DD"
              value-format="YYYYMMDD"
              aria-label="选择交易日"
              :clearable="false"
              :editable="false"
              :disabled-date="disabledDate"
              @update:model-value="selectDate"
            />
            <ElButton :disabled="position <= 0" @click="shiftDate(-1)">更晚 ›</ElButton>
          </div>
          <div class="date-range">
            {{ displayDate(summary.range[0]) }} 至 {{ displayDate(summary.range[1]) }}
            · 第 {{ displayNumber(position + 1) }} / {{ displayNumber(summary.dates.length) }} 个交易日
          </div>
        </section>

        <dl class="stats" aria-label="每日市场统计">
          <div v-for="stat in stats" :key="stat.label" :data-stat="stat.label">
            <dt>{{ stat.label }}</dt>
            <dd :class="stat.tone">{{ stat.value }}</dd>
          </div>
        </dl>

        <div class="ranks">
          <RankTable title="涨幅榜" direction="gain" :limit="limit" :rows="rank?.top ?? []" :pending="loadingYear" :error="yearError" />
          <RankTable title="跌幅榜" direction="loss" :limit="limit" :rows="rank?.bottom ?? []" :pending="loadingYear" :error="yearError" />
        </div>
        <p v-if="summary.generated" class="generated">
          结果生成于 {{ summary.generated.replace('T', ' ').slice(0, 16) }}
          <span v-if="summary.jobId"> · {{ summary.jobId }}</span>
        </p>
      </template>
    </main>
  </ElConfigProvider>
</template>
