import { test, expect, type Page, type Route } from '@playwright/test';
import { beijingDate, fulfill, installBookingMocks } from './support/mock-backend';

/**
 * 排班总览失败语义走查（票 10 修订口径）：
 *   - 请求失败（HTTP 4xx/5xx）= 整周错误态（AsyncPanelShell isError），桌面/移动一致，
 *     重试后恢复；空态（「暂无排班」）不得抢占错误态；
 *   - HTTP 200 下的维度降级 = 仅出提示条（degraded.metrics / degraded.maintenance），
 *     格子永不因降级冻结。
 *
 * 锚点：ErrorState 带 `[data-slot="error-state"]`（role=alert）；
 * 降级条带 `[data-schedule-degraded-banner]`（ScheduleOverview）。
 */

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';

const FAILURE_BODY = JSON.stringify({
  error: { code: 'INTERNAL', message: 'E2E 注入的排班失败' },
});

type Degraded = { metrics: boolean; maintenance: boolean };

function weekScheduleBody(degraded: Degraded = { metrics: false, maintenance: false }) {
  const startDate = beijingDate();
  const dates = Array.from({ length: 7 }, (_, i) =>
    new Date(new Date(`${startDate}T00:00:00Z`).getTime() + i * 86400000)
      .toISOString()
      .slice(0, 10),
  );
  return { startDate, dates, dailySchedule: {}, maintenanceByDate: {}, degraded };
}

async function installScheduleScenario(
  page: Page,
  handler: (route: Route) => void,
) {
  // installBookingMocks 提供 document 拦截、身份与默认周响应；
  // 后注册的 route 优先命中，以下两条覆盖默认值
  await installBookingMocks(page);
  await page.route('**/api/admin/schedule/rooms*', (route) =>
    route.fulfill(fulfill({ rooms: [{ id: 'room-live-a', name: 'E2E 直播间' }] })),
  );
  await page.route('**/api/admin/schedule/weekly-range*', handler);
}

function errorAlert(page: Page) {
  return page.locator('[data-slot="error-state"]');
}

test.beforeEach(async ({ context }) => {
  await context.addCookies([
    { name: 'suda-csrf-token', value: csrfToken, domain: 'localhost', path: '/' },
  ]);
});

test('桌面端：周请求 500 → 整周错误态，点重试恢复且无降级条', async ({ page }) => {
  let fail = true;
  await installScheduleScenario(page, (route) => {
    if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: FAILURE_BODY });
    return route.fulfill(fulfill(weekScheduleBody()));
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await expect(errorAlert(page)).toBeVisible({ timeout: 30000 });
  // 错误态而非空态：不得出现「暂无排班」抢占
  await expect(page.getByText('请选择直播间')).toHaveCount(0);

  fail = false;
  await errorAlert(page).getByRole('button', { name: '重试' }).click();
  await expect(errorAlert(page)).toHaveCount(0);
  await expect(page.locator('[data-schedule-degraded-banner]')).toHaveCount(0);
});

test('HTTP 200 但 degraded.maintenance → 仅维保降级提示条，重试后消失', async ({ page }) => {
  let degraded: Degraded = { metrics: false, maintenance: true };
  await installScheduleScenario(page, (route) =>
    route.fulfill(fulfill(weekScheduleBody(degraded))),
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  const banner = page.locator('[data-schedule-degraded-banner]');
  await expect(banner).toBeVisible({ timeout: 30000 });
  await expect(banner).toContainText('维保数据暂不可用');
  await expect(banner).not.toContainText('实播流水');
  // 降级不是错误：错误态不得出现
  await expect(errorAlert(page)).toHaveCount(0);

  degraded = { metrics: false, maintenance: false };
  await banner.getByRole('button', { name: '重试' }).click();
  await expect(banner).toHaveCount(0);
});

test('HTTP 200 但 degraded.metrics → 仅指标降级提示条', async ({ page }) => {
  await installScheduleScenario(page, (route) =>
    route.fulfill(fulfill(weekScheduleBody({ metrics: true, maintenance: false }))),
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  const banner = page.locator('[data-schedule-degraded-banner]');
  await expect(banner).toBeVisible({ timeout: 30000 });
  await expect(banner).toContainText('实播流水/时长指标暂不可用');
  await expect(banner).not.toContainText('维保数据');
});

test('移动端：周请求 500 → 整周错误态（不落移动分组列表的「暂无排班」），重试恢复', async ({ page }) => {
  let fail = true;
  await installScheduleScenario(page, (route) => {
    if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: FAILURE_BODY });
    return route.fulfill(fulfill(weekScheduleBody()));
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await expect(errorAlert(page)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('暂无排班数据')).toHaveCount(0);

  fail = false;
  await errorAlert(page).getByRole('button', { name: '重试' }).click();
  await expect(errorAlert(page)).toHaveCount(0);
  await expect(page.locator('[data-schedule-degraded-banner]')).toHaveCount(0);
});
