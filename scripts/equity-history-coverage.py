"""Compare a validated local A-share list with local daily-bar files."""

import argparse
from collections import defaultdict
from datetime import date, datetime
import json
import math
from pathlib import Path
import re
import struct
import sys


ROOT = Path(__file__).resolve().parents[1]
BAR = struct.Struct('<Iiiiif')
COMPLETE_COVERAGE = {'authoritative', 'provider-complete'}
VALID_MARKETS = {'SH', 'SZ', 'BJ'}


def market_for(code):
    if not re.fullmatch(r'[0-9]{6}', str(code)):
        raise ValueError(f'Invalid stock code: {code!r}')
    if code.startswith(('60', '68')):
        return 'SH'
    if code.startswith(('00', '30')):
        return 'SZ'
    if code.startswith(('4', '8', '92')):
        return 'BJ'
    raise ValueError(f'Unknown stock market for {code}')


def parse_date(value, label):
    if value is None:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError as error:
        raise ValueError(f'Invalid {label}: {value}') from error


def read_universe(path):
    snapshot = json.loads(path.read_text(encoding='utf-8-sig'))
    if not isinstance(snapshot, dict):
        raise ValueError('The local equity-universe snapshot is missing or incomplete.')
    coverage = snapshot.get('membershipCoverage')
    captured_at = snapshot.get('capturedAt')
    if (type(snapshot.get('schemaVersion')) is not int or snapshot['schemaVersion'] != 1
            or not isinstance(coverage, str) or coverage not in COMPLETE_COVERAGE
            or not isinstance(captured_at, str) or not isinstance(snapshot.get('sourceCounts'), list)):
        raise ValueError('The local equity-universe snapshot is missing or incomplete.')
    try:
        datetime.fromisoformat(captured_at.replace('Z', '+00:00'))
    except ValueError as error:
        raise ValueError('The local equity-universe snapshot timestamp is invalid.') from error
    securities = snapshot.get('securities')
    if not isinstance(securities, list) or not securities or snapshot.get('total') != len(securities):
        raise ValueError('The local equity-universe snapshot has an invalid total.')

    all_securities = {}
    active_securities = {}
    for security in securities:
        if not isinstance(security, dict):
            raise ValueError('The local equity-universe snapshot contains an invalid security.')
        market = security.get('market')
        code = str(security.get('code') or '')
        status = security.get('status')
        name = security.get('name')
        source = security.get('source')
        if (not isinstance(market, str) or market not in VALID_MARKETS or market_for(code) != market
                or not isinstance(status, str) or status not in {'active', 'inactive'}
                or not isinstance(name, str) or not name.strip() or len(name) > 80
                or not isinstance(source, str) or not source.strip()):
            raise ValueError(f'Invalid local security {market}:{code}.')
        key = (market, code)
        if key in all_securities:
            raise ValueError(f'Duplicate security in local universe: {market}:{code}.')
        all_securities[key] = security
        if status == 'active':
            active_securities[key] = security
    return all_securities, active_securities, snapshot['membershipCoverage'], snapshot['capturedAt']


def read_index(folder):
    index = json.loads((folder / 'hist-day.idx.json').read_text(encoding='utf-8-sig'))
    if not isinstance(index, dict):
        raise ValueError('The daily-bar index is invalid.')
    binary_size = (folder / 'hist-day.bin').stat().st_size

    segments = []
    for code, entry in index.items():
        market_for(code)
        if (not isinstance(entry, list) or len(entry) != 3
                or any(type(value) is not int for value in entry)):
            raise ValueError(f'Invalid index entry for {code}.')
        offset, count, raw = entry
        if offset < 0 or offset > binary_size or count < 0 or raw not in (0, 1):
            raise ValueError(f'Invalid index bounds or adjustment flag for {code}.')
        if count:
            segments.append((offset, offset + count * BAR.size, code))

    end = 0
    for start, next_end, code in sorted(segments):
        if start != end:
            raise ValueError(f'Index has a gap or overlap at {code}, byte {start}.')
        end = next_end
    if end != binary_size:
        raise ValueError('The index size and the daily-bar file size differ.')
    return index


def read_history(folder, index, start_date, end_date):
    history = {}
    with (folder / 'hist-day.bin').open('rb') as binary:
        for code, entry in index.items():
            offset, count, raw = entry
            binary.seek(offset)
            block = binary.read(count * BAR.size)
            if len(block) != count * BAR.size:
                raise ValueError(f'Daily-bar file ended in the index segment for {code}.')

            previous_day = 0
            matching_days = []
            for day_number, _, _, _, _, volume in BAR.iter_unpack(block):
                if day_number <= previous_day:
                    raise ValueError(f'Duplicate or out-of-order date for {code}: {day_number}.')
                previous_day = day_number
                try:
                    trade_date = date(day_number // 10000, day_number // 100 % 100, day_number % 100)
                except ValueError as error:
                    raise ValueError(f'Invalid date for {code}: {day_number}.') from error
                if not math.isfinite(volume) or volume < 0:
                    raise ValueError(f'Invalid volume for {code} on {trade_date}.')
                if ((start_date is None or trade_date >= start_date)
                        and (end_date is None or trade_date <= end_date)):
                    matching_days.append(trade_date)

            history[code] = {
                'adjustment': 'raw' if raw else 'qfq',
                'days': matching_days,
            }
    return history


def build_report(universe_path, market_data, start_date, end_date):
    all_securities, active_securities, coverage, captured_at = read_universe(universe_path)
    index = read_index(market_data)
    history = read_history(market_data, index, start_date, end_date)
    extra_codes = sorted(
        code for code in index
        if (market_for(code), code) not in all_securities
    )

    markets = []
    total_with_history = 0
    total_missing = 0
    for market in ('SH', 'SZ', 'BJ'):
        securities = sorted(code for listed_market, code in active_securities if listed_market == market)
        missing_codes = []
        adjustments = defaultdict(lambda: {'securities': 0, 'records': 0, 'days': []})
        records = 0
        with_history = 0
        for code in securities:
            item = history.get(code)
            days = item['days'] if item else []
            if not days:
                missing_codes.append(code)
                continue
            with_history += 1
            records += len(days)
            adjustment = adjustments[item['adjustment']]
            adjustment['securities'] += 1
            adjustment['records'] += len(days)
            adjustment['days'].extend(days)

        extra_market_codes = sorted(code for code in extra_codes if market_for(code) == market)
        adjustment_rows = []
        for name in sorted(adjustments):
            item = adjustments[name]
            adjustment_rows.append({
                'adjustment': name,
                'securities': item['securities'],
                'records': item['records'],
                'from': min(item['days']).isoformat(),
                'to': max(item['days']).isoformat(),
            })

        markets.append({
            'market': market,
            'listed': len(securities),
            'withHistory': with_history,
            'missing': len(missing_codes),
            'missingCodes': missing_codes,
            'extraIndex': len(extra_market_codes),
            'extraIndexCodes': extra_market_codes,
            'records': records,
            'adjustments': adjustment_rows,
        })
        total_with_history += with_history
        total_missing += len(missing_codes)

    return {
        'mode': 'local-file-coverage',
        'membershipCoverage': coverage,
        'universeCapturedAt': captured_at,
        'requestedRange': {
            'from': start_date.isoformat() if start_date else None,
            'to': end_date.isoformat() if end_date else None,
        },
        'summary': {
            'listed': len(active_securities),
            'withHistory': total_with_history,
            'missing': total_missing,
            'extraIndex': len(extra_codes),
        },
        'extraIndexSecurities': extra_codes,
        'markets': markets,
    }


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--universe', type=Path, default=ROOT / '.equity-universe.json')
    parser.add_argument('--market-data', type=Path, default=ROOT / 'market-data')
    parser.add_argument('--from-date')
    parser.add_argument('--to-date')
    args = parser.parse_args()
    args.start_date = parse_date(args.from_date, '--from-date')
    args.end_date = parse_date(args.to_date, '--to-date')
    if args.start_date and args.end_date and args.start_date > args.end_date:
        parser.error('--from-date must be earlier than or equal to --to-date')
    return args


def main():
    args = parse_args()
    try:
        report = build_report(args.universe, args.market_data, args.start_date, args.end_date)
    except (OSError, ValueError, json.JSONDecodeError) as error:
        print(error, file=sys.stderr)
        return 1
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
