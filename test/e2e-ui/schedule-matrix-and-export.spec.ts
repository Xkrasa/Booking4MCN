import { expect, test } from '@playwright/test';
import { beijingDate, fulfill, installBookingMocks } from './support/mock-backend';

test.describe('Batch 2 · 全房日矩阵与导出能力', () => {
  test('切到全房日矩阵展示多房间跨列合并，且遵守 ADR-0023 房间权限并支持直约预填', async ({
    page,
  }) => {
    await installBookingMocks(page);

    const today = beijingDate();
    const tomorrow = beijingDate(new Date(Date.now() + 86400000));

    // 用户仅被授权预约 room-live-a，room-live-b 在全量排班里可见但不可约（ADR-0023）
    await page.route('**/api/live-rooms', (route) =>
      route.fulfill(
        fulfill({
          items: [{ id: 'room-live-a', name: '可约直播间A', floor: '3F' }],
        }),
      ),
    );

    await page.route(/\/api\/admin\/schedule(?:\?.*)?$/, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/admin/schedule/rooms') {
        return route.fulfill(
          fulfill({
            rooms: [
              { id: 'room-live-a', name: '可约直播间A' },
              { id: 'room-live-b', name: '受限直播间B' },
            ],
          }),
        );
      }
      if (url.pathname === '/api/admin/schedule') {
        const dateParam = url.searchParams.get('date') || today;
        const timeSlots = Array.from({ length: 24 }, (_, hour) => {
          const bookings =
            hour === 10 || hour === 11
              ? [
                  {
                    roomId: 'room-live-a',
                    bookingId: 'bk-matrix-1',
                    streamerNickname: '矩阵连续主播',
                    operatorName: '管理员乙',
                    compositeScore: 88,
                    monthlyRevenue: null,
                    status: 'confirmed',
                    startHour: 10,
                    endHour: 12,
                  },
                ]
              : [];
          return {
            label: `${String(hour).padStart(2, '0')}:00`,
            bookings,
          };
        });
        return route.fulfill(
          fulfill({
            date: dateParam,
            rooms: [
              { id: 'room-live-a', name: '可约直播间A' },
              { id: 'room-live-b', name: '受限直播间B' },
            ],
            timeSlots,
          }),
        );
      }
      return route.fallback();
    });

    await page.route(/\/api\/live-bookings(?:\?.*)?$/, (route) =>
      route.fulfill(fulfill({ items: [] })),
    );

    await page.goto(`/admin/schedule?view=matrix&date=${tomorrow}`, {
      waitUntil: 'domcontentloaded',
    });

    await expect(page.getByText('可约直播间A', { exact: true })).toBeVisible();
    await expect(page.getByText('受限直播间B', { exact: true })).toBeVisible();

    // 连续两小时同一 bookingId 合并成单个色块
    const mergedBlock = page.locator('[data-booking-id="bk-matrix-1"]');
    await expect(mergedBlock).toHaveCount(1);
    await expect(mergedBlock).toContainText('矩阵连续主播');
    await expect(mergedBlock.locator('..')).toHaveAttribute('colspan', '2');

    // 受限房间无点击预约权限
    const forbiddenCells = page.locator('[data-matrix-forbidden="true"]');
    expect(await forbiddenCells.count()).toBeGreaterThan(0);

    // 点击可约房间 19:00 空白格并点击直约跳转
    const cell19 = page.locator('[data-matrix-room-id="room-live-a"][data-matrix-col="19"]');
    await cell19.dispatchEvent('pointerdown', { button: 0 });
    await page.dispatchEvent('body', 'pointerup');

    const goBtn = page.getByRole('button', { name: /去预约 可约直播间A/ });
    await expect(goBtn).toBeVisible();
    await goBtn.click();

    await expect(page).toHaveURL(/\/streamer-booking/);
    await expect(page.getByText(/已选 1 小时/)).toBeVisible();
  });

  test('我的预约中已确认记录提供「导出日历」入口', async ({ page }) => {
    await installBookingMocks(page);

    await page.goto('/streamer-booking?tab=mine', {
      waitUntil: 'domcontentloaded',
    });

    await expect(page.getByText('E2E 直播间', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '导出日历' })).toBeVisible();
  });
});
