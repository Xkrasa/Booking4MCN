import { expect, test } from '@playwright/test';
import {
  E2E_ADMIN_PROFILE,
  beijingDate,
  fulfill,
  installBookingMocks,
  installIdentityMocks,
} from './support/mock-backend';

test.describe('Batch 4 · 房间设备标签、停用房矩阵展示与站内通知中心', () => {
  test('预约页展示设备标签并支持按标签筛选可用直播间', async ({ page }) => {
    await installBookingMocks(page);

    await page.route('**/api/live-rooms', (route) =>
      route.fulfill(
        fulfill({
          items: [
            { id: 'room-1', name: '1号直播间', floor: '3F', tags: ['绿幕', '4K相机'] },
            { id: 'room-2', name: '2号直播间', floor: '4F', tags: ['立体声'] },
          ],
        }),
      ),
    );

    await page.goto('/streamer-booking', { waitUntil: 'domcontentloaded' });

    const filterGroup = page.getByRole('group', { name: '按设备标签筛选直播间' });
    await expect(filterGroup).toBeVisible();
    await expect(filterGroup.getByRole('button', { name: '绿幕' })).toBeVisible();
    await expect(filterGroup.getByRole('button', { name: '立体声' })).toBeVisible();

    // 点击「立体声」后应过滤并自动切换至 2号直播间
    await filterGroup.getByRole('button', { name: '立体声' }).click();
    await expect(page.getByRole('combobox').first()).toContainText('2号直播间');

    // 点「全部」恢复
    await filterGroup.getByRole('button', { name: '全部' }).click();
  });

  test('全房日矩阵展示停用房徽标与设备标签，且禁止对停用房发起直约', async ({
    page,
  }) => {
    const today = beijingDate();
    await installIdentityMocks(page, E2E_ADMIN_PROFILE);

    await page.route(/\/api\/live-rooms/, (route) =>
      route.fulfill(
        fulfill({
          items: [{ id: 'room-active', name: '1号在用间', floor: '3F', tags: ['绿幕'] }],
        }),
      ),
    );
    await page.route(/\/api\/room-maintenance\/blocks/, (route) =>
      route.fulfill(fulfill({ items: [] })),
    );
    await page.route(/\/api\/admin\/pending-approvals/, (route) =>
      route.fulfill(fulfill({ items: [] })),
    );
    await page.route(/\/api\/admin\/schedule(?:\?.*)?$/, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/api/admin/schedule') return route.fallback();
      const timeSlots = Array.from({ length: 24 }, (_, hour) => ({
        label: `${String(hour).padStart(2, '0')}:00`,
        bookings:
          hour === 10
            ? [
                {
                  roomId: 'room-disabled',
                  bookingId: 'bk-hist-1',
                  streamerNickname: '历史主播',
                  operatorName: '运营甲',
                  compositeScore: 80,
                  monthlyRevenue: 50000,
                  status: 'confirmed',
                  bookingType: 'streamer',
                },
              ]
            : [],
      }));
      return route.fulfill(
        fulfill({
          rooms: [
            { id: 'room-active', name: '1号在用间', tags: ['绿幕'] },
            {
              id: 'room-disabled',
              name: '旧停用间',
              active: false,
              tags: ['双机位'],
            },
          ],
          timeSlots,
        }),
      );
    });

    await page.goto(`/admin/schedule?view=matrix&date=${today}`, {
      waitUntil: 'domcontentloaded',
    });

    await expect(page.getByText('旧停用间')).toBeVisible();
    await expect(page.getByText('已停用')).toBeVisible();
    await expect(page.getByText('双机位')).toBeVisible();
    await expect(page.getByText('历史主播')).toBeVisible();

    // 停用房空闲列不可用于矩阵直约
    const disabledCells = page.locator('td[data-matrix-disabled="true"]');
    expect(await disabledCells.count()).toBeGreaterThan(0);
    await disabledCells.first().click();
    await expect(page.getByRole('region', { name: '矩阵快捷预约' })).toHaveCount(0);
  });

  test('顶栏站内通知铃铛展示未读计数，并支持单条已读与全部已读', async ({
    page,
  }) => {
    await installBookingMocks(page);

    let state = {
      items: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          userId: E2E_ADMIN_PROFILE.userId,
          kind: 'booking_approved',
          title: '预约已批准',
          body: '主播甲（2026-12-10 09:00-12:00）的直播间预约已获批准',
          link: '/streamer-booking',
          relatedBookingId: 'bk-1',
          readAt: null as string | null,
          createdAt: '2026-12-02T07:00:00.000Z',
        },
        {
          id: '22222222-2222-4222-8222-222222222222',
          userId: E2E_ADMIN_PROFILE.userId,
          kind: 'booking_replaced',
          title: '预约已被高分主播置换',
          body: '主播乙的时段已被置换',
          link: '/streamer-booking',
          relatedBookingId: 'bk-2',
          readAt: null as string | null,
          createdAt: '2026-12-02T06:30:00.000Z',
        },
      ],
      unreadCount: 2,
    };

    await page.route(/\/api\/notifications\/in-app\/read-all$/, (route) => {
      state = {
        items: state.items.map((item) => ({
          ...item,
          readAt: item.readAt ?? '2026-12-02T08:00:00.000Z',
        })),
        unreadCount: 0,
      };
      return route.fulfill(fulfill({ updatedCount: 2 }));
    });

    await page.route(/\/api\/notifications\/in-app\/[^/]+\/read$/, (route) => {
      const id = route.request().url().split('/').slice(-2)[0];
      state = {
        items: state.items.map((item) =>
          item.id === id ? { ...item, readAt: '2026-12-02T08:00:00.000Z' } : item,
        ),
        unreadCount: state.items.filter(
          (item) => item.id !== id && item.readAt === null,
        ).length,
      };
      return route.fulfill(fulfill({ success: true }));
    });

    await page.route(/\/api\/notifications\/in-app(?:\?.*)?$/, (route) =>
      route.fulfill(fulfill(state)),
    );

    await page.goto('/streamer-booking', { waitUntil: 'domcontentloaded' });

    const badge = page.getByTestId('notification-unread-badge');
    await expect(badge).toHaveText('2');

    await page.getByRole('button', { name: '站内通知（2 条未读）' }).click();
    await expect(page.getByText('预约已批准')).toBeVisible();
    await expect(page.getByText('预约已被高分主播置换')).toBeVisible();

    await page.getByRole('button', { name: /预约已批准/ }).click();
    await expect(page.getByTestId('notification-unread-badge')).toHaveText('1');

    await page.getByRole('button', { name: '站内通知（1 条未读）' }).click();
    await page.getByRole('button', { name: '全部已读' }).click();
    await expect(page.getByTestId('notification-unread-badge')).toHaveCount(0);
  });
});
