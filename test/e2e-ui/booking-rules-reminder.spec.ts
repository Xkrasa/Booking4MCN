import { test, expect, type Page } from '@playwright/test';
import {
  getBookableWeekdayInfo,
  installBookingMocks,
  installIdentityMocks,
} from './support/mock-backend';

/**
 * 预约规则提醒（#1+#11，2026-09-30 拍板：规则不进页面，提交时弹窗、可关闭）。
 *
 * 覆盖的外部可见不变量：
 *   1. 首次提交弹出规则提醒；点「取消」不发请求、表单保留；
 *      勾选「下次不再提醒」并继续 → 提交成功，且第二次提交不再弹；
 *   2. 调试预约页不再有常驻规则卡（原 BreachRulesCard 已移除，内容收编进弹窗）。
 *
 * 本卷**不预置**「下次不再提醒」——installBookingMocks 传 rulesReminder: false。
 */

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

/** 走完直播预约向导到「核对提交」页并点击提交（新人试播、早班 09-12、不联动） */
async function runLiveWizardAndSubmit(page: Page, nickname: string) {
  await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '直播间预约' })).toBeVisible();
  // 与 smoke-booking 同款等待：让房间数据先落定，避免下拉随布局位移「不稳定」
  await expect(page.getByText('预约类型', { exact: true })).toBeVisible();

  await page.locator('[data-slot="select-trigger"]').nth(1).click();
  await page.getByRole('option', { name: '新人试播' }).click();

  const target = getBookableWeekdayInfo(9);
  await page.locator('button').filter({ hasText: /^选择日期$/ }).click();
  await page.getByText(target.useNextWeek ? '下一周' : '本周', { exact: true }).click();
  await page.getByRole('button', { name: '下一步：选择周几' }).click();
  await page
    .getByRole('button', { name: WEEKDAY_LABELS[target.weekdayIndex], exact: true })
    .click();
  await page.getByRole('button', { name: '下一步：确认日期' }).click();
  await page.getByRole('button', { name: /^确认预约（1 天）$/ }).dispatchEvent('click');

  await page.locator('button').filter({ hasText: '早班 (09-12)' }).first().click();
  await page.getByPlaceholder('填写新人主播昵称').fill(nickname);
  await page.getByRole('button', { name: '下一步：妆造联动' }).click();
  await page
    .getByLabel('同时预约妆造档位（与直播一起提交，任一失败自动取消）')
    .uncheck();
  await page.getByRole('button', { name: '下一步：核对提交' }).click();

  await page.locator('button').filter({ hasText: '提交预约（1 天 × 3 小时）' }).click();
}

test('提交直播预约：先弹规则提醒，取消不发请求；勾选不再提醒后继续，第二次不再弹', async ({ page }) => {
  await installBookingMocks(page, { rulesReminder: false });

  await runLiveWizardAndSubmit(page, 'E2E Rules Streamer');

  // 首次提交 → 弹出规则提醒
  await expect(page.getByText('预约规则提醒')).toBeVisible();
  await expect(page.getByText('封禁（自然月阶梯）')).toBeVisible();

  // 点「取消」：弹窗关闭、不发请求、停在核对页
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByText('预约规则提醒')).not.toBeVisible();
  await expect(page.getByText('预约成功 1 项')).toHaveCount(0);
  await expect(
    page.locator('button').filter({ hasText: '提交预约（1 天 × 3 小时）' }),
  ).toBeVisible();

  // 再次提交 → 勾选「下次不再提醒」→ 继续预约 → 成功
  await page.locator('button').filter({ hasText: '提交预约（1 天 × 3 小时）' }).click();
  await expect(page.getByText('预约规则提醒')).toBeVisible();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: '我知道了，继续预约' }).click();
  await expect(page.getByText('预约成功 1 项')).toBeVisible({ timeout: 20 * 1000 });

  // 第二次完整提交 → 不再弹出规则提醒
  await runLiveWizardAndSubmit(page, 'E2E Rules Streamer 2');
  await expect(page.getByText('预约规则提醒')).toHaveCount(0);
  await expect(page.getByText('预约成功 1 项')).toBeVisible({ timeout: 20 * 1000 });
});

test('调试预约页不再常驻规则卡（内容收编进提交时弹窗）', async ({ page }) => {
  await installBookingMocks(page);
  await installIdentityMocks(page, {
    userId: '1000000000000012',
    name: '运营乙',
    roles: ['operator'],
    permissions: [
      'live_booking.create',
      'makeup_booking.create',
      'debug_booking.create',
      'schedule.read',
      'schedule.feedback',
    ],
  });

  await page.goto('debug-booking', { waitUntil: 'domcontentloaded' });
  // 页面正常渲染（运营可见创建页签），但原 BreachRulesCard 的内容不再常驻
  await expect(page.getByRole('heading', { name: '调试预约' })).toBeVisible();
  await expect(page.getByText('违约规则与惩罚')).toHaveCount(0);
  await expect(page.getByText('爽约判定')).toHaveCount(0);
});
