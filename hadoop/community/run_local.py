#!/usr/bin/env python3
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent

def run(input_file, output_file):
    mapped = subprocess.run([sys.executable, str(HERE / 'mapper.py')], input=input_file.read_text(encoding='utf-8'), text=True, capture_output=True, check=True)
    shuffled = '\n'.join(sorted(line for line in mapped.stdout.splitlines() if line)) + '\n'
    reduced = subprocess.run([sys.executable, str(HERE / 'reducer.py')], input=shuffled, text=True, capture_output=True, check=True)
    scopes, hot_posts = [], {}
    for line in reduced.stdout.splitlines():
        _, sep, payload = line.partition('\t')
        if not sep: continue
        row = json.loads(payload)
        scopes.append(row)
        for post in row.pop('postIds', []):
            post['scopeKey'] = row['scopeKey']
            post['score'] = post['posts'] + post['comments'] * 2 + post['likes'] + post['participants'] * 3
            hot_posts[post['postId']] = post
    scopes.sort(key=lambda row: (-row['score'], row['scopeKey']))
    hot = sorted(hot_posts.values(), key=lambda row: (-row['score'], row['postId']))[:50]
    output_file.parent.mkdir(parents=True, exist_ok=True)
    payload = {'version': 1, 'generatedAt': int(time.time() * 1000), 'engine': 'local-mapreduce', 'scopes': scopes, 'hotPosts': hot}
    output_file.write_text(json.dumps(payload, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    return payload

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    result = run(args.input, args.output)
    print(json.dumps({'scopes': len(result['scopes']), 'hotPosts': len(result['hotPosts'])}))
