#!/usr/bin/env python3
import json
import sys

for line in sys.stdin:
    try:
        row = json.loads(line)
        scope = row.get('scope') or 'all'
        key = row.get('key') or 'all'
        if isinstance(row.get('action'), str) and isinstance(row.get('userId'), str):
            print(f'{scope}:{key}\t{json.dumps(row, ensure_ascii=False, separators=(",", ":"))}')
    except (json.JSONDecodeError, TypeError):
        continue
