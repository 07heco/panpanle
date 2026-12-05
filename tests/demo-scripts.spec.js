const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { demoUsers, ensureDemoData } = require('../scripts/setup-demo-users');

test('demo setup initializes once and protects a non-demo data directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppl-demo-setup-'));
  try {
    const target = path.join(root, 'data');
    const created = ensureDemoData(target);
    expect(created).toMatchObject({ created: true, users: 3 });
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(target, 'accounts.json'), 'utf8'))).sort())
      .toEqual([...demoUsers].sort());
    expect(ensureDemoData(target)).toMatchObject({ created: false, users: 3 });

    const protectedTarget = path.join(root, 'protected');
    fs.mkdirSync(protectedTarget, { recursive: true });
    fs.writeFileSync(path.join(protectedTarget, 'accounts.json'), JSON.stringify({ existing_user: { created: 1 } }));
    expect(() => ensureDemoData(protectedTarget)).toThrow(/不是演示账户目录/);
    expect(JSON.parse(fs.readFileSync(path.join(protectedTarget, 'accounts.json'), 'utf8')))
      .toEqual({ existing_user: { created: 1 } });
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
