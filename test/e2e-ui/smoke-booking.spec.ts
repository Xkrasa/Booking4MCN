import { test, expect } from '@playwright/test';
import {
  getBookableWeekdayInfo,
  installBookingMocks,
} from './support/mock-backend';

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';
const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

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

  await context.addInitScript(() => {
    (window as Window & { __E2E_MOCKS__?: boolean }).__E2E_MOCKS__ = true;
  });
});

test('operator can open booking, submit a trial slot, and see it in my bookings', async ({ page }) => {
  if ((process.env.E2E_MODE || 'mock') !== 'live') {
    await installBookingMocks(page);
  }
  await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });

  await expect(page.getByRole('heading', { name: '直播间预约' })).toBeVisible();
  await expect(page.getByText('预约类型', { exact: true })).toBeVisible();

  await page.locator('[data-slot="select-trigger"]').nth(1).click();
  await page.getByRole('option', { name: '新人试播' }).click();

  const target = getBookableWeekdayInfo(9);
  await page.locator('button').filter({ hasText: /^选择日期$/ }).click();
  await page.getByText(target.useNextWeek ? '下一周' : '本周', { exact: true }).click();
  await page.getByRole('button', { name: '下一步：选择周几' }).click();
  const weekdayLabel = WEEKDAY_LABELS[target.weekdayIndex];
  await page.getByRole('button', { name: weekdayLabel, exact: true }).click();
  await page.getByRole('button', { name: '下一步：确认日期' }).click();
  await expect(page.getByText(/^已选 1 个周 · /)).toBeVisible();
  await page.getByRole('button', { name: /^确认预约（1 天）$/ }).dispatchEvent('click');

  await page.locator('button').filter({ hasText: '早班 (09-12)' }).first().click();
  await expect(page.getByText(/已选 3 小时 · 1 个时段/)).toBeVisible();

  const nickname = 'E2E Smoke Streamer';
  await page.getByPlaceholder('填写新人主播昵称').fill(nickname);
  await page.getByRole('button', { name: '下一步：妆造联动' }).click();
  await page.getByLabel('同时预约妆造档位（与直播一起提交，任一失败自动取消）').uncheck();
  await page.getByRole('button', { name: '下一步：核对提交' }).click();
  await page.locator('button').filter({ hasText: '提交预约（1 天 × 3 小时）' }).click();

  await expect(page.getByText('预约成功 1 项')).toBeVisible({
    timeout: 20 * 1000,
  });

  await page.getByRole('tab', { name: '我的预约' }).click();
  await expect(page.getByText(nickname)).toBeVisible();
});
