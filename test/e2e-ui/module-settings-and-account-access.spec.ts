import { expect, test, type Page } from '@playwright/test';
import {
  E2E_ADMIN_PROFILE,
  fulfill,
  installBookingMocks,
  installIdentityMocks,
  type E2EProfile,
} from './support/mock-backend';

const OPERATOR: E2EProfile = {
  userId: 'e2e-operator',
  name: '普通运营',
  roles: ['operator'],
  permissions: [
    'live_booking.create',
    'makeup_booking.create',
    'debug_booking.create',
    'schedule.read',
    'schedule.feedback',
    'live_wall.read',
  ],
};

const ADMIN: E2EProfile = {
  ...E2E_ADMIN_PROFILE,
  permissions: [...E2E_ADMIN_PROFILE.permissions, 'debug_booking.create', 'live_wall.read'],
};

const DISABLED_SETTINGS = {
  organizationName: 'E2E 预约工作台',
  enableMakeupBooking: false,
  enableDebugBooking: false,
  enableLiveWall: false,
  bookingWindowMode: 'weekly_friday_16',
  rollingWindowDays: 14,
};

/** 本地会话是当前身份入口；保留旧全局注入以兼容平台运行时通道。 */
async function installLocalSession(page: Page, profile: E2EProfile) {
  await page.route('**/api/auth/me', (route) =>
    route.fulfill(
      fulfill({
        authenticated: true,
        user: {
          user_id: profile.userId,
          name: profile.name,
          email: `${profile.userId}@e2e.test`,
          avatar: '',
        },
      }),
    ),
  );
}

async function installPageMocks(
  page: Page,
  profile: E2EProfile,
  settings: Record<string, unknown>,
) {
  await installBookingMocks(page);
  await installIdentityMocks(page, profile);
  await installLocalSession(page, profile);
  await page.route('**/api/settings/public', (route) => route.fulfill(fulfill(settings)));
}

test.describe('Issue 11 · 模块开关的浏览器行为', () => {
  test('关闭模块后导航与创建深链均关闭，但历史预约仍可查看', async ({ page }) => {
    await installPageMocks(page, OPERATOR, DISABLED_SETTINGS);
    await page.route(/\/api\/makeup-bookings\/mine(?:\?.*)?$/, (route) =>
      route.fulfill(
        fulfill({
          items: [
            {
              id: 'makeup-history',
              roomName: '历史化妆间',
              bookingDate: '2026-01-08',
              slotIndex: 1,
              slotName: '第1档 13:00-14:30',
              artistName: '妆造师A',
              associatedStreamer: '历史妆造主播',
              bookingType: 'streamer',
              status: 'confirmed',
              makeupEffect: '历史妆造记录',
              attendanceStatus: 'on_time',
              makeupEffectImage: null,
              onscreenImage: null,
            },
          ],
        }),
      ),
    );
    await page.route(/\/api\/debug-bookings\/mine(?:\?.*)?$/, (route) =>
      route.fulfill(
        fulfill({
          items: [
            {
              id: 'debug-history',
              bookingDate: '2026-01-08',
              technicianId: 'debug_a',
              technicianName: '调试师甲',
              slotIndex: 1,
              slotName: '第1档 15:00-16:00',
              streamerNickname: '历史调试主播',
              streamerSphId: 'history-sph',
              isNewbie: false,
              isOnlineStreamer: false,
              streamerCategory: 'dance',
              debugTypes: ['beauty'],
              debugOtherNote: null,
              operatorName: '普通运营',
              status: 'confirmed',
              verdict: 'debugged',
              attribution: null,
              attributionNote: null,
              lateMinutes: null,
              beforeImage: null,
              feedbackImage: null,
              feedbackGrade: 'good',
              feedbackComment: null,
              feedbackAt: '2026-01-08T09:00:00.000Z',
              cancelReason: null,
              liveRoomName: null,
            },
          ],
        }),
      ),
    );

    await page.goto('streamer-booking', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('link', { name: '直播间预约', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '排班总览', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '妆造师预约', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '调试预约', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '直播间大屏', exact: true })).toHaveCount(0);

    // 即使手工带 tab=create 深链，也只能落到历史列表，不能重新打开创建表单。
    await page.goto('makeup-booking?tab=create', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '我的预约', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '发起预约', exact: true })).toHaveCount(0);
    await expect(page.getByText('关联主播：历史妆造主播', { exact: false })).toBeVisible();
    await expect(page.getByText('上镜效果：历史妆造记录', { exact: true })).toBeVisible();

    await page.goto('debug-booking?tab=create', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('tab', { name: '我的调试预约', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '发起预约', exact: true })).toHaveCount(0);
    await expect(page.getByText('历史调试主播', { exact: true })).toBeVisible();
    await expect(page.locator('#before-image')).toHaveCount(0);
  });

  test('直播墙关闭时直达页显示停用原因，且不请求房间墙或本机画面源', async ({ page }) => {
    await installPageMocks(page, OPERATOR, DISABLED_SETTINGS);
    const wallRequests: string[] = [];
    const relayRequests: string[] = [];
    await page.route(
      (url) => url.pathname === '/api/live-wall' || url.pathname.startsWith('/api/live-wall/'),
      (route) => {
        wallRequests.push(route.request().url());
        return route.fulfill(fulfill({ rooms: [] }));
      },
    );
    await page.route('http://127.0.0.1:8686/**', (route) => {
      relayRequests.push(route.request().url());
      return route.fulfill(fulfill({ streams: [] }));
    });

    await page.goto('live-wall', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('直播间大屏暂不可用', { exact: true })).toBeVisible();
    await expect(page.getByText('管理员已关闭直播间大屏。', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '去排班总览' })).toBeVisible();
    expect(wallRequests).toEqual([]);
    expect(relayRequests).toEqual([]);
  });
});

test.describe('Issue 07 · 本地账号管理入口与自助改密', () => {
  test('管理员可创建本地账号，响应体与刷新后的列表一致', async ({ page }) => {
    await installPageMocks(page, ADMIN, {
      ...DISABLED_SETTINGS,
      enableMakeupBooking: true,
      enableDebugBooking: true,
      enableLiveWall: true,
    });
    const accounts = [
      {
        userId: 'account-admin',
        username: 'initial.admin',
        email: 'admin@e2e.test',
        displayName: '初始管理员',
        status: 'active',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    await page.route('**/api/auth/accounts', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill(fulfill(accounts));
      }
      if (route.request().method() === 'POST') {
        accounts.push({
          userId: 'account-created',
          username: 'e2e.new.user',
          email: 'new.user@e2e.test',
          displayName: '新建运营',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        });
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            userId: 'account-created',
            username: 'e2e.new.user',
            displayName: '新建运营',
          }),
        });
      }
      return route.fallback();
    });

    await page.goto('admin/schedule?tab=data&section=accounts', {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByRole('heading', { name: '账号管理', exact: true })).toBeVisible();
    const userMenuBtn = page.getByRole('button', { name: '用户菜单：管理员乙' });
    await expect(userMenuBtn.locator('img')).toHaveCount(0);
    await expect(userMenuBtn.getByRole('img', { name: '管理员乙' })).toHaveText('管');
    await page.getByRole('button', { name: '新增账号', exact: true }).click();

    const dialog = page.getByRole('dialog');
    await dialog.locator('#account-username').fill('e2e.new.user');
    await dialog.locator('#account-display-name').fill('新建运营');
    await dialog.locator('#account-email').fill('new.user@e2e.test');
    await dialog.locator('#account-password').fill('E2E-Initial-Password');
    await dialog.locator('#account-password-confirmation').fill('E2E-Initial-Password');

    const createRequest = page.waitForRequest(
      (request) =>
        request.url().endsWith('/api/auth/accounts') && request.method() === 'POST',
    );
    await dialog.getByRole('button', { name: '创建账号', exact: true }).click();
    expect((await createRequest).postDataJSON()).toEqual({
      username: 'e2e.new.user',
      displayName: '新建运营',
      email: 'new.user@e2e.test',
      password: 'E2E-Initial-Password',
    });

    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('账号已创建', { exact: true })).toBeVisible();
    await expect(page.getByText('新建运营', { exact: true })).toBeVisible();
    await expect(page.getByText('e2e.new.user', { exact: true })).toBeVisible();
  });

  test('普通用户没有账号管理入口，但可修改自己的密码并回到登录页', async ({ page }) => {
    await installPageMocks(page, OPERATOR, {
      ...DISABLED_SETTINGS,
      enableMakeupBooking: true,
      enableDebugBooking: true,
      enableLiveWall: true,
    });
    const accountRequests: string[] = [];
    await page.route('**/api/auth/accounts**', (route) => {
      accountRequests.push(route.request().url());
      return route.fulfill(fulfill([]));
    });
    await page.route('**/api/auth/change-password', (route) =>
      route.fulfill(fulfill({ success: true })),
    );
    await page.route('**/api/auth/logout', (route) =>
      route.fulfill(fulfill({ success: true })),
    );

    // 管理深链不能替代权限：非管理员被送回排班总览，管理页签与账号面板都不渲染。
    await page.goto('admin/schedule?tab=data&section=accounts', {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByRole('tab', { name: '排班总览', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '数据与系统管理', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '账号管理', exact: true })).toHaveCount(0);
    expect(accountRequests).toEqual([]);

    await page.getByRole('button', { name: '用户菜单：普通运营' }).click();
    await page.getByRole('menuitem', { name: '修改密码' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#current-password').fill('E2E-Current-Password');
    await dialog.locator('#new-password').fill('E2E-Changed-Password');
    await dialog.locator('#new-password-confirmation').fill('E2E-Changed-Password');

    const changeRequest = page.waitForRequest(
      (request) =>
        request.url().endsWith('/api/auth/change-password') && request.method() === 'POST',
    );
    await dialog.getByRole('button', { name: '确认修改', exact: true }).click();
    expect((await changeRequest).postDataJSON()).toEqual({
      currentPassword: 'E2E-Current-Password',
      newPassword: 'E2E-Changed-Password',
    });

    await expect(page.getByText('密码修改成功，请使用新密码重新登录', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: '登录预约工作台' })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });
});
