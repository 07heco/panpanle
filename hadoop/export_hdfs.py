# -*- coding: utf-8 -*-
"""
把本地全历史日线库导出成「Hadoop 离线链路」的输入 CSV（全量、流式、低内存）。

数据源（../market-data，由行情抓取脚本生成）：
  hist-day.bin      每根 24 字节：日期 u32(yyyymmdd) + 开/收/高/低 i32(×1000) + 成交量 f32
  hist-day.idx.json { code: [字节偏移, 根数, 是否不复权] }
  stocks.csv        code,name,market,bars,first_date,last_date,status,adjust

输出（默认 ./input）：
  input/year=1994/part-00000.csv        ← 默认：按交易年份分区（37 个大文件）
  input/_manifest.json                  本次导出的日期/行数/来源
  加 --by-date 时输出 input/date=YYYYMMDD/part-00000.csv（日级分区，演示分区表用）

为什么默认按「年」分区：
  全库有 8800+ 个交易日，若每日一个文件会生成上万个几十 KB 的小文件，
  NameNode 元数据压力大、hdfs dfs -put 也极慢；按年分区得到 37 个 30~90MB 的文件，
  对 HDFS 友好。MapReduce 侧仍以 date 字段为 key，按日分组统计的语义不变。

CSV 列：code,name,date,open,high,low,close,volume,pct_chg
  pct_chg = (今收 - 昨收) / 昨收 × 100，保留 2 位小数（停牌复牌首根无昨收则记 0）

用法：
  python export_hdfs.py                     # 全量（1990 至今，约 1766 万行）
  python export_hdfs.py --days 250          # 只导最近 250 个交易日（约一年）
  python export_hdfs.py --date 20261112     # 只导某一天
  python export_hdfs.py --by-date           # 全量 + 日级分区目录
  python export_hdfs.py --src D:/market-data --out ./input
"""
import argparse
import json
import mmap
import os
import shutil
import struct
import sys
import time
from collections import defaultdict

REC = struct.Struct('<Iiiii f')          # 24 字节一根日线
U32 = struct.Struct('<I')
HERE = os.path.dirname(os.path.abspath(__file__))
HEADER = 'code,name,date,open,high,low,close,volume,pct_chg\n'


def load_names(src):
    names = {}
    p = os.path.join(src, 'stocks.csv')
    if not os.path.exists(p):
        return names
    import csv
    with open(p, encoding='utf-8-sig') as fh:
        for row in csv.DictReader(fh):
            names[row['code']] = (row.get('name') or '').strip().replace(',', ' ')
    return names


def default_src():
    """market-data 可能在 hadoop/ 的上一级或上两级（项目内 / 项目旁）"""
    for rel in (os.path.join(HERE, '..', 'market-data'), os.path.join(HERE, '..', '..', 'market-data')):
        p = os.path.abspath(rel)
        if os.path.exists(os.path.join(p, 'hist-day.bin')):
            return p
    return os.path.abspath(os.path.join(HERE, '..', '..', 'market-data'))


def scan_all_dates(mm, idx):
    """扫描所有股票的全部日线，取交易日期并集（只读每根前 4 字节，速度快）"""
    dates = set()
    for _code, (off, cnt, _raw) in idx.items():
        if not cnt:
            continue
        pos = off
        for _ in range(cnt):
            dates.add(U32.unpack_from(mm, pos)[0])
            pos += REC.size
    return sorted(dates)


def clear_partitions(out):
    if not os.path.isdir(out):
        return
    for name in os.listdir(out):
        if name.startswith('year=') or name.startswith('date='):
            p = os.path.join(out, name)
            if os.path.isdir(p):
                shutil.rmtree(p, ignore_errors=True)
    mf = os.path.join(out, '_manifest.json')
    if os.path.exists(mf):
        os.remove(mf)


def split_by_date(tmp_year_dir, out):
    """把年度文件拆成 date=YYYYMMDD 分区（--by-date 模式）"""
    n = 0
    for yname in sorted(os.listdir(tmp_year_dir)):
        if not yname.startswith('year='):
            continue
        p = os.path.join(tmp_year_dir, yname)
        if not os.path.isdir(p):
            continue
        src = os.path.join(p, 'part-00000.csv')
        if not os.path.exists(src):
            continue
        buckets = defaultdict(list)
        with open(src, encoding='utf-8') as fh:
            for line in fh:
                if line.startswith('code,') or not line.strip():
                    continue
                d = line.split(',', 3)[2]
                buckets[d].append(line)
        for d, rows in buckets.items():
            pdir = os.path.join(out, f'date={d}')
            os.makedirs(pdir, exist_ok=True)
            with open(os.path.join(pdir, 'part-00000.csv'), 'w', encoding='utf-8', newline='') as f:
                f.write(HEADER)
                f.writelines(rows)
            n += 1
    return n


def main():
    ap = argparse.ArgumentParser(description='导出历史日线为 Hadoop 输入 CSV（默认全量、按年分区）')
    ap.add_argument('--src', default=default_src(), help='market-data 目录')
    ap.add_argument('--out', default=os.path.join(HERE, 'input'), help='输出目录（对应 HDFS 的 /input）')
    ap.add_argument('--days', type=int, default=0, help='导出最近 N 个交易日；0 或不填 = 全部历史')
    ap.add_argument('--date', default=None, help='只导出某一天，格式 YYYYMMDD')
    ap.add_argument('--by-date', action='store_true', help='额外按日分区（date=YYYYMMDD/part-00000.csv）')
    args = ap.parse_args()

    src = os.path.abspath(args.src)
    out = os.path.abspath(args.out)
    bin_path = os.path.join(src, 'hist-day.bin')
    idx_path = os.path.join(src, 'hist-day.idx.json')
    for p in (bin_path, idx_path):
        if not os.path.exists(p):
            sys.exit(f'[错误] 找不到 {p}')

    with open(idx_path, encoding='utf-8') as fh:
        idx = json.load(fh)
    names = load_names(src)
    total_bars = sum(v[1] for v in idx.values())
    print(f'[1/4] 股票 {len(idx)} 只、K线 {total_bars:,} 根、名称表 {len(names)} 条')

    t0 = time.time()
    fh_bin = open(bin_path, 'rb')
    mm = mmap.mmap(fh_bin.fileno(), 0, access=mmap.ACCESS_READ)

    # ---------- 全库交易日并集 ----------
    all_dates = scan_all_dates(mm, idx)
    if not all_dates:
        sys.exit('[错误] 日线库里没有数据')
    if args.date:
        keep_dates = [int(args.date)]
    elif args.days and args.days > 0:
        keep_dates = all_dates[-args.days:]
    else:
        keep_dates = all_dates
    keep = set(keep_dates)
    cutoff = keep_dates[0]
    print(f'[2/4] 全库 {len(all_dates)} 个交易日（{all_dates[0]} ~ {all_dates[-1]}）；'
          f'本次导出 {len(keep_dates)} 天（{cutoff} 起）')

    # ---------- 单遍流式扫描：按年份直接落盘 ----------
    tmp_root = os.path.join(out, '_tmp_year')
    if os.path.isdir(tmp_root):
        shutil.rmtree(tmp_root, ignore_errors=True)
    os.makedirs(tmp_root, exist_ok=True)

    handles = {}
    rows_by_year = defaultdict(int)
    rows_by_date = defaultdict(int)
    row_total = 0
    for code, (off, cnt, _raw) in idx.items():
        if not cnt:
            continue
        name = names.get(code, '')
        prev_close = None
        pos = off
        for _ in range(cnt):
            d, o, c, h, l, v = REC.unpack_from(mm, pos)
            pos += REC.size
            if d < cutoff:
                prev_close = c
                continue
            if d in keep:
                pct = 0.0 if not prev_close else (c - prev_close) / prev_close * 100.0
                y = d // 10000
                fh_y = handles.get(y)
                if fh_y is None:
                    ydir = os.path.join(tmp_root, f'year={y}')
                    os.makedirs(ydir, exist_ok=True)
                    fh_y = open(os.path.join(ydir, 'part-00000.csv'), 'w', encoding='utf-8', newline='')
                    fh_y.write(HEADER)
                    handles[y] = fh_y
                fh_y.write('%s,%s,%d,%.2f,%.2f,%.2f,%.2f,%.0f,%.2f\n' % (
                    code, name, d, o / 1000.0, h / 1000.0, l / 1000.0, c / 1000.0, v, pct))
                rows_by_year[y] += 1
                rows_by_date[d] += 1
                row_total += 1
            prev_close = c

    for f in handles.values():
        f.close()
    mm.close()
    fh_bin.close()
    print(f'[3/4] 扫描完成：{row_total:,} 行 → {len(rows_by_year)} 个年份文件，耗时 {time.time() - t0:.1f}s')

    # ---------- 落到输出目录 ----------
    clear_partitions(out)
    os.makedirs(out, exist_ok=True)
    if args.by_date:
        n = split_by_date(tmp_root, out)
        shutil.rmtree(tmp_root, ignore_errors=True)
        part = 'date'
        print(f'[4/4] 已按日拆分为 {n} 个分区目录 → {out}')
    else:
        for yname in sorted(os.listdir(tmp_root)):
            shutil.move(os.path.join(tmp_root, yname), os.path.join(out, yname))
        shutil.rmtree(tmp_root, ignore_errors=True)
        part = 'year'
        print(f'[4/4] 已写入 {len(rows_by_year)} 个年份分区 → {out}')

    manifest = {
        'generated': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'source': src,
        'partition': part,
        'rows': row_total,
        'days': len(rows_by_date),
        'dataRange': [str(keep_dates[0]), str(keep_dates[-1])],
        'years': [{'year': str(y), 'rows': rows_by_year[y]} for y in sorted(rows_by_year)],
        'dates': [{'date': str(d), 'rows': rows_by_date[d]} for d in sorted(rows_by_date)],
    }
    with open(os.path.join(out, '_manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(',', ':'))

    print(f'      {row_total:,} 行 / {len(rows_by_date)} 个交易日 / '
          f'{keep_dates[0]} ~ {keep_dates[-1]}，总耗时 {time.time() - t0:.1f}s')
    print('      上传 HDFS:  hdfs dfs -put -f input /user/student/ppl')


if __name__ == '__main__':
    main()
