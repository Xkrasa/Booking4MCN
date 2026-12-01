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

test('replacement: high-score submit replaces low-score booking in concession window', async ({
  page,
}) => {
  if ((process.env.E2E_MODE || 'mock') !== 'live') {
    await installBookingMocks(page);
    // 覆盖批量提交：返回 replaced 状态（高分置换低分）
    await page.route(/\/api\/live-bookings\/batch/, (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill(
          fulfill({
            total: 1,
            success: 1,
            skipped: 0,
            results: [
              {
                bookingDate: '2026-08-26',
                status: 'replaced',
                message: '已替换低分预约（让步窗口内高分优先）',
              },
            ],
            skippedDates: [],
          }),
        );
      }
      return route.fulfill(fulfill({ items: [] }));
    });
  }

  await fillBookingForm(page, 'E2E Replacement Streamer');
  await page.locator('button').filter({ hasText: '提交预约（1 天 × 3 小时）' }).click();

  await expect(page.getByText('预约成功 1 项')).toBeVisible({ timeout: 20 * 1000 });
});
