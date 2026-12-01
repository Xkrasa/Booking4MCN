import { test, expect } from '@playwright/test';
import path from 'path';
import {
  fulfill,
  getBookableWeekdayInfo,
  installBookingMocks,
} from './support/mock-backend';

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const csrfToken = process.env.E2E_CSRF_TOKEN || 'e2e-csrf-token';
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

test('走通下周新人试播与主播预约全流程并验证', async ({ page }) => {
  // 1. 设置接口 Mock 与页面渲染
  if (shouldInstallMocks) await installBookingMocks(page);

  // 动态数据存储，支持前端增删查改闭环
  const dynamicBookings: Array<{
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

  // Mock POST /api/live-bookings/batch
  if (shouldInstallMocks) await page.route(/\/api\/live-bookings\/batch$/, async (route) => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      const newBooking = {
        id: `batch-${Date.now()}`,
        roomName: 'B12-A1 直播间',
        roomId: data.roomId || 'room-live-a',
        bookingDate: data.bookingDates?.[0] || '2026-08-31',
        startHour: data.startHour ?? 9,
        endHour: data.endHour ?? 13,
        streamerNickname: data.streamerNickname || '下周新人主播小甜',
        operatorName: '管理员乙',
        status: 'confirmed',
        bookingType: data.bookingType || 'trial',
        streamerStatus: 'normal',
        attendanceStatus: null,
      };
      dynamicBookings.unshift(newBooking);
      return route.fulfill(
        fulfill({
          success: 1,
          skipped: 0,
          createdIds: [newBooking.id],
          items: [newBooking],
        }),
      );
    }
    return route.fallback();
  });

  // 1. 进入预约页面
  await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '直播间预约' })).toBeVisible();

  // 2. 选择预约类型为「新人试播」
  await page.locator('[data-slot="select-trigger"]').nth(1).click();
  await page.getByRole('option', { name: '新人试播' }).click();

  // 3. 点击日期选择器选择「下一周」（周五 16:00 前未开放则回退本周 + 当天或之后的周几）
  await page.locator('button').filter({ hasText: /^选择日期$/ }).click();

  // 锚定开头：候选周如再加档（如管理员历史周），部分匹配 /下一周/ 会撞成多个元素
  const nextWeekBtn = page.getByRole('button', { name: /^下一周/ });
  const useNextWeek =
    (await nextWeekBtn.isVisible()) && !(await nextWeekBtn.isDisabled());
  const weekdayLabel = useNextWeek
    ? '周一'
    : WEEKDAY_LABELS[getBookableWeekdayInfo(9).weekdayIndex];

  if (useNextWeek) {
    await nextWeekBtn.click();
  } else {
    await page.getByRole('button', { name: /本周/ }).click();
  }

  await page.getByRole('button', { name: '下一步：选择周几' }).click();

  // 选择周几（下一周固定周一；本周回退时选当天或之后的有效周几，保证生成未来日期）
  await page.getByRole('button', { name: weekdayLabel, exact: true }).click();
  await page.getByRole('button', { name: '下一步：确认日期' }).click();

  // 确认日期选择
  const confirmDateBtn = page.getByRole('button', { name: /确认预约/ });
  await confirmDateBtn.click();

  // 4. 勾选时段（09:00 - 13:00，共4小时）
  const morningSlot = page.locator('button').filter({ hasText: '早班 (09-12)' }).first();
  if (await morningSlot.isVisible()) {
    await morningSlot.click();
  } else {
    // 勾选格子
    await page.locator('[data-slot-hour="9"]').click().catch(() => {});
    await page.locator('[data-slot-hour="10"]').click().catch(() => {});
  }

  // 5. 填写新人主播昵称
  const nicknameInput = page.getByPlaceholder('填写新人主播昵称');
  await nicknameInput.fill('下周新人主播小甜');

  // 截图步骤 1：表单填写完成
  await page.screenshot({
    path: path.join(artifactDir, 'next_week_trial_step1_form.png'),
  });

  // 6. 下一步：妆造联动
  await page.getByRole('button', { name: '下一步：妆造联动' }).click();

  // 关闭妆造联动（仅约直播）
  const makeupCheckbox = page.getByLabel('同时预约妆造档位（与直播一起提交，任一失败自动取消）');
  if (await makeupCheckbox.isVisible()) {
    await makeupCheckbox.uncheck();
  }

  // 7. 下一步：核对提交
  await page.getByRole('button', { name: '下一步：核对提交' }).click();
  await expect(page.getByText('下周新人主播小甜')).toBeVisible();

  // 截图步骤 2：确认卡片
  await page.screenshot({
    path: path.join(artifactDir, 'next_week_trial_step2_confirm.png'),
  });

  // 8. 提交预约
  await page.getByRole('button', { name: /提交预约/ }).click();

  // 9. 验证提交成功 Toast
  await expect(page.getByText(/预约成功/)).toBeVisible({ timeout: 10000 });

  // 截图步骤 3：提交成功 Toast
  await page.screenshot({
    path: path.join(artifactDir, 'next_week_trial_step3_success.png'),
  });

  // 10. 切换到「我的预约」Tab，验证记录呈现
  await page.getByRole('tab', { name: '我的预约' }).click();
  await expect(page.getByText('下周新人主播小甜')).toBeVisible();

  // 截图步骤 4：我的预约列表
  await page.screenshot({
    path: path.join(artifactDir, 'next_week_trial_step4_my_bookings.png'),
  });
});
