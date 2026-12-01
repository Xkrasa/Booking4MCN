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
      name: '许诺',
      userName: '许诺',
    };
    Object.defineProperty(window, 'csrfToken', { value: token });
  }, csrfToken);
});

test.describe('Makeup feedback and mobile responsiveness', () => {
  test('makeup artist can open feedback dialog, select breach verdict, and submit on desktop', async ({ page }) => {
    let capturedPayload: unknown = null;

    if ((process.env.E2E_MODE || 'mock') !== 'live') {
      await installBookingMocks(page);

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
                associatedStreamer: '拉丁舞小紫',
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

      await page.route(/\/api\/admin\/schedule\/weekly-range(\?.*)?$/, (route) => {
        let startDate = new Date().toISOString().slice(0, 10);
        try {
          const url = new URL(route.request().url());
          const qStart = url.searchParams.get('startDate');
          if (qStart && /^\d{4}-\d{2}-\d{2}$/.test(qStart)) {
            startDate = qStart;
          }
        } catch {}
        const baseTime = new Date(`${startDate}T00:00:00Z`).getTime();
        const dates = Array.from({ length: 7 }, (_, i) => {
          const d = new Date(baseTime + i * 86400000);
          return d.toISOString().slice(0, 10);
        });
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

      // 房间下拉是独立端点：不 mock 就拿不到 artist-1，网格会空掉
      await page.route('**/api/admin/schedule/rooms*', (route) =>
        route.fulfill(fulfill({ rooms: mockMakeupDay.rooms })),
      );

      await page.route(/\/api\/admin\/schedule(\?.*)?$/, (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill(fulfill(mockMakeupDay));
        }
        return route.fulfill(fulfill({ items: [] }));
      });

      await page.route(/\/api\/makeup-bookings\/[^/]+\/effect/, async (route) => {
        if (route.request().method() === 'PATCH') {
          capturedPayload = route.request().postDataJSON();
          return route.fulfill(fulfill({ success: true, message: '妆造反馈保存成功' }));
        }
        return route.fulfill(fulfill({ items: [] }));
      });
    }

    await page.goto('admin/schedule?type=makeup', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: '排班总览' })).toBeVisible();
    await expect(
      page.locator('div[data-booking-id="makeup-booking-1"]').getByText(/拉丁舞小紫/).first(),
    ).toBeVisible({ timeout: 15 * 1000 });

    // 点击反馈详情
    await page.locator('div[data-booking-id="makeup-booking-1"]').getByRole('button', { name: '反馈详情' }).first().click();
    await expect(page.getByText('妆造 & 上镜反馈')).toBeVisible();
    await expect(page.getByText('主播到岗考勤情况')).toBeVisible();

    // 妆造师点击「严重迟到/违约」
    await page.locator('button').filter({ hasText: '严重迟到/违约' }).click();

    // 点击保存反馈
    await page.getByRole('button', { name: '保存反馈' }).click();
    await expect(page.getByText('妆造反馈保存成功')).toBeVisible({ timeout: 15 * 1000 });

    expect(capturedPayload).toMatchObject({
      attendanceStatus: 'absent',
    });
  });

  test('mobile viewport renders mobile group list with image upload triggers', async ({ page }) => {
    // 模拟移动端屏幕尺寸
    await page.setViewportSize({ width: 375, height: 667 });

    let capturedPayload: unknown = null;

    if ((process.env.E2E_MODE || 'mock') !== 'live') {
      await installBookingMocks(page);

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
                associatedStreamer: '拉丁舞小紫',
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

      await page.route(/\/api\/admin\/schedule\/weekly-range(\?.*)?$/, (route) => {
        let startDate = new Date().toISOString().slice(0, 10);
        try {
          const url = new URL(route.request().url());
          const qStart = url.searchParams.get('startDate');
          if (qStart && /^\d{4}-\d{2}-\d{2}$/.test(qStart)) {
            startDate = qStart;
          }
        } catch {}
        const baseTime = new Date(`${startDate}T00:00:00Z`).getTime();
        const dates = Array.from({ length: 7 }, (_, i) => {
          const d = new Date(baseTime + i * 86400000);
          return d.toISOString().slice(0, 10);
        });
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

      // 房间下拉是独立端点：不 mock 就拿不到 artist-1，网格会空掉
      await page.route('**/api/admin/schedule/rooms*', (route) =>
        route.fulfill(fulfill({ rooms: mockMakeupDay.rooms })),
      );

      await page.route(/\/api\/admin\/schedule(\?.*)?$/, (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill(fulfill(mockMakeupDay));
        }
        return route.fulfill(fulfill({ items: [] }));
      });

      await page.route(/\/api\/makeup-bookings\/[^/]+\/effect/, async (route) => {
        if (route.request().method() === 'PATCH') {
          capturedPayload = route.request().postDataJSON();
          return route.fulfill(fulfill({ success: true, message: '妆造反馈保存成功' }));
        }
        return route.fulfill(fulfill({ items: [] }));
      });
    }

    await page.goto('admin/schedule?type=makeup', { waitUntil: 'domcontentloaded' });
    await expect(
      page.locator('section').getByText(/拉丁舞小紫/).first(),
    ).toBeVisible({ timeout: 15 * 1000 });

    // 验证移动端展示 "+ 传妆造图" 槽位与 "反馈 / 考勤" 按钮
    await expect(page.getByText('+ 传妆造图').first()).toBeVisible();
    await expect(page.getByRole('button', { name: '反馈 / 考勤' }).first()).toBeVisible();

    // 点击 "+ 传妆造图" 槽位唤起反馈弹窗
    await page.getByText('+ 传妆造图').first().click();
    await expect(page.getByText('妆造 & 上镜反馈')).toBeVisible();

    // 点击「迟到」并保存
    await page.locator('button').filter({ hasText: '迟到 15 分钟内' }).click();
    await page.getByRole('button', { name: '保存反馈' }).click();
    await expect(page.getByText('妆造反馈保存成功')).toBeVisible({ timeout: 15 * 1000 });

    expect(capturedPayload).toMatchObject({
      attendanceStatus: 'late',
    });
  });
});
