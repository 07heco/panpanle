export type DailyStat = [
  date: string, count: number, up: number, down: number, flat: number, average: number, volume: number,
];

export interface Summary {
  batchId?: string;
  jobId?: string;
  generated: string;
  job: string;
  engine: string;
  inputRows: number | null;
  days: number;
  range: [] | [string, string];
  top: number;
  dates: DailyStat[];
}

type LegacyRank = [code: string, name: string, close: number, change: number, volume: number];
type FullRank = [
  code: string, name: string, open: number, high: number, low: number,
  close: number, change: number, volume: number,
];

type Rank = LegacyRank | FullRank;

export interface DailyRank {
  top: Rank[];
  bottom: Rank[];
}

export type YearRanks = Record<string, DailyRank>;

async function readJson<T>(filename: string): Promise<T> {
  const response = await fetch('/data/offline/' + filename, { cache: 'no-store' });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json() as Promise<T>;
}

export async function readSummary() {
  const summary = await readJson<Summary>('daily_stats.json');
  if (!Array.isArray(summary.dates)) throw new Error('交易日列表格式无效');
  return summary;
}

export async function readYear(year: string, batchId?: string) {
  const prefix = batchId ? 'batches/' + encodeURIComponent(batchId) + '/' : '';
  const result = await readJson<{ dates: YearRanks }>(prefix + 'topn/' + year + '.json');
  if (!result.dates || typeof result.dates !== 'object') throw new Error('榜单格式无效');
  return result.dates;
}

export function rankFields(rank: Rank) {
  if (rank.length === 8) {
    const [code, name, open, high, low, close, change, volume] = rank;
    return { code, name, open, high, low, close, change, volume };
  }
  const [code, name, close, change, volume] = rank;
  return { code, name, open: null, high: null, low: null, close, change, volume };
}

export function stockLink(code: string, name: string) {
  const market = /^[69]/.test(code) && !code.startsWith('92') ? '1.' : '0.';
  return '/terminal/?' + new URLSearchParams({ secid: market + code, name });
}

export function displayDate(date?: string) {
  if (!date || date.length !== 8) return date || '—';
  return date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6);
}

const integer = new Intl.NumberFormat('zh-CN');

export function displayNumber(value: number | null) {
  return value == null ? '—' : integer.format(value);
}

export function displayVolume(value: number) {
  if (value >= 1e8) return (value / 1e8).toFixed(2) + '亿手';
  if (value >= 1e4) return (value / 1e4).toFixed(1) + '万手';
  return Math.round(value) + '手';
}

export function displayChange(value: number, fixed = false) {
  return (value > 0 ? '+' : '') + (fixed ? value.toFixed(2) : value) + '%';
}

export function changeTone(value: number) {
  return value > 0 ? 'gain' : value < 0 ? 'loss' : '';
}
