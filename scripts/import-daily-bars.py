"""Validate and import one year of local daily bars into MySQL 8."""

import argparse
from collections import Counter
import csv
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
import json
import math
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
BAR = struct.Struct('<Iiiiif')
PRICE_SCALE = 1000
PCT_PRECISION = Decimal('0.0001')
BINARY_NAME = 'hist-day.bin'


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--year', type=int, required=True)
    parser.add_argument('--codes', nargs='+', help='Selected six-digit stock codes')
    parser.add_argument('--market-data', type=Path, default=ROOT / 'market-data')
    parser.add_argument('--names-csv', type=Path, help='Defaults to the Hadoop CSV for the chosen year')
    parser.add_argument('--database', help='Explicit target schema. With no schema, only validate input.')
    parser.add_argument('--host')
    parser.add_argument('--port', type=int)
    parser.add_argument('--user')
    parser.add_argument('--login-path', help='Name of a profile stored by mysql_config_editor')
    args = parser.parse_args()
    if not 1900 <= args.year <= 9999:
        parser.error('--year must be between 1900 and 9999')
    if args.database and not (args.host and args.port and args.user):
        parser.error('--database requires --host, --port and --user')
    if not args.database and any(value is not None for value in (args.host, args.port, args.user, args.login_path)):
        parser.error('connection options require --database')
    if args.port is not None and not 1 <= args.port <= 65535:
        parser.error('--port must be between 1 and 65535')
    if args.names_csv is None:
        args.names_csv = ROOT / 'hadoop' / 'input' / f'year={args.year}' / 'part-00000.csv'
    return args


def market_for(code):
    if not re.fullmatch(r'[0-9]{6}', code):
        raise ValueError(f'Invalid stock code: {code!r}')
    if code.startswith(('60', '68')):
        return 'SH'
    if code.startswith(('00', '30')):
        return 'SZ'
    if code.startswith(('4', '8', '92')):
        return 'BJ'
    raise ValueError(f'Unknown stock market for {code}')


def read_index(folder):
    index = json.loads((folder / 'hist-day.idx.json').read_text(encoding='utf-8-sig'))
    if not isinstance(index, dict) or not index:
        raise ValueError('The daily bar index is empty or invalid.')
    segments = []
    for code, entry in index.items():
        if (not isinstance(entry, list) or len(entry) != 3
                or any(type(value) is not int for value in entry)):
            raise ValueError(f'Invalid index entry for {code}')
        offset, count, raw = entry
        if offset < 0 or count < 0 or raw not in (0, 1):
            raise ValueError(f'Invalid index bounds or adjustment flag for {code}')
        if count:
            segments.append((offset, offset + count * BAR.size, code))
    end = 0
    for start, next_end, code in sorted(segments):
        if start != end:
            raise ValueError(f'Index has a gap or overlap at {code}, byte {start}')
        end = next_end
    if end != (folder / BINARY_NAME).stat().st_size:
        raise ValueError('The index size and the daily bar file size differ.')
    return index


def latest_names(path, codes):
    names = {}
    with path.open(encoding='utf-8-sig', newline='') as stream:
        rows = csv.DictReader(stream)
        if not {'code', 'date', 'name'}.issubset(rows.fieldnames or ()):
            raise ValueError(f'Expected code, date and name columns in {path}')
        for row in rows:
            code = row['code']
            if code not in codes:
                continue
            name = (row['name'] or '').strip()
            if not name:
                continue
            day = row['date'] or ''
            if not re.fullmatch(r'[0-9]{8}', day) or len(name) > 80:
                raise ValueError(f'Invalid name or date in {path} for {code}, row {rows.line_num}')
            latest = names.get(code)
            if latest is None or day >= latest[0]:
                names[code] = (day, name)
    return {code: value[1] for code, value in names.items()}


def read_year(binary, code, entry, year):
    offset, count, _ = entry
    binary.seek(offset)
    block = binary.read(count * BAR.size)
    if len(block) != count * BAR.size:
        raise ValueError(f'Daily bar file ended in the index segment for {code}')
    start, end = year * 10000 + 101, year * 10000 + 1231
    previous_day, previous_close = 0, None
    bars = []
    for day, open_price, close_price, high_price, low_price, volume in BAR.iter_unpack(block):
        if day <= previous_day:
            raise ValueError(f'Duplicate or out-of-order date for {code}: {day}')
        previous_day = day
        if start <= day <= end:
            try:
                trade_date = date(day // 10000, day // 100 % 100, day % 100)
            except ValueError as error:
                raise ValueError(f'Invalid date for {code}: {day}') from error
            if not math.isfinite(volume) or volume < 0:
                raise ValueError(f'Invalid volume for {code} on {trade_date}')
            prices = tuple(Decimal(price) / PRICE_SCALE
                           for price in (open_price, high_price, low_price, close_price))
            change = None
            if previous_close is not None and previous_close > 0:
                change = (Decimal(close_price - previous_close) * 100 / previous_close).quantize(
                    PCT_PRECISION, rounding=ROUND_HALF_UP
                )
            bars.append((trade_date, *prices, volume, change))
        previous_close = close_price
    return bars


def write_security(stream, market, code, name, adjustment, bars):
    # Encode the CSV name as SQL-safe UTF-8 so punctuation in a name remains literal.
    name_value = f"CONVERT(X'{(name or code).encode('utf-8').hex()}' USING utf8mb4)"
    update_name = 'name=incoming.name' if name else 'id=securities.id'
    stream.write(
        'START TRANSACTION;\n'
        'INSERT INTO securities (market,code,name) '
        f"VALUES ('{market}','{code}',{name_value}) AS incoming "
        f'ON DUPLICATE KEY UPDATE {update_name};\n'
        'SET @security_id = (SELECT id FROM securities '
        f"WHERE market='{market}' AND code='{code}');\n"
        'INSERT INTO daily_bars (security_id,trade_date,adjustment,open_price,high_price,low_price,'
        'close_price,volume,change_pct,source) VALUES\n'
    )
    values = []
    for trade_date, opening, high, low, closing, volume, change in bars:
        change_value = format(change, 'f') if change is not None else 'NULL'
        values.append(f"(@security_id,'{trade_date}','{adjustment}',"
                      f"{opening:f},{high:f},{low:f},{closing:f},{volume!r},{change_value},'{BINARY_NAME}')")
    stream.write(
        ',\n'.join(values) + ' AS incoming ON DUPLICATE KEY UPDATE '
        'open_price=incoming.open_price,high_price=incoming.high_price,'
        'low_price=incoming.low_price,close_price=incoming.close_price,'
        'volume=incoming.volume,change_pct=incoming.change_pct,source=incoming.source;\n'
        'COMMIT;\n'
    )


def prepare_import(args, stream=None):
    index = read_index(args.market_data)
    codes = set(args.codes or index)
    missing = codes - index.keys()
    if missing:
        raise ValueError(f'Codes absent from the daily bar index: {", ".join(sorted(missing))}')
    markets = {code: market_for(code) for code in sorted(codes)}
    names = latest_names(args.names_csv, codes)
    stock_counts, bar_counts = Counter(), Counter()
    no_name, no_bars = [], []
    with (args.market_data / BINARY_NAME).open('rb') as binary:
        for code, market in markets.items():
            entry = index[code]
            bars = read_year(binary, code, entry, args.year)
            if not bars:
                no_bars.append(code)
                continue
            adjustment = 'raw' if entry[2] else 'qfq'
            stock_counts[market] += 1
            bar_counts[adjustment] += len(bars)
            name = names.get(code)
            if name is None:
                no_name.append(code)
            if stream is not None:
                write_security(stream, market, code, name, adjustment, bars)
    if not stock_counts:
        raise ValueError(f'No daily bars found for {args.year} and the selected codes.')
    return {
        'year': args.year,
        'securities': sum(stock_counts.values()),
        'markets': dict(stock_counts),
        'daily_bars': sum(bar_counts.values()),
        'adjustments': dict(bar_counts),
        'codes_without_name': no_name,
        'codes_without_bars': no_bars,
    }


def run_import(args):
    if not args.database:
        return prepare_import(args)

    client = ['mysql', '--no-defaults']
    if args.login_path:
        client.append(f'--login-path={args.login_path}')
    client.extend([
        '--protocol=TCP', '--default-character-set=utf8mb4', '--batch', '--skip-reconnect',
        f'--host={args.host}', f'--port={args.port}', f'--user={args.user}',
        f'--database={args.database}',
    ])
    with tempfile.TemporaryFile(mode='w+', encoding='utf-8', newline='\n') as statements:
        summary = prepare_import(args, statements)
        statements.seek(0)
        subprocess.run(client, stdin=statements, check=True)
    return summary


def main():
    args = parse_args()
    try:
        summary = run_import(args)
    except subprocess.CalledProcessError:
        print('MySQL import stopped. Completed stock transactions can be replayed safely.', file=sys.stderr)
        return 1
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    print(json.dumps({'mode': 'import' if args.database else 'preflight', **summary}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
