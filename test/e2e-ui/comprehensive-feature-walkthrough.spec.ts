import { test, expect } from '@playwright/test';
import path from 'path';
import {
  fulfill,
  installBookingMocks,
  beijingDate,
} from './support/mock-backend';

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';
const artifactDir = path.join(__dirname, 'artifacts');
const shouldInstallMocks = (process.env.E2E_MODE || 'mock') !== 'live';

function weeklyDatesFromRoute(route: { request: () => { url: () => string } }): string[] {
  let start = beijingDate();
  try {
    const qStart = new URL(route.request().url()).searchParams.get('startDate');
    if (qStart && /^\d{4}-\d{2}-\d{2}$/.test(qStart)) start = qStart;
  } catch {}
  const base = new Date(`${start}T00:00:00Z`).getTime();
  return Array.from(
    { length: 7 },
    (_, i: number) => new Date(base + i * 86400000).toISOString().slice(0, 10),
  );
}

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

test('场景 A & B: 管理员排班总览与考勤状态调整', async ({ page }) => {
  if (shouldInstallMocks) await installBookingMocks(page);

  const mockDailyData = {
    rooms: [{ id: 'room-1', name: 'B12-A1 直播间' }],
    timeSlots: [
      {
        label: '14:00',
        bookings: [
          {
            bookingId: 'booking-admin-demo-1',
            roomId: 'room-1',
            startHour: 14,
            endHour: 18,
            streamerNickname: '主播庚',
            operatorName: '钱二',
            status: 'confirmed',
            bookingType: 'streamer',
            streamerStatus: 'breach',
            attendanceStatus: 'breach',
          },
        ],
      },
    ],
  };

  if (shouldInstallMocks) await page.route(/\/api\/admin\/schedule\/weekly-range(\?.*)?$/, (route) => {
    const dates = weeklyDatesFromRoute(route);
    const dailySchedule: Record<string, typeof mockDailyData> = {};
    for (const d of dates) {
      dailySchedule[d] = mockDailyData;
    }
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

  if (shouldInstallMocks) await page.route(/\/api\/admin\/schedule(\?.*)?$/, (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill(fulfill(mockDailyData));
    }
    return route.fulfill(fulfill({ items: [] }));
  });

  // 房间下拉是独立端点：漏 mock 就拿不到本场景的房间，网格会空
  if (shouldInstallMocks) await page.route('**/api/admin/schedule/rooms*', (route) =>
    route.fulfill(fulfill({ rooms: mockDailyData.rooms })),
  );

  // Mock PATCH /api/live-attendance/:bookingId
  if (shouldInstallMocks) await page.route(/\/api\/live-attendance\/[^/]+$/, async (route) => {
    if (route.request().method() === 'PATCH') {
      return route.fulfill(
        fulfill({
          success: true,
          message: '考勤状态已成功更新',
          verdict: 'on_time',
        }),
      );
    }
    return route.fallback();
  });

  // Mock PATCH /api/admin/schedule/bookings/:bookingId
  if (shouldInstallMocks) await page.route(/\/api\/admin\/schedule(\/bookings)?\/[^/]+$/, async (route) => {
    if (route.request().method() === 'PATCH') {
      return route.fulfill(
        fulfill({
          success: true,
          message: '排班已更新',
        }),
      );
    }
    return route.fallback();
  });

  // 1. 打开排班总览页
  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '排班总览' })).toBeVisible();
  await expect(page.getByTitle('主播庚').first()).toBeVisible({ timeout: 15000 });

  // 截图场景 1：排班总览网格桌面端
  await page.screenshot({
    path: path.join(artifactDir, 'feature_test_step1_schedule_grid.png'),
  });

  // 2. 点击进入某场异常考勤卡片的编辑按钮，打开编辑排班弹窗
  await page.getByRole('button', { name: '编辑排班' }).first().click();

  // 验证编辑弹窗展示考勤状态调整
  await expect(page.getByText('编辑排班', { exact: true })).toBeVisible();
  await expect(page.getByText('主播考勤履约状态调整')).toBeVisible();

  // 截图场景 2：编辑排班弹窗与考勤状态调整下拉框
  await page.screenshot({
    path: path.join(artifactDir, 'feature_test_step2_edit_modal.png'),
  });

  // 3. 将考勤调整为「正常履约 / 守约」
  const attendanceTrigger = page.locator('[data-slot="select-trigger"]').filter({ hasText: /保持现有判定|选择考勤状态|违约/ }).first();
  if (await attendanceTrigger.isVisible()) {
    await attendanceTrigger.click();
    const onTimeOption = page.getByRole('option', { name: /准时到岗/ }).first();
    if (await onTimeOption.isVisible()) {
      await onTimeOption.click();
    }
  }

  // 4. 保存排班与考勤（#12：保存需经二次确认）
  await page.getByRole('button', { name: '保存修改' }).click({ force: true });
  await page.getByRole('button', { name: '确认保存' }).click({ force: true });

  // 验证保存成功 Toast
  await expect(page.getByText(/排班已更新|成功/)).toBeVisible({ timeout: 5000 });

  // 截图场景 3：考勤修正保存成功
  await page.screenshot({
    path: path.join(artifactDir, 'feature_test_step3_attendance_updated.png'),
  });
});

test('场景 C: 妆造师预约发起与排班反馈', async ({ page }) => {
  if (shouldInstallMocks) await installBookingMocks(page);

  const mockMakeupDay = {
    rooms: [{ id: 'artist-1', name: '化妆间1' }],
    timeSlots: [
      {
        label: '第1档 13:00-14:30',
        bookings: [
          {
            bookingId: 'makeup-booking-1',
            roomId: 'artist-1',
            startHour: 11,
            endHour: 13,
            streamerNickname: '许诺',
            associatedStreamer: '主播庚',
            status: 'confirmed',
            bookingType: 'streamer',
            operatorName: '运营李四',
            streamerStatus: 'normal',
            attendanceStatus: null,
          },
        ],
      },
    ],
  };

  if (shouldInstallMocks) await page.route(/\/api\/admin\/schedule\/weekly-range(\?.*)?$/, (route) => {
    const dates = weeklyDatesFromRoute(route);
    const dailySchedule: Record<string, typeof mockMakeupDay> = {};
    for (const d of dates) {
      dailySchedule[d] = mockMakeupDay;
    }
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

  if (shouldInstallMocks) await page.route(/\/api\/admin\/schedule(\?.*)?$/, (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill(fulfill(mockMakeupDay));
    }
    return route.fulfill(fulfill({ items: [] }));
  });

  // 房间下拉是独立端点：漏 mock 就拿不到 artist-1，网格会空
  if (shouldInstallMocks) await page.route('**/api/admin/schedule/rooms*', (route) =>
    route.fulfill(fulfill({ rooms: mockMakeupDay.rooms })),
  );

  // 打开妆造师排班反馈
  await page.goto('admin/schedule?type=makeup', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '排班总览' })).toBeVisible();
  await expect(page.locator('div[data-booking-id="makeup-booking-1"]').getByText(/主播庚/).first()).toBeVisible({ timeout: 15000 });

  // 截图场景 4：妆造师排班总览
  await page.screenshot({
    path: path.join(artifactDir, 'feature_test_step4_makeup_booking.png'),
  });

  // 点击反馈详情
  await page.locator('div[data-booking-id="makeup-booking-1"]').getByRole('button', { name: '反馈详情' }).first().click();
  await expect(page.getByText('妆造 & 上镜反馈')).toBeVisible();
});

test('场景 D: 移动端适配与高密度卡片体验', async ({ page }) => {
  if (shouldInstallMocks) await installBookingMocks(page);

  const mockDailyData = {
    rooms: [{ id: 'room-1', name: 'B12-A1 直播间' }],
    timeSlots: [
      {
        label: '14:00',
        bookings: [
          {
            bookingId: 'booking-admin-demo-1',
            roomId: 'room-1',
            startHour: 14,
            endHour: 18,
            streamerNickname: '主播庚',
            operatorName: '钱二',
            status: 'confirmed',
            bookingType: 'streamer',
            streamerStatus: 'normal',
            attendanceStatus: 'on_time',
          },
        ],
      },
    ],
  };

  if (shouldInstallMocks) await page.route(/\/api\/admin\/schedule\/weekly-range(\?.*)?$/, (route) => {
    const dates = weeklyDatesFromRoute(route);
    const dailySchedule: Record<string, typeof mockDailyData> = {};
    for (const d of dates) {
      dailySchedule[d] = mockDailyData;
    }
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

  if (shouldInstallMocks) await page.route(/\/api\/admin\/schedule(\?.*)?$/, (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill(fulfill(mockDailyData));
    }
    return route.fulfill(fulfill({ items: [] }));
  });

  // 房间下拉是独立端点：漏 mock 就拿不到本场景的房间，网格会空
  if (shouldInstallMocks) await page.route('**/api/admin/schedule/rooms*', (route) =>
    route.fulfill(fulfill({ rooms: mockDailyData.rooms })),
  );

  // 设置移动端 iPhone 14 视口 (390 x 844)
  await page.setViewportSize({ width: 390, height: 844 });

  // 打开排班总览
  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '排班总览' })).toBeVisible();
  await expect(page.getByText('主播庚').first()).toBeVisible({ timeout: 15000 });

  // 截图场景 5：移动端排班卡片高密度视觉
  await page.screenshot({
    path: path.join(artifactDir, 'feature_test_step5_mobile_schedule.png'),
  });
});
