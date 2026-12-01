# -*- coding: utf-8 -*-
"""Hadoop Streaming Mapper：CSV 行 → (date, open|high|low|pct|code|name|close|volume)

输入（stdin）：code,name,date,open,high,low,close,volume,pct_chg
输出（stdout）：date \t open|high|low|pct|code|name|close|volume
"""
import sys


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line or line.startswith('code,'):
            continue
        f = line.split(',')
        if len(f) < 9:
            continue
        code, name, date = f[0], f[1], f[2]
        opn, high, low, close, volume, pct = f[3], f[4], f[5], f[6], f[7], f[8]
        try:
            float(pct)
        except ValueError:
            continue
        print('{}\t{}|{}|{}|{}|{}|{}|{}|{}'.format(date, opn, high, low, pct, code, name, close, volume))


if __name__ == '__main__':
    main()
