/**
 * 创建向导「加载失败可见性」走查。
 *
 * 断言外部行为：数据加载失败时用户能看到错误横幅、档位选择被暂停（不再渲染
 * 「可约」假空闲）、点重试可恢复。mock 层在 installBookingMocks 之后注册同路径
 * 的失败路由（Playwright 后注册者优先），其余请求 route.fallback() 落回基础 mock。
 */
import { test, expect } from '@playwright/test';
import { fulfill, installBookingMocks } from './support/mock-backend';
import { fillBookingForm } from './support/booking-flow';

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';

const serverError = {
  status: 500,
  contentType: 'application/json',
  body: JSON.stringify({ message: 'mock failure (e2e)' }),
};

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

test('makeup: 档位状态接口 500 → 错误横幅 + 暂停档位选择，重试后恢复', async ({ page }) => {
  if ((process.env.E2E_MODE || 'mock') !== 'live') {
    await installBookingMocks(page);
    await page.route(/\/api\/makeup-bookings(\?.*)?$/, (route) => {
      const url = route.request().url();
      if (url.includes('/mine') || url.includes('-check')) {
        return route.fallback();
      }
      if (route.request().method() === 'GET') {
        return route.fulfill(serverError);
      }
      return route.fallback();
    });
  }

  await page.goto('makeup-booking', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '妆造师预约' })).toBeVisible();
  await expect(page.getByText('档位占用状态加载失败')).toBeVisible({ timeout: 15 * 1000 });
  // 假空闲防线：错误态下不渲染任何「可约」档位
  await expect(page.getByText('可约', { exact: true })).toHaveCount(0);

  // 重试：移除失败路由，回落到基础 mock（正常档位数据）
  await page.unroute(/\/api\/makeup-bookings(\?.*)?$/);
  await page.getByRole('button', { name: '重试' }).first().click();
  await expect(page.getByText('档位占用状态加载失败')).toBeHidden({ timeout: 15 * 1000 });
  await expect(page.getByText('可约', { exact: true }).first()).toBeVisible();
});

test('live: 名下主播接口 500 → 顶部降级横幅，重试后恢复', async ({ page }) => {
  if ((process.env.E2E_MODE || 'mock') !== 'live') {
    await installBookingMocks(page);
    await page.route('**/api/external-streamers', (route) => route.fulfill(serverError));
  }

  await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '直播间预约' })).toBeVisible();
  await expect(page.getByText('名下主播列表加载失败')).toBeVisible({ timeout: 15 * 1000 });

  await page.unroute('**/api/external-streamers');
  await page.getByRole('button', { name: '重试' }).first().click();
  await expect(page.getByText('名下主播列表加载失败')).toBeHidden({ timeout: 15 * 1000 });
});

test('live: 提交接口 500 → toast 错误文案可见（服务端领域文案优先）', async ({ page }) => {
  if ((process.env.E2E_MODE || 'mock') !== 'live') {
    await installBookingMocks(page);
    await page.route(/\/api\/live-bookings\/batch/, (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill(serverError);
      }
      return route.fallback();
    });
  }

  await fillBookingForm(page, 'E2E Fail Streamer');
  await page.locator('button').filter({ hasText: /提交预约/ }).click();
  await expect(page.getByText('mock failure (e2e)')).toBeVisible({ timeout: 15 * 1000 });
});
