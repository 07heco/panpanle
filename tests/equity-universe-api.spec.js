const { test, expect } = require('./fixtures');

const cachedUniverse = {
  schemaVersion: 1,
  capturedAt: '2026-12-05T01:00:00.000Z',
  membershipCoverage: 'provider-complete',
  authority: { verified: false, source: null, checkedAt: null },
  sourceCounts: [
    { name: 'sina-sh', market: 'SH', reported: 1, received: 1, unique: 1, error: null },
    { name: 'sina-sz', market: 'SZ', reported: 1, received: 1, unique: 1, error: null },
    { name: 'xueqiu-bj', market: 'BJ', reported: 1, received: 1, unique: 1, error: null },
  ],
  total: 3,
  securities: [
    { market: 'SH', code: '600001', name: '沪市样本', status: 'active', source: 'sina-sh' },
    { market: 'SZ', code: '000001', name: '深市样本', status: 'active', source: 'sina-sz' },
    { market: 'BJ', code: '920001', name: '北交所样本', status: 'active', source: 'xueqiu-bj' },
  ],
};

test.use({ equityUniverse: cachedUniverse });

test('equity universe status reports the validated local cache without provider credentials', async ({ request, appUrl }) => {
  const response = await request.get(appUrl + '/api/equity-universe/status');
  expect(response.ok()).toBe(true);

  const status = await response.json();
  expect(status).toMatchObject({
    membershipCoverage: 'provider-complete',
    stale: false,
    capturedAt: cachedUniverse.capturedAt,
    total: 3,
    sourceCounts: cachedUniverse.sourceCounts,
    lastAttempt: { membershipCoverage: 'provider-complete', error: null },
  });
  expect(JSON.stringify(status)).not.toMatch(/cookie|token|xq_a/i);
});
