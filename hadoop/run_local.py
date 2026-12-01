# -*- coding: utf-8 -*-
"""
本地 MapReduce 模拟运行器（没有 Hadoop 集群时也能跑通整条离线链路）

做的事与真实 Hadoop 一致：
  1. Map    ：把 input/year=*/part-*.csv（或 date=*）逐行交给 streaming/mapper.py
  2. Shuffle：按 key（交易日）排序分组（Hadoop 由框架完成，这里手工排序）
  3. Reduce ：把每组交给 streaming/reducer.py，得到每日涨跌榜 TopN
  4. 汇总    ：涨跌家数、平均涨跌幅、成交量合计
  5. 输出    ：全量统计 + 按年份切片明细，供前端「数据中心」页分层加载

为了能在全库（约 1766 万行 / 8800+ 交易日）上跑而不吃爆内存，
输入按「文件边界」分块（约 48MB 一块）逐块 Map→Sort→Reduce，语义与一次性全量跑完全等价
（同一天的所有记录一定落在同一个文件里，不会被块边界切开）。

输出：
  ../public/data/offline/daily_stats.json     所有交易日的统计摘要（约 400KB）
  ../public/data/offline/topn/<YYYY>.json     该年每日涨跌榜明细（约 200KB/年，按需加载）

用法：
  python run_local.py                      # 全量：统计 + 按年明细 + 兼容旧单文件
  python run_local.py --top 20             # 每榜 20 只
  python run_local.py --from-hdfs-result output/topn/part-r-00000 --engine "Hadoop MapReduce (YARN)"
"""
import argparse
import json
import os
import subprocess
import sys
import time
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
STREAM = os.path.join(HERE, 'streaming')
MAPPER = os.path.join(STREAM, 'mapper.py')
REDUCER = os.path.join(STREAM, 'reducer.py')
OUT_DIR = os.path.abspath(os.path.join(HERE, '..', 'public', 'data', 'offline'))
CHUNK_BYTES = 48 * 1024 * 1024


def run_py(script, text):
    p = subprocess.run([sys.executable, script], input=text, capture_output=True,
                       text=True, encoding='utf-8')
    if p.returncode != 0:
        sys.exit(f'[错误] {os.path.basename(script)} 执行失败:\n{p.stderr[:2000]}')
    return p.stdout


def find_parts(inp):
    """返回按时间升序排列的分区 CSV 路径（支持 year=YYYY 与 date=YYYYMMDD 两种分区）"""
    items = []
    for name in os.listdir(inp):
        if not (name.startswith('year=') or name.startswith('date=')):
            continue
        pdir = os.path.join(inp, name)
        if not os.path.isdir(pdir):
            continue
        for f in sorted(os.listdir(pdir)):
            if f.endswith('.csv'):
                items.append((name, os.path.join(pdir, f)))
    items.sort(key=lambda x: x[0])
    return [p for _, p in items]


def blank_stat():
    return {'n': 0, 'up': 0, 'down': 0, 'flat': 0, 'sum': 0.0, 'vol': 0.0}


def run_mapreduce(parts, top, stats, per_date):
    """分块执行 Map → Shuffle → Reduce，结果累加到 stats / per_date"""
    buf, buf_bytes, rows_in = [], 0, 0
    chunks = 0

    def flush():
        nonlocal buf, buf_bytes, rows_in, chunks
        if not buf:
            return
        chunks += 1
        out = run_py(MAPPER, ''.join(buf))
        buf, buf_bytes = [], 0
        lines = [ln for ln in out.splitlines() if ln]
        # ---- 统计（顺带在 Shuffle 前完成，省一遍 CSV 解析）----
        # mapper 输出：date \t open|high|low|pct|code|name|close|volume
        for ln in lines:
            try:
                date, payload = ln.split('\t', 1)
                f = payload.split('|', 7)
                pct = float(f[3])
                vol = float(f[7])
            except ValueError:
                continue
            s = stats.get(date)
            if s is None:
                s = stats[date] = blank_stat()
            s['n'] += 1
            s['sum'] += pct
            s['vol'] += vol
            if pct > 0:
                s['up'] += 1
            elif pct < 0:
                s['down'] += 1
            else:
                s['flat'] += 1
        rows_in += len(lines)
        # ---- Shuffle：Hadoop 按 key（date）排序后分组 ----
        lines.sort()
        reduced = run_py(REDUCER, '\n'.join(lines) + '\n')
        for line in reduced.splitlines():
            f = line.split('\t')
            # 新格式 11 字段：date side rank code name open high low close pct volume
            if len(f) >= 11:
                date, side, rank, code, name = f[0], f[1], f[2], f[3], f[4]
                opn, high, low, close, pct, volume = f[5], f[6], f[7], f[8], f[9], f[10]
            elif len(f) >= 8:                              # 旧格式兼容（无 OHLC）
                date, side, rank, code, name, close, pct, volume = f[:8]
                opn = high = low = ''
            else:
                continue
            if int(rank) > top:
                continue
            item = [code, name]
            if opn:
                item += [round(float(opn), 2), round(float(high), 2), round(float(low), 2)]
            item += [round(float(close), 2), round(float(pct), 2), round(float(volume))]
            per_date[date]['top' if side == 'UP' else 'bottom'].append(item)

    for p in parts:
        with open(p, encoding='utf-8') as fh:
            for line in fh:
                if not line.strip() or line.startswith('code,'):
                    continue
                buf.append(line)
                buf_bytes += len(line)
        if buf_bytes >= CHUNK_BYTES:      # 只在文件边界切块，保证同一天数据不被拆开
            flush()
    flush()
    print(f'      分 {chunks} 块完成 Map/Reduce，输入 {rows_in:,} 行')


def collect_stats_from_csv(parts, stats):
    """没有跑 Map 阶段时（直接吃真实 MR 输出）单独统计涨跌家数"""
    for p in parts:
        with open(p, encoding='utf-8') as fh:
            for line in fh:
                if not line.strip() or line.startswith('code,'):
                    continue
                f = line.split(',')
                if len(f) < 9:
                    continue
                try:
                    pct = float(f[8])
                    vol = float(f[7])
                except ValueError:
                    continue
                s = stats.setdefault(f[2], blank_stat())
                s['n'] += 1
                s['sum'] += pct
                s['vol'] += vol
                if pct > 0:
                    s['up'] += 1
                elif pct < 0:
                    s['down'] += 1
                else:
                    s['flat'] += 1


def write_outputs(out_dir, stats, per_date, top, engine, rows_in, src):
    os.makedirs(out_dir, exist_ok=True)
    topn_dir = os.path.join(out_dir, 'topn')
    os.makedirs(topn_dir, exist_ok=True)
    for f in os.listdir(topn_dir):
        if f.endswith('.json'):
            os.remove(os.path.join(topn_dir, f))
    old = os.path.join(out_dir, 'daily_topn.json')
    if os.path.exists(old):
        os.remove(old)

    # 按年份切分明细
    by_year = defaultdict(dict)
    for d, v in per_date.items():
        by_year[d[:4]][d] = {'top': v['top'], 'bottom': v['bottom']}
    for y, obj in by_year.items():
        with open(os.path.join(topn_dir, f'{y}.json'), 'w', encoding='utf-8') as f:
            json.dump({'year': y, 'dates': obj}, f, ensure_ascii=False, separators=(',', ':'))

    # 兼容文件 daily_topn.json（旧版前端/外部工具直接读取）：最近 250 个交易日，旧结构
    ds = sorted(stats)
    recent = ds[-250:]
    compat = []
    for d in reversed(recent):
        s = stats.get(d)
        cnt = (s['n'] if s else 0) or 1
        mk = lambda it: ({'code': it[0], 'name': it[1],
                          'open': it[2], 'high': it[3], 'low': it[4],
                          'close': it[5], 'pct': it[6], 'volume': it[7]}
                         if len(it) >= 8 else
                         {'code': it[0], 'name': it[1], 'close': it[2], 'pct': it[3], 'volume': it[4]})
        v = per_date.get(d, {'top': [], 'bottom': []})
        compat.append({
            'date': d,
            'count': s['n'] if s else None,
            'up': s['up'] if s else None, 'down': s['down'] if s else None,
            'flat': s['flat'] if s else None,
            'avgPct': round(s['sum'] / cnt, 2) if s else None,
            'totalVolume': round(s['vol']) if s else None,
            'top': [mk(it) for it in v['top']],
            'bottom': [mk(it) for it in v['bottom']],
        })
    with open(os.path.join(out_dir, 'daily_topn.json'), 'w', encoding='utf-8') as f:
        json.dump({'generated': time.strftime('%Y-%m-%dT%H:%M:%S'), 'job': 'DailyTopN', 'engine': engine,
                   'inputRows': rows_in, 'note': 'compat file, latest 250 trading days',
                   'dates': compat}, f, ensure_ascii=False, separators=(',', ':'))

    # 全量统计摘要（日期降序，最新在前）
    items = []
    for d in reversed(ds):
        s = stats[d]
        cnt = s['n'] or 1
        items.append([d, s['n'], s['up'], s['down'], s['flat'],
                      round(s['sum'] / cnt, 2), round(s['vol'])])
    payload = {
        'generated': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'job': 'DailyTopN',
        'engine': engine,
        'inputRows': rows_in,
        'top': top,
        'days': len(items),
        'range': [ds[0], ds[-1]] if ds else [],
        'years': sorted(by_year, reverse=True),
        'source': src,
        'dates': items,
    }
    with open(os.path.join(out_dir, 'daily_stats.json'), 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, separators=(',', ':'))
    return payload, by_year


def main():
    ap = argparse.ArgumentParser(description='本地模拟 MapReduce 并生成前端结果 JSON')
    ap.add_argument('--input', default=os.path.join(HERE, 'input'), help='导出脚本生成的 input 目录')
    ap.add_argument('--out', default=OUT_DIR, help='结果输出目录（public/data/offline）')
    ap.add_argument('--top', type=int, default=10, help='每榜条数（默认 10）')
    ap.add_argument('--engine', default='local-streaming-sim', help='页面展示的计算引擎说明')
    ap.add_argument('--from-hdfs-result', default=None, help='直接使用真实 MapReduce 输出（part-r-00000）')
    args = ap.parse_args()

    t0 = time.time()
    parts = find_parts(args.input) if os.path.isdir(args.input) else []
    stats = {}
    per_date = defaultdict(lambda: {'top': [], 'bottom': []})
    rows_in = None

    if args.from_hdfs_result:
        path = args.from_hdfs_result
        if not os.path.exists(path):
            sys.exit(f'[错误] 找不到 {path}')
        with open(path, encoding='utf-8') as fh:
            for line in fh:
                f = line.rstrip('\n').split('\t')
                if len(f) >= 11:                       # 新格式：date side rank code name open high low close pct volume
                    date, side, rank, code, name = f[0], f[1], f[2], f[3], f[4]
                    opn, high, low, close, pct, volume = f[5], f[6], f[7], f[8], f[9], f[10]
                    item = [code, name, round(float(opn), 2), round(float(high), 2), round(float(low), 2),
                            round(float(close), 2), round(float(pct), 2), round(float(volume))]
                elif len(f) >= 8:                      # 旧格式兼容
                    date, side, rank, code, name, close, pct, volume = f[:8]
                    item = [code, name, round(float(close), 2), round(float(pct), 2), round(float(volume))]
                else:
                    continue
                if int(rank) > args.top:
                    continue
                per_date[date]['top' if side == 'UP' else 'bottom'].append(item)
        if parts:
            print(f'[1/2] 由 MR 结果解析 {len(per_date)} 个交易日；同时统计 input 涨跌家数…')
            collect_stats_from_csv(parts, stats)
            rows_in = sum(v['n'] for v in stats.values())
        else:
            print(f'[1/2] 由 MR 结果解析 {len(per_date)} 个交易日（未找到 input，统计字段留空）')
    else:
        if not parts:
            sys.exit(f'[错误] {args.input} 下没有 year=*/ 或 date=*/part-*.csv，请先运行 export_hdfs.py')
        total = 0
        for p in parts:
            total += os.path.getsize(p)
        print(f'[1/2] 输入 {len(parts)} 个分区文件、{total / 1048576:.1f}MB，开始 Map→Reduce…')
        run_mapreduce(parts, args.top, stats, per_date)
        rows_in = sum(v['n'] for v in stats.values())

    payload, by_year = write_outputs(args.out, stats, per_date, args.top, args.engine, rows_in, args.input)
    print(f'[2/2] 完成：{payload["days"]} 个交易日 / {rows_in:,} 行 / '
          f'{len(by_year)} 个年份切片 → {args.out}')
    print(f'      区间 {payload["range"][0]} ~ {payload["range"][1]}，耗时 {time.time() - t0:.1f}s')


if __name__ == '__main__':
    main()
