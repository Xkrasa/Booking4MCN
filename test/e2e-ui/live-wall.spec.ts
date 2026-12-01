import { test, expect, type Page } from '@playwright/test';
import { fulfill, installIdentityMocks, installBookingMocks, type E2EProfile } from './support/mock-backend';

/**
 * 直播间大屏走查。
 *
 * 锚点与口径：
 * - 格子是 `<button>`，文字含房间名 + 主播名 + 「已在播 / 待审批 / 空闲」三态；
 * - 空闲房间给出「下一场」或「今晚无预约」；
 * - 点格子打开右侧抽屉（role=dialog），「本周流水」等汇总来自 streamer-week；
 * - 全屏页脱离 Layout，所以三条守卫各有用例：无权限、接口失败。
 */

const WALL_PROFILE: E2EProfile = {
  userId: 'u-live-wall',
  name: '大屏值班',
  roles: ['operator'],
  permissions: ['live_booking.create', 'makeup_booking.create', 'debug_booking.create', 'schedule.read', 'schedule.feedback', 'live_wall.read'],
};

const WALL_BODY = {
  generatedAt: '2026-11-04T13:00:00.000Z',
  today: '2026-11-04',
  currentHour: 21,
  rooms: [
    {
      roomId: 'room-1',
      roomName: 'B12-A1',
      floor: 'B12',
      sortOrder: 1,
      bookingStatus: 'confirmed',
      booking: {
        id: 'b-1',
        streamerNickname: '颂一sally',
        streamerSphId: 'sph-1',
        operatorName: '小李',
        startHour: 20,
        endHour: 23,
        bookingType: 'streamer',
      },
      todayMetric: { revenue: 12300, duration: 1.2 },
      progress: { elapsedHours: 1, totalHours: 3 },
      nextBooking: null,
      observed: { live: 'unknown', at: null, sourceAt: null },
      playState: 'not_integrated',
    },
    {
      roomId: 'room-2',
      roomName: 'B12-A2',
      floor: 'B12',
      sortOrder: 2,
      bookingStatus: 'pending_approval',
      booking: {
        id: 'b-2',
        streamerNickname: '拉丁舞小紫',
        streamerSphId: 'sph-2',
        operatorName: '小王',
        startHour: 21,
        endHour: 25,
        bookingType: 'streamer',
      },
      todayMetric: null,
      progress: { elapsedHours: 0, totalHours: 4 },
      nextBooking: null,
      observed: { live: 'unknown', at: null, sourceAt: null },
      playState: 'not_integrated',
    },
    {
      roomId: 'room-3',
      roomName: 'B13-A1',
      floor: 'B13',
      sortOrder: 3,
      bookingStatus: null,
      booking: null,
      todayMetric: null,
      progress: null,
      nextBooking: { date: '2026-11-04', startHour: 22, streamerNickname: '阿宁' },
      observed: { live: 'unknown', at: null, sourceAt: null },
      playState: 'not_integrated',
    },
  ],
  degraded: { metrics: false },
};

const WEEK_BODY = {
  weekStart: '2026-11-02',
  weekEnd: '2026-11-08',
  bookings: [
    {
      id: 'w-1',
      bookingDate: '2026-11-02',
      roomName: 'B12-A1',
      startHour: 20,
      endHour: 23,
      operatorName: '小李',
      status: 'confirmed',
      revenue: 5000,
      duration: 3,
    },
    {
      id: 'w-2',
      bookingDate: '2026-11-03',
      roomName: 'B12-A2',
      startHour: 19,
      endHour: 22,
      operatorName: '小王',
      status: 'cancelled',
      revenue: null,
      duration: null,
    },
  ],
  totals: { revenue: 5000, duration: 3, bookedHours: 3, count: 1 },
  degraded: { metrics: false },
};

async function installWallMocks(page: Page, profile: E2EProfile = WALL_PROFILE) {
  await installBookingMocks(page);
  await installIdentityMocks(page, profile);
  await page.route('**/api/live-wall', (route) => route.fulfill(fulfill(WALL_BODY)));
  await page.route('**/api/live-wall/streamer-week**', (route) =>
    route.fulfill(fulfill(WEEK_BODY)),
  );
  await page.route('http://127.0.0.1:8686/status.json', (route) =>
    route.fulfill(fulfill({ health: 'ok', sessionState: 'ok', degraded: '', streams: [] })),
  );
  await page.route('http://127.0.0.1:8686/**', (route) =>
    route.fulfill({ status: 404, body: '' }),
  );
}

/**
 * 打开大屏。
 *
 * 走应用 base URL 下的文档路由；`/` 会越过 basename，导致 Router 什么都不渲染。
 * 文档请求由 installBookingMocks 提供 HTML，不依赖后端模板服务。
 */
async function openWall(page: Page) {
  await page.goto('live-wall', { waitUntil: 'domcontentloaded' });
}

test.describe('直播间大屏', () => {
  test('导航里有入口，点进去渲染全部房间：在播 / 待审批 / 空闲三态', async ({ page }) => {
    await installWallMocks(page);
    await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });

    await page.getByRole('link', { name: '直播间大屏' }).click();

    await expect(page.getByRole('heading', { name: '直播间大屏' })).toBeVisible();
    await expect(page.getByText('在播 1 间 / 共 3 间')).toBeVisible();

    const confirmed = page.getByRole('button', { name: /B12-A1/ });
    await expect(confirmed).toContainText('颂一sally');
    await expect(confirmed).toContainText('已在播');
    await expect(confirmed).toContainText('12,300');
    await expect(confirmed).toContainText('1.0/3h');

    const pending = page.getByRole('button', { name: /B12-A2/ });
    await expect(pending).toContainText('待审批');
    // 待审批房间的数仓指标为 null：必须显示「—」，不得显示 0
    await expect(pending).toContainText('—');

    const idle = page.getByRole('button', { name: /B13-A1/ });
    await expect(idle).toContainText('空闲');
    await expect(idle).toContainText('下一场 22:00 · 阿宁');
  });

  test('点格子打开抽屉：本周汇总与逐场明细；ESC 关闭', async ({ page }) => {
    await installWallMocks(page);
    await openWall(page);

    await page.getByRole('button', { name: /B12-A1/ }).click();

    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('颂一sally');
    await expect(drawer).toContainText('¥5,000');
    await expect(drawer).toContainText('本周实播');
    // 取消场次仍列出（带删除线样式），但不计入合计
    await expect(drawer).toContainText('B12-A2');

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('没有 live_wall.read 的角色看到明确文案而不是白屏', async ({ page }) => {
    await installWallMocks(page, {
      userId: 'u-artist',
      name: '妆造师',
      roles: ['makeup_artist'],
      permissions: ['schedule.read', 'schedule.feedback'],
    });
    await openWall(page);

    await expect(page.getByText('没有直播间大屏的访问权限')).toBeVisible();
    await expect(page.getByRole('link', { name: '去排班总览' })).toBeVisible();
  });

  test('中继会话过期时显示原因，预约数据仍正常且不请求流', async ({ page }) => {
    await installWallMocks(page);
    await page.route('http://127.0.0.1:8686/status.json', (route) =>
      route.fulfill(fulfill({
        health: 'degraded',
        sessionState: 'expired',
        degraded: 'MCN 会话失效，请重新扫码',
        streams: [],
      })),
    );
    await openWall(page);

    await expect(page.getByText('MCN 会话失效，请重新扫码').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /B12-A1/ })).toContainText('颂一sally');
    await page.getByRole('button', { name: /B12-A1/ }).click();
    await expect(page.getByText('本机无画面源（中继未运行）')).toBeVisible();
  });

  test('接口失败给出可重试的错误页（不停在空白）', async ({ page }) => {
    await installBookingMocks(page);
    await installIdentityMocks(page, WALL_PROFILE);
    await page.route('**/api/live-wall', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' }),
    );

    await openWall(page);

    await expect(page.getByText('大屏数据加载失败')).toBeVisible();
    await expect(page.getByRole('button', { name: /重试/ })).toBeVisible();
  });
});
