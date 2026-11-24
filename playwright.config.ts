// AGGREGATOR: written once by task 1.a. Only task 7.a may edit this file.
// Specs run in both projects. A spec opts out by file name, because skipping is forbidden:
//   *.phone.spec.ts runs only in `phone`, *.desktop.spec.ts runs only in `desktop`.
import { defineConfig } from '@playwright/test';

const launchOptions = { args: ['--enable-features=SharedArrayBuffer'] };

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 120000,
  reporter: 'line',
  use: { headless: true, launchOptions },
  projects: [
    {
      name: 'phone',
      testIgnore: '**/*.desktop.spec.ts',
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        launchOptions,
      },
    },
    {
      name: 'desktop',
      testIgnore: '**/*.phone.spec.ts',
      use: {
        browserName: 'chromium',
        viewport: { width: 1280, height: 800 },
        launchOptions,
      },
    },
  ],
});
