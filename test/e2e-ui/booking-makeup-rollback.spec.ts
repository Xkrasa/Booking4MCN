import { test, expect } from '@playwright/test';
import { fulfill, installBookingMocks } from './support/mock-backend';
import { getBookableWeekdayInfo } from './support/mock-backend';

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
});

test('makeup rollback: combined submit fails with 409 and shows error toast', async ({ page }) => {
  if ((process.env.E2E_MODE || 'mock') !== 'live') {
    await installBookingMocks(page);
    // 覆盖原子联动提交：妆造失败，整体回滚（409）
    await page.route(/\/api\/live-bookings\/combined/, (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            message: '妆造档位已被占用，直播与妆造已整体回滚',
          }),
        });
      }
      return route.fulfill(fulfill({ items: [] }));
    });
  }

  // 走完预约向导到 Step 2（保持妆造联动开启）
  await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '直播间预约' })).toBeVisible();
  await page.locator('[data-slot="select-trigger"]').nth(1).click();
  await page.getByRole('option', { name: '新人试播' }).click();

  // 必须选晚开播（18 点）时段：早开播（11:00 前）不存在任何开播前妆造档位，
  // 2026-09-22 拍板「早开播不放行兜底」→ 推荐档位为空、永远到不了核对提交（见 CONTEXT.md「妆造档位窗口」）
  const target = getBookableWeekdayInfo(18);
  await page.locator('button').filter({ hasText: /^选择日期$/ }).click();
  await page.getByText(target.useNextWeek ? '下一周' : '本周', { exact: true }).click();
  await page.getByRole('button', { name: '下一步：选择周几' }).click();
  const weekdayLabel = WEEKDAY_LABELS[target.weekdayIndex];
  await page.getByRole('button', { name: weekdayLabel, exact: true }).click();
  await page.getByRole('button', { name: '下一步：确认日期' }).click();
  await expect(page.getByText(/^已选 1 个周 · /)).toBeVisible();
  await page.getByRole('button', { name: /^确认预约（1 天）$/ }).dispatchEvent('click');

  await page.locator('button').filter({ hasText: '晚班 (18-22)' }).first().click();
  await expect(page.getByText(/已选 4 小时 · 1 个时段/)).toBeVisible();

  await page.getByPlaceholder('填写新人主播昵称').fill('E2E Makeup Rollback');
  await page.getByRole('button', { name: '下一步：妆造联动' }).click();

  // Step 2：保持联动开启，默认已选化妆间/妆造师/推荐档位
  await page.getByRole('button', { name: '下一步：核对提交' }).click();

  await page.locator('button').filter({ hasText: '提交直播与妆造预约' }).click();

  await expect(page.getByText('妆造档位已被占用，直播与妆造已整体回滚')).toBeVisible({
    timeout: 20 * 1000,
  });
});
