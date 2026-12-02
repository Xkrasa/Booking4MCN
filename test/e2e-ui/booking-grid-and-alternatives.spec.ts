import { expect, test } from '@playwright/test';
import {
  fulfill,
  getBookableWeekdayInfo,
  installBookingMocks,
} from './support/mock-backend';

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

test.describe('Batch 3 · 时段网格折叠 + 冲突替代房 + 右侧快捷提交', () => {
  test('凌晨默认折叠可展开；冲突时段在右侧凭条推荐空闲替代房并可一键切换保留时段', async ({
    page,
  }) => {
    await installBookingMocks(page);

    await page.route('**/api/live-rooms', (route) =>
      route.fulfill(
        fulfill({
          items: [
            { id: 'room-live-a', name: 'E2E 直播间', floor: '3F' },
            { id: 'room-live-alt', name: '备选空闲直播间B', floor: '4F' },
          ],
        }),
      ),
    );

    await page.route(/\/api\/live-bookings\/room-availability(?:\?.*)?$/, (route) => {
      const url = new URL(route.request().url());
      return route.fulfill(
        fulfill({
          date: url.searchParams.get('date') || '2026-12-10',
          hours: [9, 10, 11],
          items: [
            {
              roomId: 'room-live-alt',
              roomName: '备选空闲直播间B',
              floor: '4F',
              status: 'free',
              freeHours: [9, 10, 11],
              conflictHours: [],
              maintenanceHours: [],
              summary: '全部空闲',
            },
            {
              roomId: 'room-live-a',
              roomName: 'E2E 直播间',
              floor: '3F',
              status: 'busy',
              freeHours: [],
              conflictHours: [9, 10, 11],
              maintenanceHours: [],
              summary: '已被预约占用',
            },
          ],
        }),
      );
    });

    await page.route(/\/api\/live-bookings(?:\?.*)?$/, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/api/live-bookings') return route.fallback();
      const roomId = url.searchParams.get('roomId');
      const date = url.searchParams.get('date') || '2026-12-10';
      if (roomId === 'room-live-a') {
        return route.fulfill(
          fulfill({
            items: [
              {
                id: 'bk-occupied',
                bookingDate: date,
                startHour: 9,
                endHour: 12,
                streamerNickname: '占档主播',
                status: 'confirmed',
                bookingType: 'streamer',
                compositeScore: 60,
              },
            ],
          }),
        );
      }
      return route.fulfill(fulfill({ items: [] }));
    });

    await page.goto('/streamer-booking', { waitUntil: 'domcontentloaded' });

    // 选择日期（本周/下一周明天早班时段）
    const target = getBookableWeekdayInfo(9);
    await page.locator('button').filter({ hasText: /^选择日期$/ }).click();
    await page.getByText(target.useNextWeek ? '下一周' : '本周', { exact: true }).click();
    await page.getByRole('button', { name: '下一步：选择周几' }).click();
    await page
      .getByRole('button', { name: WEEKDAY_LABELS[target.weekdayIndex], exact: true })
      .click();
    await page.getByRole('button', { name: '下一步：确认日期' }).click();
    await page.getByRole('button', { name: /^确认预约（1 天）$/ }).dispatchEvent('click');

    // 凌晨默认折叠，点击可展开 02:00-03:00
    const earlyToggle = page.getByRole('button', { name: /凌晨时段 00:00–08:00/ });
    await expect(earlyToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('02:00-03:00')).toHaveCount(0);
    await earlyToggle.click();
    await expect(earlyToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('02:00-03:00')).toBeVisible();

    // 选择 E2E 直播间已占的早班 09-12，触发右侧替代房推荐
    await page.getByRole('button', { name: '快速选择早班时段：09点至12点' }).click();
    await expect(page.getByText('同日同时段完全空闲的替代直播间：')).toBeVisible();

    const switchAltBtn = page.getByRole('button', { name: /切换至 备选空闲直播间B/ });
    await expect(switchAltBtn).toBeVisible();
    await switchAltBtn.click();

    // 切房后自动保留早班 3 小时且右侧凭条变为「空闲可约」
    await expect(page.getByText('已选 3 小时 · 1 个时段')).toBeVisible();
    const summaryAside = page.getByRole('complementary', { name: '预约实时摘要' });
    await expect(summaryAside.getByText('备选空闲直播间B')).toBeVisible();
    await expect(summaryAside.getByText('空闲可约')).toBeVisible();

    // 切到新人试播填昵称后可直接点右侧「直接提交直播预约（不约妆造）」走 /batch 接口
    await page.locator('[data-slot="select-trigger"]').nth(1).click();
    await page.getByRole('option', { name: '新人试播' }).click();
    await page.getByPlaceholder('填写新人主播昵称').fill('双栏直交测试');

    const batchReq = page.waitForRequest(
      (req) => req.url().includes('/api/live-bookings/batch') && req.method() === 'POST',
    );
    await summaryAside
      .getByRole('button', { name: '直接提交直播预约（不约妆造）' })
      .click();
    const req = await batchReq;
    expect(req.postDataJSON()).toMatchObject({
      roomId: 'room-live-alt',
      streamerNickname: '双栏直交测试',
      startHour: 9,
      endHour: 12,
    });
  });

  test('凌晨时段存在占用时自动展开（防漏看跨午夜延伸段）', async ({ page }) => {
    await installBookingMocks(page);

    await page.route(/\/api\/live-bookings(?:\?.*)?$/, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/api/live-bookings') return route.fallback();
      const date = url.searchParams.get('date') || '2026-12-10';
      return route.fulfill(
        fulfill({
          items: [
            {
              id: 'bk-early',
              bookingDate: date,
              startHour: 1,
              endHour: 3,
              streamerNickname: '凌晨主播',
              status: 'confirmed',
              bookingType: 'streamer',
              compositeScore: 70,
            },
          ],
        }),
      );
    });

    await page.goto('/streamer-booking', { waitUntil: 'domcontentloaded' });

    const target = getBookableWeekdayInfo(9);
    await page.locator('button').filter({ hasText: /^选择日期$/ }).click();
    await page.getByText(target.useNextWeek ? '下一周' : '本周', { exact: true }).click();
    await page.getByRole('button', { name: '下一步：选择周几' }).click();
    await page
      .getByRole('button', { name: WEEKDAY_LABELS[target.weekdayIndex], exact: true })
      .click();
    await page.getByRole('button', { name: '下一步：确认日期' }).click();
    await page.getByRole('button', { name: /^确认预约（1 天）$/ }).dispatchEvent('click');

    const earlyToggle = page.getByRole('button', { name: /凌晨时段 00:00–08:00/ });
    await expect(earlyToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('凌晨主播').first()).toBeVisible();
  });
});
