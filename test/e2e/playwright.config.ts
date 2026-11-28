import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 8799);

/**
 * The browser tests of the real dashboard against the real bridge on a mock LegendKeeper (`npm run test:e2e`). Since R4
 * B19 they are part of `npm run ci` and the GitHub workflow runs all of them (before, only the canon approval, "v2 C2a",
 * since v3 F3c), so a broken one is seen. They need Chromium: `npx playwright install chromium` once, or
 * `CHROMIUM_PATH=/path/to/chrome`.
 */
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    ...(process.env.CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.CHROMIUM_PATH } } : {}),
  },
  webServer: {
    command: 'npm run build:ui && npx tsx test/e2e/server.ts',
    cwd: new URL('../..', import.meta.url).pathname,
    url: `http://127.0.0.1:${PORT + 1}/ready`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: { E2E_PORT: String(PORT) },
  },
});
