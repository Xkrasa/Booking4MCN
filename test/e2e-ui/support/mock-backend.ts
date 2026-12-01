import type { Page } from '@playwright/test';

type Json = Record<string, unknown>;

export function fulfill(json: Json | unknown[]) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(json),
  };
}

export interface E2EProfile {
  userId: string;
  name: string;
  roles: string[];
  permissions: string[];
}

export const E2E_ADMIN_PROFILE: E2EProfile = {
  userId: '1000000000000002',
  name: '管理员乙',
  roles: ['admin'],
  permissions: ['live_booking.create', 'makeup_booking.create', 'schedule.read', 'schedule.feedback', 'schedule.admin'],
};

/**
 * 身份与角色注入。**两条通道都要 mock**，缺任何一条按角色渲染的入口会静默消失：
 *
 * - **身份**（`window._userInfo` 与 `** /account/login/user`）决定 `user_id` 是否非空，
 *   而 `useMyUserProfile` 的 `enabled` 依赖它——不注入则 profile 查询根本不发起；
 * - **角色**只来自 `** /api/me/profile`（本地按姓名推断角色的兜底已删除，见 ADR-0009）。
 *
 * 例：排班卡片上的「编辑 / 删除」按钮按 `isAdmin` 渲染，缺角色时按钮没了，
 * 走查卷会把它误判成「被裁掉」或「页面坏了」。
 */
export async function installIdentityMocks(
  page: Page,
  profile: E2EProfile = E2E_ADMIN_PROFILE,
) {
  await page.addInitScript(
    (info) => {
      (window as unknown as { _userInfo: unknown })._userInfo = info;
    },
    { user_id: profile.userId, name: profile.name, avatar: '' },
  );

  await page.route('**/account/login/user', (route) =>
    route.fulfill(
      fulfill({
        user_info: {
          user_id: profile.userId,
          name: [{ language_code: 2052, text: profile.name }],
          email: 'e2e@test.local',
          avatar: { image: { large: '' } },
        },
      }),
    ),
  );

  await page.route('**/api/me/profile', (route) => route.fulfill(fulfill(profile)));
  await page.route('**/api/auth/me', (route) =>
    route.fulfill(
      fulfill({
        authenticated: true,
        user: {
          user_id: profile.userId,
          name: profile.name,
          email: 'e2e@test.local',
          avatar: '',
        },
      }),
    ),
  );
  await page.route('**/api/settings/public', (route) => route.fulfill(fulfill({
    organizationName: 'E2E 预约工作台', enableMakeupBooking: true, enableDebugBooking: true,
    enableLiveWall: true, bookingWindowMode: 'weekly_friday_16', rollingWindowDays: 14,
  })));
  // 预约规则提醒默认关闭（个别只装身份 mock 的卷也会走到提交流程）
  await dismissBookingRulesReminders(page);
}

export function beijingDate(date = new Date()) {
  return new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

/**
 * 预置「预约规则提醒」的「下次不再提醒」（三域，localStorage）。
 * 提交预约前会弹规则提醒（#1+#11）——绝大多数走查卷只关心提交流程本身，
 * 默认关闭；专门验证提醒行为的卷子（booking-rules-reminder.spec.ts）
 * 不调用本函数。key 与 `client/src/components/booking-rules-reminder.tsx` 同源。
 */
export async function dismissBookingRulesReminders(page: Page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('booking-rules-dismissed:live', '1');
      localStorage.setItem('booking-rules-dismissed:makeup', '1');
      localStorage.setItem('booking-rules-dismissed:debug', '1');
    } catch {
      // storage 不可用：保持默认（每次提醒）
    }
  });
}

function beijingWeekdayIndex(date: Date): number {
  const beijingWeekday = new Date(date.getTime() + 8 * 3600000).getUTCDay();
  // 映射到 WEEKDAY_LABELS 索引（0=周一 ... 6=周日）
  return beijingWeekday === 0 ? 6 : beijingWeekday - 1;
}

/**
 * 计算可稳定点选时段的目标日期：北京时间的 minRemainingHour 已开始（如早班 9 点、
 * 23 点档）则顺延到明天，保证目标日期当天任意时刻执行用例均可选到未开始时段；
 * 今天周日顺延时明天是下一周周一（此时下一周必已开放，需选下一周）。
 */
export function getBookableWeekdayInfo(
  minRemainingHour = 0,
  date = new Date(),
): { weekdayIndex: number; useNextWeek: boolean } {
  if (minRemainingHour <= 0) {
    return { weekdayIndex: beijingWeekdayIndex(date), useNextWeek: false };
  }
  const beijingHour = new Date(date.getTime() + 8 * 3600000).getUTCHours();
  if (beijingHour < minRemainingHour) {
    return { weekdayIndex: beijingWeekdayIndex(date), useNextWeek: false };
  }
  const tomorrow = new Date(date.getTime() + 86400000);
  const beijingWeekday = new Date(date.getTime() + 8 * 3600000).getUTCDay();
  return { weekdayIndex: beijingWeekdayIndex(tomorrow), useNextWeek: beijingWeekday === 0 };
}

export async function installBookingMocks(
  page: Page,
  opts: { rulesReminder?: boolean } = {},
) {
  const today = beijingDate();
  // 预约规则提醒默认关闭；booking-rules-reminder.spec.ts 传 false 以验证提醒行为
  if (opts.rulesReminder !== false) await dismissBookingRulesReminders(page);

  // 拦截 HTML 页面请求，返回手动构造的 mock HTML（含 React preamble 与 __BASENAME__），
  // 避免 vite 将 HTML 代理到未启动的后端（Bad Gateway），同时保证 React 应用能正常加载
  const basePath = '';
  const mockHtml = `<!DOCTYPE html>
<html lang="zh">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>MCN 直播间预约系统</title>
  <script>window.__BASENAME__ = '${basePath}'; window._IS_Spark_RUNTIME = false;</script>
  <script type="module">
    import { injectIntoGlobalHook } from "/@react-refresh";
    injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => (type) => type;
  </script>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/src/index.tsx"></script>
</body>
</html>`;

  await page.route('**/*', (route) => {
    const req = route.request();
    if (req.resourceType() === 'document' || req.isNavigationRequest()) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: mockHtml,
      });
    }
    return route.fallback();
  });

  // 只匹配接口路径；不能匹配 Vite 的 /src/api/*.ts，否则源码模块会被当作 JSON 返回。
  await page.route((url) => url.pathname.startsWith('/api/'), (route) =>
    route.fulfill(fulfill({ items: [] })),
  );

  // 后注册者优先：公开设置必须覆盖上面的通用 /api 兜底，避免模块被误判为关闭。
  await page.route('**/api/settings/public', (route) => route.fulfill(fulfill({
    organizationName: 'E2E 预约工作台', enableMakeupBooking: true, enableDebugBooking: true,
    enableLiveWall: true, bookingWindowMode: 'weekly_friday_16', rollingWindowDays: 14,
  })));

  await page.route('**/api/me/profile', (route) =>
    route.fulfill(
      fulfill({
        userId: '1000000000000002',
        name: '管理员乙',
        roles: ['admin'],
        permissions: [
          'live_booking.create',
          'makeup_booking.create',
          'schedule.read',
          'schedule.feedback',
          'schedule.admin',
        ],
      }),
    ),
  );

  // 本地会话也是角色查询的身份来源（不能依赖平台 window._userInfo 单独放行）。
  await page.route('**/api/auth/me', (route) =>
    route.fulfill(
      fulfill({
        authenticated: true,
        user: {
          user_id: '1000000000000002',
          name: '管理员乙',
          email: 'e2e@test.local',
          avatar: '',
        },
      }),
    ),
  );

  await page.route('**/api/live-rooms', (route) =>
    route.fulfill(
      fulfill({
        items: [{ id: 'room-live-a', name: 'E2E 直播间', floor: '3F' }],
      }),
    ),
  );

  await page.route('**/api/makeup-rooms', (route) =>
    route.fulfill(
      fulfill({ items: [{ id: 'room-makeup-a', name: 'E2E 化妆间' }] }),
    ),
  );

  await page.route('**/api/live-bookings/mine*', (route) =>
    route.fulfill(
      fulfill({
        items: [
          {
            id: 'booking-e2e-001',
            roomName: 'E2E 直播间',
            bookingDate: today,
            startHour: 9,
            endHour: 12,
            streamerNickname: 'E2E Smoke Streamer',
            status: 'confirmed',
            bookingType: 'trial',
            operatorName: '管理员乙',
          },
        ],
      }),
    ),
  );

  await page.route(/\/api\/live-bookings\/batch/, (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill(
        fulfill({
          total: 1,
          success: 1,
          skipped: 0,
          results: [
            {
              bookingDate: today,
              status: 'confirmed',
              message: '预约成功',
            },
          ],
          skippedDates: [],
        }),
      );
    }
    return route.fulfill(fulfill({ items: [] }));
  });

  await page.route(/\/api\/live-bookings\/combined/, (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill(
        fulfill({
          total: 1,
          success: 1,
          skipped: 0,
          results: [
            {
              bookingDate: today,
              status: 'confirmed',
              message: '预约成功',
            },
          ],
          skippedDates: [],
        }),
      );
    }
    return route.fulfill(fulfill({ items: [] }));
  });

  await page.route(/\/api\/live-bookings(\?.*)?$/, (route) => {
    const url = route.request().url();
    if (!url.includes('/live-bookings/mine')) {
      if (route.request().method() === 'POST') {
        return route.fulfill(
          fulfill({
            total: 1,
            success: 1,
            skipped: 0,
            results: [
              {
                bookingDate: today,
                status: 'confirmed',
                message: '预约成功',
              },
            ],
            skippedDates: [],
          }),
        );
      }
      return route.fulfill(
        fulfill({
          items: [],
        }),
      );
    }
    return route.fallback();
  });

  await page.route(/\/api\/makeup-bookings\/mine(\?.*)?$/, (route) =>
    route.fulfill(fulfill({ items: [] })),
  );

  await page.route(/\/api\/makeup-bookings\/(trial-check|live-check)/, (route) =>
    route.fulfill(
      fulfill({
        hasTrial: true,
        hasLive: true,
        message: '已存在关联直播预约',
      }),
    ),
  );

  await page.route(/\/api\/makeup-bookings(\?.*)?$/, (route) => {
    const url = route.request().url();
    if (url.includes('/makeup-bookings/mine')) {
      return route.fallback();
    }
    if (url.includes('/trial-check') || url.includes('/live-check')) {
      return route.fallback();
    }
    return route.fulfill(fulfill({ items: [] }));
  });

  await page.route('**/api/room-maintenance/blocks', (route) =>
    route.fulfill(fulfill({ date: today, items: [] })),
  );

  await page.route('**/api/admin/room-maintenance', (route) =>
    route.fulfill(fulfill({ items: [] })),
  );

  await page.route('**/api/external-streamers', (route) =>
    route.fulfill(
      fulfill({
        items: [],
        operatorName: '管理员乙',
        hasAllAccess: false,
      }),
    ),
  );

  await page.route('**/api/streamers', (route) =>
    route.fulfill(
      fulfill({
        items: [
          {
            id: 'streamer-e2e',
            nickname: 'E2E Streamer',
            sphId: 'e2e-sph-id',
            compositeScore: 88,
            grade: 'S',
            lateCount: 0,
            onTimeCount: 12,
          },
        ],
      }),
    ),
  );

  // 排班总览的房间下拉（与排班响应同源；按资源类型分流）。
  // 注意它与排班数据端点是**两个**端点：房间集合不再随整日排班下发，
  // 漏mock 会让页面拿不到房间、整张网格空掉（2026-10-24 走查即由此批量变红）。
  await page.route('**/api/admin/schedule/rooms', (route) => {
    const isMakeup =
      new URL(route.request().url()).searchParams.get('type') === 'makeup';
    return route.fulfill(
      fulfill({
        rooms: isMakeup
          ? [{ id: 'room-makeup-a', name: 'E2E 化妆间' }]
          : [{ id: 'room-live-a', name: 'E2E 直播间' }],
      }),
    );
  });

  // 排班总览周范围端点（单请求替代逐日扇出）：默认给空格子 + 无降级。
  // 需要格子 fixture 的卷（schedule-grid-legibility 等）用后注册的 route 覆盖本默认响应。
  await page.route('**/api/admin/schedule/weekly-range*', (route) => {
    const url = new URL(route.request().url());
    const startDate = url.searchParams.get('startDate') ?? beijingDate();
    const baseTime = new Date(`${startDate}T00:00:00Z`).getTime();
    const dates = Array.from({ length: 7 }, (_, i) =>
      new Date(baseTime + i * 86400000).toISOString().slice(0, 10),
    );
    return route.fulfill(
      fulfill({
        startDate,
        dates,
        dailySchedule: {},
        maintenanceByDate: {},
        degraded: { metrics: false, maintenance: false },
      }),
    );
  });

  await page.route('**/api/admin/conflicts', (route) =>
    route.fulfill(fulfill({ items: [], total: 0 })),
  );

  await page.route('**/api/admin/pending-approvals', (route) =>
    route.fulfill(fulfill({ items: [] })),
  );

  await page.route('**/api/admin/dashboard', (route) =>
    route.fulfill(fulfill({ rankings: [], dailyStats: [] })),
  );

  await page.route('**/api/admin/dashboard/weekly-revenue', (route) =>
    route.fulfill(fulfill([])),
  );

  await page.route('**/api/live-attendance/check', (route) =>
    route.fulfill(
      fulfill({
        date: today,
        total: 0,
        onTime: 0,
        late: 0,
        breach: 0,
        noShow: 0,
        updated: 0,
        items: [],
      }),
    ),
  );

  await page.route('**/api/admin/makeup-attendance', (route) =>
    route.fulfill(fulfill([])),
  );

  await page.route('**/api/admin/makeup-bans', (route) =>
    route.fulfill(fulfill({ items: [] })),
  );

  await page.route('**/api/admin/sync-info', (route) =>
    route.fulfill(fulfill({ lastSyncTime: null })),
  );

}
