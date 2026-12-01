<script setup lang="ts">
import { computed } from 'vue';
import { changeTone, displayChange, displayVolume, rankFields, stockLink } from './offline-data';
import type { DailyRank } from './offline-data';

const props = defineProps<{
  title: string;
  direction: 'gain' | 'loss';
  limit: number;
  rows: DailyRank['top'];
  pending: boolean;
  error: string;
}>();

const rows = computed(() => props.rows.map(rankFields));
function price(value: number | null) {
  return value == null ? '—' : value.toFixed(2);
}
</script>

<template>
  <section class="rank-panel" :aria-label="title">
    <header class="rank-header">
      <h2>{{ title }}</h2>
      <span :class="direction">Top {{ limit }}</span>
    </header>
    <p v-if="pending" class="rank-message" role="status">正在加载榜单…</p>
    <p v-else-if="error" class="rank-message" role="alert">{{ error }}</p>
    <p v-else-if="!rows.length" class="rank-message">该交易日暂无明细。</p>
    <div v-else class="rank-scroll" tabindex="0" :aria-label="title + '明细'">
      <table>
        <thead>
          <tr>
            <th scope="col">排名</th>
            <th scope="col">代码</th>
            <th scope="col">名称</th>
            <th scope="col">涨跌幅</th>
            <th scope="col">开盘</th>
            <th scope="col">最高</th>
            <th scope="col">最低</th>
            <th scope="col">收盘</th>
            <th scope="col">成交量</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in rows" :key="row.code + '-' + index" :data-code="row.code">
            <td>{{ index + 1 }}</td>
            <td>{{ row.code }}</td>
            <td><a :href="stockLink(row.code, row.name)" :aria-label="'查看 ' + row.name + ' 个股'">{{ row.name }}</a></td>
            <td :class="changeTone(row.change)">{{ displayChange(row.change, true) }}</td>
            <td>{{ price(row.open) }}</td>
            <td>{{ price(row.high) }}</td>
            <td>{{ price(row.low) }}</td>
            <td>{{ price(row.close) }}</td>
            <td>{{ displayVolume(row.volume) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
