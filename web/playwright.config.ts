import * as path from 'node:path';

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '../test/web',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      // Timing needs an otherwise idle browser; run it with test:web:load-time.
      testIgnore: /load-time\.spec\.ts/,
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      // Exercise WebKit's overlay scrollbars and mobile gesture handling.
      grep: /viewport-zoom\.spec\.ts|zoom crosses scroll boundaries smoothly \(true/,
    },
    {
      name: 'load-time',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /load-time\.spec\.ts/,
    },
  ],
  webServer: {
    command: 'node scripts/serve-web.mjs',
    cwd: path.resolve(__dirname, '..'),
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
  },
});
