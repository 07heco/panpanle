<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import map from './china-map.json';

type Region = { code: string; name: string; pct: number | null };
const props = defineProps<{ regions: Region[] }>();
const emit = defineEmits<{ open: [region: Region] }>();
const selected = shallowRef<number>();
const names = computed(() => new Map(props.regions.map(region => [region.name.trim().replace(/板块$/, '').trim(), region])));
const codes = computed(() => new Map(props.regions.map(region => [region.code, region])));
const provinces = computed(() => map.provinces.map(shape => ({
  ...shape,
  region: codes.value.get('diyu_' + shape.a) ?? names.value.get(shape.n) ?? names.value.get(shape.full),
})));
const province = computed(() => provinces.value.find(shape => shape.a === selected.value));

function shade(value?: number | null) {
  if (value == null) return '#293546';
  if (value === 0) return '#444c59';
  const intensity = 26 + Math.min(9, Math.abs(value)) * 3.5;
  return value > 0 ? `hsl(0 65% ${intensity}%)` : `hsl(146 55% ${intensity}%)`;
}

function openFromKeyboard(shape: (typeof provinces.value)[number]) {
  if (shape.region) emit('open', shape.region);
}
</script>

<template>
  <figure class="map">
    <svg :viewBox="`0 0 ${map.w} ${map.h}`" role="group" aria-label="省级地区涨跌图">
      <path v-for="shape in provinces" :key="shape.a" :d="shape.d" :fill="shade(shape.region?.pct)"
        :role="shape.region ? 'button' : 'img'" :tabindex="shape.region ? 0 : undefined"
        :aria-label="shape.full" :aria-keyshortcuts="shape.region ? 'Enter Space' : undefined"
        :aria-pressed="shape.region ? selected === shape.a : undefined"
        @click="selected = shape.a"
        @keydown.enter.prevent="openFromKeyboard(shape)"
        @keydown.space.prevent="openFromKeyboard(shape)"
        @dblclick="shape.region && emit('open', shape.region)">
        <title>{{ shape.full }} {{ shape.region?.pct == null ? '暂无行情' : shape.region.pct.toFixed(2) + '%' }}</title>
      </path>
      <g v-for="shape in provinces" :key="'label-' + shape.a" class="province-label" aria-hidden="true">
        <text :x="shape.x" :y="shape.y">{{ shape.n }}</text>
        <text v-if="shape.region?.pct != null" :x="shape.x" :y="shape.y + 12" class="province-percent">
          {{ shape.region.pct > 0 ? '+' : '' }}{{ shape.region.pct.toFixed(2) }}%
        </text>
      </g>
      <rect :x="map.w - 110" :y="map.h - 165" width="100" height="155" fill="#111720" stroke="#293546" aria-hidden="true" />
      <svg :x="map.w - 110" :y="map.h - 165" width="100" height="155" :viewBox="`0 0 ${map.jd.w} ${map.jd.h}`" aria-hidden="true">
        <path v-for="line in map.jd.d" :key="line" :d="line" fill="none" stroke="#8c9ab0" stroke-width="1.5" />
      </svg>
    </svg>
    <figcaption>
      <span v-if="province">{{ province.full }} {{ province.region?.pct == null ? '暂无行情' : province.region.pct.toFixed(2) + '%' }}</span>
      <template v-else>
        <strong>涨跌幅</strong>
        <span class="map-scale" aria-hidden="true"></span>
        <span class="map-scale-labels"><span>&lt;-9%</span><span>0</span><span>&gt;9%</span></span>
        <span><span class="no-quote-swatch" aria-hidden="true"></span> 暂无行情</span>
      </template>
      <button v-if="province?.region" type="button" @click="emit('open', province.region)">查看成分股</button>
      <a href="https://datav.aliyun.com/portal/school/atlas/area_selector" target="_blank" rel="noopener noreferrer">地图边界来源：阿里云 DataV</a>
    </figcaption>
  </figure>
</template>

<style scoped>
.map { display: grid; gap: 8px; margin: 0; min-width: 0; }
.map > svg { display: block; width: 100%; min-width: 0; height: auto; max-height: 62vh; }
.province-label { pointer-events: none; font-size: 10px; font-weight: bold; fill: #fff; text-anchor: middle; }
.province-percent { font: bold 9px Consolas, monospace; }
.map-scale { height: 9px; border-radius: 2px; background: linear-gradient(to right, #22c55e, #444c59, #ef4444); }
.map-scale-labels { display: flex; justify-content: space-between; }
.map > svg > path { stroke: #0d1117; stroke-width: 1.25px; fill-rule: evenodd; }
.map path[role="button"] { cursor: pointer; }
.map path:is(:focus, :hover, [aria-pressed="true"]) { stroke: #d4e3ff; stroke-width: 3px; outline: none; }
.map figcaption { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; min-width: 0; padding-block: 7px; color: var(--muted); }
.map-scale { width: 80px; }
.map-scale-labels { gap: 6px; }
.no-quote-swatch { display: inline-block; width: 10px; height: 10px; background: #293546; border: 1px solid var(--border); vertical-align: -1px; }
.map button { min-height: 36px; color: var(--accent); border: 1px solid var(--border); background: var(--surface); border-radius: 4px; cursor: pointer; }
.map a { color: #93c5fd; font-size: 11px; }
@media (max-width: 1180px) {
  .map > svg { max-height: min(64.6vh, calc((100vw - 224px) * .8)); }
}
</style>
