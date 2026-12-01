<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import map from './china-map.json';

type Region = { code: string; name: string; pct: number | null };
const props = defineProps<{ regions: Region[] }>();
const emit = defineEmits<{ open: [region: Region] }>();
const selected = shallowRef<number>();
const names = computed(() => new Map(props.regions.map(region => [region.name, region])));
const codes = computed(() => new Map(props.regions.map(region => [region.code, region])));
const provinces = computed(() => map.provinces.map(shape => ({
  ...shape,
  region: codes.value.get('diyu_' + shape.a) ?? names.value.get(shape.n) ?? names.value.get(shape.full),
})));
const province = computed(() => provinces.value.find(shape => shape.a === selected.value));

function shade(value?: number | null) {
  if (!value) return '#293546';
  const intensity = 26 + Math.min(9, Math.abs(value)) * 3.5;
  return value > 0 ? `hsl(0 65% ${intensity}%)` : `hsl(146 55% ${intensity}%)`;
}
</script>

<template>
  <figure class="map">
    <svg :viewBox="`0 0 ${map.w} ${map.h}`" role="group" aria-label="省级地区涨跌图">
      <path v-for="shape in provinces" :key="shape.a" :d="shape.d" :fill="shade(shape.region?.pct)"
        :role="shape.region ? 'button' : 'img'" :tabindex="shape.region ? 0 : undefined"
        :aria-label="shape.full" :aria-pressed="shape.region ? selected === shape.a : undefined"
        @click="selected = shape.a" @keydown.enter.prevent="selected = shape.a"
        @dblclick="shape.region && emit('open', shape.region)">
        <title>{{ shape.full }} {{ shape.region?.pct == null ? '暂无行情' : shape.region.pct.toFixed(2) + '%' }}</title>
      </path>
      <svg :x="map.w - 110" :y="map.h - 165" width="100" height="155" :viewBox="`0 0 ${map.jd.w} ${map.jd.h}`" aria-hidden="true">
        <path v-for="line in map.jd.d" :key="line" :d="line" fill="none" stroke="#8c9ab0" stroke-width="1.5" />
      </svg>
    </svg>
    <figcaption>
      <span v-if="province">{{ province.full }} {{ province.region?.pct == null ? '暂无行情' : province.region.pct.toFixed(2) + '%' }}</span>
      <span v-else>红色上涨 · 绿色下跌 · 灰色平盘或暂无行情</span>
      <button v-if="province?.region" type="button" @click="emit('open', province.region)">查看成分股</button>
    </figcaption>
    <a href="https://datav.aliyun.com/portal/school/atlas/area_selector" target="_blank" rel="noopener noreferrer">地图边界来源：阿里云 DataV</a>
  </figure>
</template>

<style scoped>
.map { margin: 0; min-width: 0; }
.map > svg { display: block; width: 100%; height: auto; max-height: 440px; }
.map > svg > path { stroke: #0d1117; stroke-width: 1.25px; fill-rule: evenodd; }
.map path[role="button"] { cursor: pointer; }
.map path:is(:focus, :hover, [aria-pressed="true"]) { stroke: #d4e3ff; stroke-width: 3px; outline: none; }
.map figcaption { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 6px 0; color: var(--muted); }
.map button { min-height: 36px; color: var(--accent); border: 1px solid var(--border); background: var(--surface); border-radius: 4px; cursor: pointer; }
.map a { font-size: 12px; }
</style>
