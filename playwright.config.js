const { defineConfig } = require('@playwright/test');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const hasEdge = process.platform === 'win32' && [
  process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA,
].some(dir => dir && existsSync(join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe')));

module.exports = defineConfig({
  testDir: './tests',
  use: {
    channel: process.env.PANPANLE_TEST_BROWSER || (hasEdge ? 'msedge' : 'chromium'),
    viewport: { width: 1440, height: 900 },
    timezoneId: 'Asia/Shanghai',
    screenshot: 'only-on-failure',
  },
});
