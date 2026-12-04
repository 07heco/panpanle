#!/usr/bin/env python3
import json
import sys
from collections import defaultdict

groups = defaultdict(list)
for line in sys.stdin:
    key, sep, value = line.rstrip('\n').partition('\t')
    if not sep:
        continue
    try:
        groups[key].append(json.loads(value))
    except json.JSONDecodeError:
        continue

for key in sorted(groups):
    rows = sorted(groups[key], key=lambda row: (int(row.get('ts') or 0), row.get('action', '')))
    posts = {}
    for row in rows:
        action = row.get('action')
        post_id = row.get('postId')
        if not post_id: continue
        item = posts.setdefault(post_id, {'postId': post_id, 'exists': False, 'hidden': False,
                                          'posts': 0, 'comments': 0, 'likes': 0, 'users': set()})
        if action == 'post': item['exists'] = True; item['posts'] = 1
        elif action == 'post_delete': item['exists'] = False; item['posts'] = 0
        elif action == 'hide': item['hidden'] = True
        elif action == 'restore' and item['exists']: item['hidden'] = False
        elif action == 'comment' and item['exists']: item['comments'] += 1
        elif action == 'comment_delete' and item['exists']: item['comments'] = max(0, item['comments'] - 1)
        elif action == 'like' and item['exists']: item['likes'] += 1
        elif action == 'unlike' and item['exists']: item['likes'] = max(0, item['likes'] - 1)
        if action in ('post', 'comment', 'like') and row.get('userId'):
            item['users'].add(row['userId'])
    active = [item for item in posts.values() if item['exists'] and not item['hidden']]
    participants = {user for item in active for user in item['users']}
    stats = {'scopeKey': key, 'posts': len(active), 'comments': sum(item['comments'] for item in active),
             'likes': sum(item['likes'] for item in active), 'participants': len(participants), 'actions': len(rows)}
    stats['score'] = stats['posts'] + stats['comments'] * 2 + stats['likes'] + stats['participants'] * 3
    stats['postIds'] = [{'postId': item['postId'], 'posts': item['posts'], 'comments': item['comments'],
                         'likes': item['likes'], 'participants': len(item['users'])} for item in active]
    print(key + '\t' + json.dumps(stats, ensure_ascii=False, separators=(',', ':')))
