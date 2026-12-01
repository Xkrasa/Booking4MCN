import { test, expect } from '@playwright/test';
import { fulfill, installBookingMocks } from './support/mock-backend';
import { fillBookingForm } from './support/booking-flow';

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';

test.beforeEach(async ({ context }) => {
  await context.addCookies([
    {
      name: 'suda-csrf-token',
      value: csrfToken,
      domain: 'localhost',
      path: '/',
    },
  ]);
  await context.addInitScript((token) => {
    (window as Window & { _userInfo?: Record<string, unknown> })._userInfo = {
      user_id: '1000000000000002',
      name: '管理员乙',
      userName: '管理员乙',
    };
    Object.defineProperty(window, 'csrfToken', { value: token });
  }, csrfToken);
});

test('conflict: submit returns skipped conflict and shows error toast', async ({ page }) => {
  if ((process.env.E2E_MODE || 'mock') !== 'live') {
    await installBookingMocks(page);
    // 覆盖批量提交：全部冲突跳过
    await page.route(/\/api\/live-bookings\/batch/, (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill(
          fulfill({
            total: 1,
            success: 0,
            skipped: 1,
            results: [],
            skippedDates: [{ bookingDate: '2026-08-26', reason: '时段冲突' }],
          }),
        );
      }
      return route.fulfill(fulfill({ items: [] }));
    });
  }

  await fillBookingForm(page, 'E2E Conflict Streamer');
  await page.locator('button').filter({ hasText: '提交预约（1 天 × 3 小时）' }).click();

  await expect(page.getByText(/没有预约成功/)).toBeVisible({
    timeout: 20 * 1000,
  });
});
