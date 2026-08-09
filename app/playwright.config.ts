import { defineConfig } from 'playwright/test';

/**
 * Playwright E2E 配置。
 *
 * - 跑 build + preview（4173 端口），比 dev server 更接近产物行为；
 * - VITE_DOCTOR_SHARE_API_BASE 在构建期注入，让分享短链功能开启（请求本身由 page.route mock）；
 * - 本机未下载 playwright 期望的浏览器时，可用环境变量指定已有的 chromium headless shell：
 *     PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chrome-headless-shell npx playwright test
 * - serviceWorkers: 'block'：阻断 PWA SW 注册，避免缓存干扰 page.route mock。
 */
const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    ...(chromiumExecutable ? { launchOptions: { executablePath: chromiumExecutable } } : {}),
  },
  webServer: {
    command:
      'VITE_DOCTOR_SHARE_API_BASE=/api/share-summary npm run build && npm run preview -- --port=4173',
    url: 'http://localhost:4173',
    timeout: 300_000,
    reuseExistingServer: !process.env.CI,
  },
});
