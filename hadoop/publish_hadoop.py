"""Validate the Java job output and publish an immutable data-center batch."""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import tempfile

from run_local import find_parts, write_outputs


def job_counters(log):
    text = log.read_bytes()
    encoding = 'utf-16' if text.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8'
    text = text.decode(encoding, errors='replace')
    job = re.search(r'Job (job_\w+) completed successfully', text)
    valid = re.search(r'^DAILY_TOPN_VALID=(\d+)\s*$', text, re.MULTILINE)
    invalid = re.search(r'^DAILY_TOPN_INVALID=(\d+)\s*$', text, re.MULTILINE)
    if not (job and valid and invalid):
        raise ValueError('Hadoop log is missing the success status or record counters')
    return job[1], int(valid[1]), int(invalid[1])


def read_result(output, top):
    if not (output / '_SUCCESS').is_file():
        raise ValueError('Hadoop output is missing _SUCCESS')
    parts = sorted(output.glob('part-r-*'))
    if not parts:
        raise ValueError('No reducer output found')
    stats = {}
    rankings = defaultdict(lambda: {'top': [], 'bottom': []})
    for part in parts:
        with part.open(encoding='utf-8') as content:
            for line in content:
                columns = line.rstrip('\n').split('\t')
                date, direction, *fields = columns
                if not re.fullmatch(r'\d{8}', date):
                    raise ValueError('Invalid trading date: ' + date)
                if direction == 'STAT':
                    if date in stats or len(fields) != 5:
                        raise ValueError('Invalid or duplicate statistics: ' + date)
                    up, down, flat = map(int, fields[:3])
                    change, volume = map(float, fields[3:])
                    count = up + down + flat
                    if min(up, down, flat, volume) < 0 or count <= 0 or not (math.isfinite(change) and math.isfinite(volume)):
                        raise ValueError('Invalid statistics: ' + date)
                    stats[date] = {'n': count, 'up': up, 'down': down, 'flat': flat, 'sum': change, 'vol': volume}
                    rankings[date]
                    continue
                if direction not in ('UP', 'DOWN') or len(fields) != 9:
                    raise ValueError('Invalid rank line: ' + date)
                place, code, name, *values = fields
                if not re.fullmatch(r'\d{6}', code):
                    raise ValueError('Invalid stock code: ' + code)
                numeric = list(map(float, values))
                if not all(math.isfinite(number) for number in numeric):
                    raise ValueError('Invalid price or volume: ' + code)
                rows = rankings[date]['top' if direction == 'UP' else 'bottom']
                change = numeric[4]
                if int(place) != len(rows) + 1 or (change <= 0 if direction == 'UP' else change >= 0):
                    raise ValueError('Invalid rank order or direction: ' + date)
                rows.append([code, name, *numeric])
    if not stats or set(stats) != set(rankings):
        raise ValueError('Statistics and rank dates do not agree')
    for date, day in stats.items():
        for direction, count, sign in [('top', day['up'], -1), ('bottom', day['down'], 1)]:
            rows = rankings[date][direction]
            order = [(sign * row[6], row[0]) for row in rows]
            if len(rows) != min(top, count) or order != sorted(order) or len({row[0] for row in rows}) != len(rows):
                raise ValueError('Inconsistent ranking: ' + date)
    return stats, rankings


def fingerprint(input_dir):
    files = sorted(input_dir.glob('*.csv'))
    if not files:
        files = sorted(Path(part) for part in find_parts(str(input_dir)))
    if not files:
        raise ValueError('CSV partitions unavailable')
    parts = []
    for part in files:
        with part.open('rb') as file:
            digest = sha256()
            for block in iter(lambda: file.read(1024 * 1024), b''):
                digest.update(block)
        parts.append({'file': part.relative_to(input_dir).as_posix(), 'sha256': digest.hexdigest()})
    checksum = sha256(json.dumps(parts, sort_keys=True).encode('utf-8')).hexdigest()
    return {'partitions': parts, 'sha256': checksum}


def write_json(file, payload):
    file.write_text(json.dumps(payload, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path, help='Java reducer output directory')
    parser.add_argument('--log', required=True, type=Path, help='Java Hadoop job log')
    parser.add_argument('--release-dir', type=Path, default=Path(__file__).parent / 'releases')
    parser.add_argument('--top', type=int, default=10)
    parser.add_argument('--activate', action='store_true')
    args = parser.parse_args()

    job, valid, invalid = job_counters(args.log)
    stats, rankings = read_result(args.output, args.top)
    if sum(day['n'] for day in stats.values()) != valid or invalid:
        raise SystemExit(f'Input validation failed. Accepted {valid}, rejected {invalid}.')
    provenance = fingerprint(args.input)
    batch = job + '-' + provenance['sha256'][:12]
    releases = args.release_dir
    releases.mkdir(parents=True, exist_ok=True)
    destination = releases / batch
    if not destination.exists():
        # Readers follow the pointer only after all files have been written.
        staged = Path(tempfile.mkdtemp(prefix='.building-', dir=releases))
        summary, _ = write_outputs(str(staged), stats, rankings, args.top,
                                   'Hadoop Java MapReduce (local)', valid, '年度 CSV')
        summary['batchId'] = batch
        summary['jobId'] = job
        summary['inputSha256'] = provenance['sha256']
        summary['invalidRows'] = invalid
        write_json(staged / 'daily_stats.json', summary)
        write_json(staged / 'manifest.json', {'batchId': batch, 'jobId': job, 'inputRows': valid,
                   'range': summary['range'], 'days': summary['days'], 'invalidRows': invalid, **provenance})
        staged.rename(destination)
    if args.activate:
        with tempfile.NamedTemporaryFile(dir=releases, prefix='.current-', delete=False) as handle:
            handle.write(json.dumps({'batchId': batch}).encode('utf-8'))
        Path(handle.name).replace(releases / 'current.json')
    print(f'{batch} | {valid:,} rows | {len(stats):,} trading days | {destination}')


if __name__ == '__main__':
    main()
