import { defineConfig, devices } from '@playwright/test';

// The public showcase (site/), built for GitHub Pages and served under the same /COGNITION/ base path.
// No COGNITION server runs during these tests: the demonstration must work without one.
const port = Number(process.env.SITE_PORT ?? 5181);

export default defineConfig({
  testDir: 'tests/site',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-site' }]] : [['list']],
  use: {
    baseURL: process.env.SITE_URL ?? `http://127.0.0.1:${port}/COGNITION/`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: process.env.SITE_URL
    ? undefined
    : {
        command: `npm run site:build && npx vite preview --config site/vite.config.ts site --port ${port} --strictPort`,
        url: `http://127.0.0.1:${port}/COGNITION/`,
        reuseExistingServer: false,
        timeout: 120_000,
      },
});
