// Playwright config for the release screenshots only (scripts/10.a-shots.mts). Same two devices as
// the root config; the phone shots use device scale 2, the desktop shots scale 1 to stay small.
import { defineConfig } from '@playwright/test';

const launchOptions = { args: ['--enable-features=SharedArrayBuffer'] };

export default defineConfig({
  testDir: '.',
  testMatch: 'shots.pw.ts',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 900000,
  reporter: 'line',
  outputDir: '../../test-results/10.a-shots',
  use: { headless: true, launchOptions },
  projects: [
    {
      name: 'phone',
      use: { browserName: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, launchOptions },
    },
    {
      name: 'desktop',
      use: { browserName: 'chromium', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, launchOptions },
    },
  ],
});
