import { test, expect } from '@playwright/test';
import { fulfill, installBookingMocks } from './support/mock-backend';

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

test('admin can edit a schedule booking status', async ({ page }) => {
  let patchBody: Record<string, unknown> | null = null;
  if ((process.env.E2E_MODE || 'mock') !== 'live') {
    await installBookingMocks(page);
    // 保存编辑（捕获请求体：端到端钉住「改已取消」时取消原因已随保存提交）
    await page.route(/\/api\/admin\/schedule\/[^/]+/, (route) => {
      if (route.request().method() === 'PATCH') {
        patchBody = route.request().postDataJSON();
        return route.fulfill(fulfill({ message: '排班已更新' }));
      }
      return route.fulfill(fulfill({ items: [] }));
    });
    // 房间下拉是独立端点（与下面的周排班响应同源）。
    // 必须注册在 PATCH 路由**之后**：`/schedule/[^/]+` 也会匹配 /schedule/rooms，
    // Playwright 后注册者优先，放前面会被它吞掉。
    await page.route('**/api/admin/schedule/rooms*', (route) =>
      route.fulfill(fulfill({ rooms: [{ id: 'room-1', name: 'E2E 直播间' }] })),
    );
    // 排班总览周数据（格子平铺到请求周的 7 天）；同样注册在 PATCH 之后
    const mockAdminDay = {
      rooms: [{ id: 'room-1', name: 'E2E 直播间' }],
      timeSlots: [
        {
          label: '09:00',
          bookings: [
            {
              bookingId: 'booking-1',
              roomId: 'room-1',
              startHour: 9,
              endHour: 12,
              streamerNickname: 'E2E Admin Streamer',
              status: 'confirmed',
              bookingType: 'trial',
              operatorName: '管理员乙',
            },
          ],
        },
      ],
    };
    await page.route(/\/api\/admin\/schedule\/weekly-range(\?.*)?$/, (route) => {
      let start = new Date().toISOString().slice(0, 10);
      try {
        const qStart = new URL(route.request().url()).searchParams.get('startDate');
        if (qStart && /^\d{4}-\d{2}-\d{2}$/.test(qStart)) start = qStart;
      } catch {}
      const base = new Date(`${start}T00:00:00Z`).getTime();
      const dates = Array.from(
        { length: 7 },
        (_, i: number) => new Date(base + i * 86400000).toISOString().slice(0, 10),
      );
      const dailySchedule: Record<string, typeof mockAdminDay> = {};
      for (const d of dates) dailySchedule[d] = mockAdminDay;
      return route.fulfill(
        fulfill({
          startDate: dates[0],
          dates,
          dailySchedule,
          maintenanceByDate: {},
          degraded: { metrics: false, maintenance: false },
        }),
      );
    });
  }

  await page.goto('admin/schedule');
  await expect(page.getByRole('heading', { name: '排班总览' })).toBeVisible();
  await expect(page.getByTitle('E2E Admin Streamer').first()).toBeVisible({ timeout: 20 * 1000 });

  // 打开编辑弹窗
  await page.getByRole('button', { name: '编辑排班' }).first().click();
  await expect(page.getByText('编辑排班', { exact: true })).toBeVisible();

  // 修改状态为「已取消」（编辑弹窗第 3 个 select：开始/结束/状态）
  await page.locator('[data-slot="select-trigger"]').nth(2).click();
  await page.getByRole('option', { name: '已取消' }).click();

  // 回归点：修复前前端不传取消原因、服务端对经改时段取消强制校验必回 400——
  // 选「已取消」后必须出现必填的原因输入框，且保存时随请求体提交。
  const cancelReasonInput = page.getByPlaceholder(
    '填写取消原因（经改时段取消必填）',
  );
  await expect(cancelReasonInput).toBeVisible();
  await cancelReasonInput.fill('E2E：运营误排，管理员改时段取消');

  await page.getByRole('button', { name: '保存修改' }).click();
  // #12：保存需经二次确认（取消类变更在确认弹窗中以危险色强调）
  await page.getByRole('button', { name: '确认保存' }).click();
  await expect(page.getByText('排班已更新')).toBeVisible({ timeout: 20 * 1000 });

  expect(patchBody).toMatchObject({
    status: 'cancelled',
    cancelReason: 'E2E：运营误排，管理员改时段取消',
  });
});
