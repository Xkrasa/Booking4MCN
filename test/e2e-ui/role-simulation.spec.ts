import { test, expect } from '@playwright/test';
import {
  getBookableWeekdayInfo,
  installBookingMocks,
  installIdentityMocks,
} from './support/mock-backend';

/**
 * 角色视角模拟（管理员）：进入其他角色的权限下查看效果（需求：管理员权限）。
 *
 * 覆盖两条外部可见的不变量：
 *   1. 切换视角后界面按被模拟角色渲染（管理入口收紧）、模拟横幅常驻、退出后恢复；
 *   2. 模拟态下**写操作在请求层被阻止**（不发请求、不出数据），预演入口一并隐藏
 *      ——「以运营身份预演」是真实管理员才可用的能力，与模拟态互斥。
 *
 * 数据链路说明：模拟只改**界面渲染**（角色判定收口在 `useMyRoles`），
 * 读请求仍按真实身份返回，这不属于本卷的断言范围。
 */

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

test('切到「分公司查看者」：管理入口收紧、横幅常驻、退出模拟后恢复', async ({ page }) => {
  await installBookingMocks(page);
  await installIdentityMocks(page);

  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  // 管理员基线：数据与系统管理 Tab 可见
  await expect(page.getByRole('tab', { name: '数据与系统管理' })).toBeVisible({
    timeout: 30 * 1000,
  });

  await page.getByRole('button', { name: '切换角色视角' }).click();
  await page.getByRole('menuitem', { name: '分公司查看者' }).click();

  // 横幅常驻 + 管理入口收起（与原「流程 5：权限防御」同口径）
  await expect(page.getByText(/正在以「分公司查看者」视角预览/)).toBeVisible();
  await expect(page.getByRole('tab', { name: '数据与系统管理' })).not.toBeVisible();
  // 查看者导航只剩「排班总览」
  await expect(page.getByRole('link', { name: '直播间预约' })).not.toBeVisible();
  await expect(page.getByRole('link', { name: '排班总览' })).toBeVisible();

  // 退出模拟 → 恢复真实管理员视图
  await page.getByRole('button', { name: '退出模拟' }).click();
  await expect(page.getByText(/正在以「分公司查看者」视角预览/)).not.toBeVisible();
  await expect(page.getByRole('tab', { name: '数据与系统管理' })).toBeVisible();
});

test('模拟「运营」视角：预演入口隐藏、提交写操作被请求层阻止', async ({ page }) => {
  await installBookingMocks(page);
  await installIdentityMocks(page);

  // 监听写请求：模拟态下这些请求不应发出
  const writeRequests: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/live-bookings')) {
      writeRequests.push(request.url());
    }
  });

  await page.goto('admin/schedule', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '切换角色视角' }).click();
  await page.getByRole('menuitem', { name: '运营' }).click();
  await expect(page.getByText(/正在以「运营」视角预览/)).toBeVisible();

  // 走一遍直播预约表单（GET 正常放行），到核对页
  await page.getByRole('link', { name: '直播间预约' }).click();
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
  await page.getByPlaceholder('填写新人主播昵称').fill('E2E Simulation Streamer');
  await page.getByRole('button', { name: '下一步：妆造联动' }).click();
  await page
    .getByLabel('同时预约妆造档位（与直播一起提交，任一失败自动取消）')
    .uncheck();
  await page.getByRole('button', { name: '下一步：核对提交' }).click();

  // 模拟态下预演入口隐藏（预演与模拟互斥）
  await expect(page.getByRole('button', { name: '以运营身份预演' })).toHaveCount(0);

  // 提交 → 被请求层阻止：出现明确提示，且没有发出任何写请求
  await page.locator('button').filter({ hasText: '提交预约（1 天 × 3 小时）' }).click();
  await expect(page.getByText(/模拟视角下不可执行写操作/)).toBeVisible();
  await expect(page.getByText('预约成功 1 项')).toHaveCount(0);
  expect(writeRequests).toHaveLength(0);
});
