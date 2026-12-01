import { expect, type Page } from '@playwright/test';
import { getBookableWeekdayInfo } from './mock-backend';

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 走完预约向导到「核对提交」步骤（不点提交按钮） */
export async function fillBookingForm(page: Page, nickname: string) {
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

  await page.getByPlaceholder('填写新人主播昵称').fill(nickname);
  await page.getByRole('button', { name: '下一步：妆造联动' }).click();
  await page
    .getByLabel('同时预约妆造档位（与直播一起提交，任一失败自动取消）')
    .uncheck();
  await page.getByRole('button', { name: '下一步：核对提交' }).click();
}
