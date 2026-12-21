import { defineConfig, devices } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

// Every e2e run uses a fresh, disposable data directory and the deterministic fixture provider,
// so the suite never touches the owner's data or depends on a local model being installed.
const home = process.env.E2E_HOME ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-e2e-'));
process.env.E2E_HOME = home;
const port = Number(process.env.E2E_PORT ?? 7499);
process.env.E2E_BASE = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  globalSetup: './tests/e2e/global-setup.ts',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    // WebKit is the engine inside the native macOS app. Run with: npx playwright test --project=webkit
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: 'node apps/server/src/main.ts',
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      COGNITION_HOME: home,
      COGNITION_PORT: String(port),
      COGNITION_ENABLE_FIXTURE: '1',
      COGNITION_NO_BROWSER: '1',
      COGNITION_LOG_LEVEL: 'warn',
    },
  },
});
