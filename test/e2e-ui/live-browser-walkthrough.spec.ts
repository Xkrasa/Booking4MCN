import { test, expect } from '@playwright/test';
import path from 'path';
import {
  beijingDate,
  fulfill,
  installBookingMocks,
  getBookableWeekdayInfo,
} from './support/mock-backend';

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';
const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const artifactDir = path.join(__dirname, 'artifacts');
const shouldInstallMocks = (process.env.E2E_MODE || 'mock') !== 'live';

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

test('real browser interactive walkthrough: booking -> schedule -> feedback -> mobile -> cleanup', async ({ page }) => {
  // 1. 设置接口 Mock 与页面渲染
  if (shouldInstallMocks) await installBookingMocks(page);

  // 动态数据存储，支持前端增删查改闭环
  let dynamicBookings: Array<{
    id: string;
    roomName: string;
    roomId: string;
    bookingDate: string;
    startHour: number;
    endHour: number;
    streamerNickname: string;
    operatorName: string;
    status: string;
    bookingType: string;
    streamerStatus: string;
    makeupEffectImage?: string;
    onscreenImage?: string;
    attendanceStatus?: string | null;
  }> = [];

  // Mock /api/live-bookings/mine
  if (shouldInstallMocks) await page.route('**/api/live-bookings/mine*', (route) => {
    const filter = new URL(route.request().url()).searchParams.get('status') || 'all';
    const items =
      filter === 'all'
        ? dynamicBookings
        : dynamicBookings.filter((b) => b.status === filter);
    return route.fulfill(fulfill({ items }));
  });

  // Mock POST /api/live-bookings
  if (shouldInstallMocks) await page.route(/\/api\/live-bookings$/, async (route) => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      const newBooking = {
        id: `booking-${Date.now()}`,
        roomName: 'E2E 直播间',
        roomId: data.roomId || 'room-live-a',
        bookingDate: data.bookingDate || beijingDate(),
        startHour: data.startHour ?? 9,
        endHour: data.endHour ?? 12,
        streamerNickname: data.streamerNickname || '真实走查主播_001',
        operatorName: '管理员乙',
        status: 'confirmed',
        bookingType: data.bookingType || 'trial',
        streamerStatus: 'normal',
        attendanceStatus: null,
      };
      dynamicBookings.unshift(newBooking);
      return route.fulfill(
        fulfill({
          status: 'confirmed',
          message: '预约成功',
          bookingId: newBooking.id,
        }),
      );
    }
    return route.fallback();
  });

  // Mock POST /api/live-bookings/batch
  if (shouldInstallMocks) await page.route(/\/api\/live-bookings\/batch$/, async (route) => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      const newBooking = {
        id: `booking-${Date.now()}`,
        roomName: 'E2E 直播间',
        roomId: data.roomId || 'room-live-a',
        bookingDate:
          (data.bookingDates && data.bookingDates[0]) ||
          (data.dates && data.dates[0]) ||
          beijingDate(),
        startHour:
          data.startHour ??
          (data.timeSlots && data.timeSlots[0]?.startHour) ??
          (data.intervals && data.intervals[0]?.startHour) ??
          9,
        endHour:
          data.endHour ??
          (data.timeSlots && data.timeSlots[0]?.endHour) ??
          (data.intervals && data.intervals[0]?.endHour) ??
          12,
        streamerNickname: data.streamerNickname || '真实走查主播_001',
        operatorName: '管理员乙',
        status: 'confirmed',
        bookingType: data.bookingType || 'trial',
        streamerStatus: 'normal',
        attendanceStatus: null,
      };
      dynamicBookings.unshift(newBooking);
      return route.fulfill(
        fulfill({
          total: 1,
          success: 1,
          skipped: 0,
          results: [{ bookingDate: newBooking.bookingDate, status: 'confirmed', message: '预约成功' }],
          skippedDates: [],
        }),
      );
    }
    return route.fallback();
  });

  // Mock POST /api/live-bookings/:id/cancel
  if (shouldInstallMocks) await page.route(/\/api\/live-bookings\/[^/]+\/cancel$/, async (route) => {
    const url = route.request().url();
    const idMatch = url.match(/\/api\/live-bookings\/([^/]+)\/cancel/);
    const id = idMatch ? idMatch[1] : '';
    const b = dynamicBookings.find((item) => item.id === id);
    if (b) {
      b.status = 'cancelled';
    }
    return route.fulfill(fulfill({ message: '预约已成功取消并释放时段' }));
  });

  // Mock /api/admin/schedule/weekly
  if (shouldInstallMocks) await page.route(/\/api\/admin\/schedule\/weekly-range(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const isMakeup = url.searchParams.get('type') === 'makeup';
    let startDate = new Date().toISOString().slice(0, 10);
    const qStart = url.searchParams.get('startDate');
    if (qStart && /^\d{4}-\d{2}-\d{2}$/.test(qStart)) {
      startDate = qStart;
    }
    const baseTime = new Date(`${startDate}T00:00:00Z`).getTime();
    const dates = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(baseTime + i * 86400000);
      return d.toISOString().slice(0, 10);
    });

    const daySchedule = isMakeup
      ? {
          rooms: [{ id: 'artist-1', name: '化妆间1' }],
          timeSlots: [
            {
              label: '第1档 13:00-14:30',
              bookings: [
                {
                  bookingId: 'makeup-001',
                  roomId: 'artist-1',
                  startHour: 11,
                  endHour: 13,
                  streamerNickname: '许诺',
                  associatedStreamer: '真实走查主播_001',
                  status: 'confirmed',
                  bookingType: 'streamer',
                  operatorName: '管理员乙',
                  streamerStatus: 'normal',
                  attendanceStatus: null,
                },
              ],
            },
          ],
        }
      : {
          rooms: [{ id: 'room-live-a', name: 'E2E 直播间' }],
          timeSlots: [
            {
              label: '09:00',
              bookings: dynamicBookings.filter((b) => b.status === 'confirmed'),
            },
          ],
        };

    const dailySchedule: Record<string, typeof daySchedule> = {};
    for (const d of dates) {
      dailySchedule[d] = daySchedule;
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

  // Mock PATCH /api/makeup-bookings/:id/effect
  if (shouldInstallMocks) await page.route(/\/api\/makeup-bookings\/[^/]+\/effect/, async (route) => {
    return route.fulfill(fulfill({ success: true, message: '妆造反馈保存成功' }));
  });

  // 房间下拉是独立端点（与 weekly-range 响应里的 rooms 同源，按 type 分流）
  if (shouldInstallMocks) await page.route('**/api/admin/schedule/rooms*', (route) => {
    const isMakeup =
      new URL(route.request().url()).searchParams.get('type') === 'makeup';
    return route.fulfill(
      fulfill({
        rooms: isMakeup
          ? [{ id: 'artist-1', name: '化妆间1' }]
          : [{ id: 'room-live-a', name: 'E2E 直播间' }],
      }),
    );
  });

  // ==================== 真实操作步骤 1：发起直播预约 ====================
  await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '直播间预约' })).toBeVisible();

  // 选择预约类型为「新人试播」
  await page.locator('[data-slot="select-trigger"]').nth(1).click();
  await page.getByRole('option', { name: '新人试播' }).click();

  // 日期选择向导：23 点档已开始（23:00 后执行）则顺延到明天，保证 23:00-24:00 全天可点
  const target = getBookableWeekdayInfo(23);
  await page.locator('button').filter({ hasText: /^选择日期$/ }).click();
  await page.getByText(target.useNextWeek ? '下一周' : '本周', { exact: true }).click();
  await page.getByRole('button', { name: '下一步：选择周几' }).click();
  const weekdayLabel = WEEKDAY_LABELS[target.weekdayIndex];
  await page.getByRole('button', { name: weekdayLabel, exact: true }).click();
  await page.getByRole('button', { name: '下一步：确认日期' }).click();
  await expect(page.getByText(/^已选 1 个周 · /)).toBeVisible();
  await page.getByRole('button', { name: /^确认预约（1 天）$/ }).dispatchEvent('click');

  // 选择时段：23:00-24:00（目标日期经 getBookableWeekdayInfo(23) 保证未开始，取消按钮可渲染）
  await page.getByRole('button', { name: /^23:00-24:00，状态：/ }).click();

  // 填写主播昵称
  const testNickname = '真实走查主播_001';
  await page.getByPlaceholder('填写新人主播昵称').fill(testNickname);

  // 截图 1：预约表单填写完成状态
  await page.screenshot({
    path: path.join(artifactDir, 'step1_booking_form_filled.png'),
    fullPage: true,
  });

  // 下一步 -> 妆造联动 -> 核对提交
  await page.getByRole('button', { name: '下一步：妆造联动' }).click();
  await page.getByLabel('同时预约妆造档位（与直播一起提交，任一失败自动取消）').uncheck();
  await page.getByRole('button', { name: '下一步：核对提交' }).click();

  // 截图 2：核对提交卡片
  await page.screenshot({
    path: path.join(artifactDir, 'step2_booking_confirm_card.png'),
    fullPage: true,
  });

  // 点击最终提交按钮
  await page.locator('button').filter({ hasText: /^提交预约（1 天 × \d+ 小时）$/ }).click();
  await expect(page.getByText('预约成功 1 项')).toBeVisible({ timeout: 20 * 1000 });

  // 截图 3：提交成功提示
  await page.screenshot({
    path: path.join(artifactDir, 'step3_booking_success_toast.png'),
    fullPage: true,
  });

  // ==================== 真实操作步骤 2：查看「我的预约」列表 ====================
  await page.getByRole('tab', { name: '我的预约' }).click();
  await expect(page.getByText(testNickname)).toBeVisible();

  // 截图 4：我的预约列表
  await page.screenshot({
    path: path.join(artifactDir, 'step4_my_bookings_list.png'),
    fullPage: true,
  });

  // ==================== 真实操作步骤 3：排班总览（桌面端日历） ====================
  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '排班总览' })).toBeVisible();

  // 截图 5：排班日历总览桌面端
  await page.screenshot({
    path: path.join(artifactDir, 'step5_schedule_desktop_overview.png'),
    fullPage: true,
  });

  // ==================== 真实操作步骤 4：妆造日历与考勤反馈 ====================
  await page.goto('admin/schedule?type=makeup', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('化妆间1')).toBeVisible({ timeout: 15 * 1000 });

  // 点击「反馈详情」打开弹窗
  await page.locator('div[data-booking-id]').getByRole('button', { name: '反馈详情' }).first().click();
  await expect(page.getByText('妆造 & 上镜反馈')).toBeVisible();

  // 标记为「严重迟到/违约」
  await page.locator('button').filter({ hasText: '严重迟到/违约' }).click();

  // 截图 6：考勤与反馈弹窗
  await page.screenshot({
    path: path.join(artifactDir, 'step6_makeup_feedback_modal.png'),
    fullPage: true,
  });

  // 点击保存反馈
  await page.getByRole('button', { name: '保存反馈' }).click();
  await expect(page.getByText('妆造反馈保存成功')).toBeVisible({ timeout: 15 * 1000 });

  // ==================== 真实操作步骤 5：移动端视口（iPhone 375x667）实测 ====================
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('admin/schedule?type=makeup', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('+ 传妆造图').first()).toBeVisible({ timeout: 15 * 1000 });

  // 截图 7：移动端分组列表与图片上传入口
  await page.screenshot({
    path: path.join(artifactDir, 'step7_mobile_view_upload_slots.png'),
    fullPage: true,
  });

  // ==================== 真实操作步骤 6：数据清理（删除/取消测试数据） ====================
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: '我的预约' }).click();
  await expect(page.getByText(testNickname)).toBeVisible();

  // 点击预约卡片上的取消按钮
  await page.locator('.divide-y').getByRole('button', { name: '取消', exact: true }).first().click();
  await expect(page.getByText('确认取消该预约？')).toBeVisible();

  // 填写取消原因
  await page.getByPlaceholder('请填写取消原因（必填）').fill('验收测试完毕自动清理测试数据');

  // 截图 8：取消确认弹窗
  await page.screenshot({
    path: path.join(artifactDir, 'step8_cancel_cleanup_modal.png'),
    fullPage: true,
  });

  // 确认取消
  await page.getByRole('button', { name: '确认取消' }).click();
  await expect(page.getByText('预约已成功取消并释放时段')).toBeVisible({ timeout: 15 * 1000 });

  // 截图 9：清理完成状态
  await page.screenshot({
    path: path.join(artifactDir, 'step9_cleaned_up_result.png'),
    fullPage: true,
  });
});
