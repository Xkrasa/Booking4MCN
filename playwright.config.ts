import { defineConfig, devices } from '@playwright/test';

/** 默认使用独立根路径的 Vite；live 模式通过 E2E_BASE_URL 指向已启动的真实应用。 */
const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8080/';
const viteCommand = `"${process.execPath}" node_modules/vite/bin/vite.js --config vite.config.ts --host 127.0.0.1 --port 8080 --strictPort`;

export default defineConfig({
  testDir: './test/e2e-ui',
  timeout: 120 * 1000,
  expect: { timeout: 10 * 1000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  outputDir: 'test-results/playwright',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: viteCommand,
        url: baseURL,
        reuseExistingServer: false,
        timeout: 120 * 1000,
        env: { ...process.env, CLIENT_BASE_PATH: '/' },
      },
});
