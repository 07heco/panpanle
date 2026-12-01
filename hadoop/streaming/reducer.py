# -*- coding: utf-8 -*-
"""Hadoop Streaming Reducer：按日期输出涨幅榜 / 跌幅榜 TopN（含开高低收）

输入（stdin，已按 key 排序）：date \t open|high|low|pct|code|name|close|volume
输出（stdout）：date \t UP|DOWN \t rank \t code \t name \t open \t high \t low \t close \t pct \t volume
"""
import sys

TOP_N = 10


def flush(date, rows):
    if not date or not rows:
        return
    rows.sort(key=lambda r: r[3], reverse=True)          # 按涨跌幅降序（r[3] = pct）
    n = min(TOP_N, len(rows))
    for i in range(n):
        o, h, l, pct, code, name, close, volume = rows[i]          # 涨幅榜
        print('{}\tUP\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}'.format(
            date, i + 1, code, name, o, h, l, close, pct, volume))
    for i in range(n):
        o, h, l, pct, code, name, close, volume = rows[len(rows) - 1 - i]   # 跌幅榜
        print('{}\tDOWN\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}'.format(
            date, i + 1, code, name, o, h, l, close, pct, volume))


def main():
    cur_date = None
    rows = []
    for line in sys.stdin:
        line = line.rstrip('\n')
        if not line:
            continue
        try:
            date, payload = line.split('\t', 1)
            o, h, l, pct, code, name, close, volume = payload.split('|', 7)
            float(pct)
        except ValueError:
            continue
        if date != cur_date:
            flush(cur_date, rows)
            cur_date = date
            rows = []
        rows.append((o, h, l, float(pct), code, name, close, volume))
    flush(cur_date, rows)


if __name__ == '__main__':
    main()
