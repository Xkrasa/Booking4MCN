import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  JwtAuthGuard,
  UserContextMiddleware,
  signJwt,
} from '@server/platform';
import type { AddressInfo } from 'net';
import { LiveWallController } from '@server/modules/live-wall/live-wall.controller';
import { SystemSettingsService } from '@server/modules/system-settings/system-settings.service';
import { LiveWallService } from '@server/modules/live-wall/live-wall.service';
import { PermissionGuard } from '@server/common/guards/permission.guard';
import { USER_PERMISSIONS, USER_ROLES } from '@shared/user-profile';
import { seedDefaultStaffRoster, seedStaffRoster } from './support/staff-roster';

/**
 * 直播间大屏的权限接缝。
 *
 * 覆盖与证伪点：
 *  - `/api/live-wall` 认 `live_wall.read`：妆造师与调试师虽然持有 `schedule.read`，仍必须 403
 *    （这正是新开点位而不复用 `schedule.read` 的全部理由）；
 *  - `/api/live-wall/streamer-week` 认 `schedule.read`：抽屉与周期榜共用，妆造师进得去；
 *  - `/api/live-wall/weekly-rank` 认 `live_wall.read`：榜单是大屏的一部分（同一暴露面），
 *    不另开新点位；
 *  - 匿名 401、线上调试组长皆 403；
 *  - 不变量：`live_wall.read` 的每个持有者都同时持有 `schedule.read`——否则大屏能用、
 *    抽屉（含榜单行内展开）会 403（拆权时的隐藏坑）。
 */

const WALL = '/api/live-wall';
const WEEK = '/api/live-wall/streamer-week?sphId=sph-1';
const RANK = '/api/live-wall/weekly-rank?metric=revenue';

function identityHeaders(userId: string, userName: string): Record<string, string> {
  return {
    authorization: `Bearer ${signJwt({ sub: userId, name: userName })}`,
  };
}

function seedAs(userId: string, role: string): void {
  if (role === 'admin') {
    process.env.ADMIN_USER_IDS = userId;
    seedStaffRoster([]);
    return;
  }
  seedStaffRoster([{ userId, name: role, roles: [{ role }] }]);
}

describe('直播间大屏 · 权限不变量', () => {
  it('live_wall.read 的每个持有者都必须同时持有 schedule.read', () => {
    for (const role of USER_ROLES) {
      const permissions = USER_PERMISSIONS[role];
      if (!permissions.includes('live_wall.read')) continue;
      expect({ role, permissions }).toEqual({
        role,
        permissions: expect.arrayContaining(['schedule.read']),
      });
    }
  });

  it('妆造师与调试师持有 schedule.read，但不得持有 live_wall.read', () => {
    for (const role of ['makeup_artist', 'debug_technician'] as const) {
      expect(USER_PERMISSIONS[role]).toContain('schedule.read');
      expect(USER_PERMISSIONS[role]).not.toContain('live_wall.read');
    }
  });
});

describe('直播间大屏 Nest HTTP 权限接缝', () => {
  jest.setTimeout(30_000);

  let app: INestApplication;
  let baseUrl: string;
  const settings = { getCurrentSettings: jest.fn().mockResolvedValue({ enableLiveWall: true }) };
  const service = {
    getWall: jest.fn().mockResolvedValue({
      generatedAt: '2026-11-04T13:00:00.000Z',
      today: '2026-11-04',
      currentHour: 21,
      rooms: [],
      degraded: { metrics: false },
    }),
    getStreamerWeek: jest.fn().mockResolvedValue({
      weekStart: '2026-11-02',
      weekEnd: '2026-11-08',
      bookings: [],
      totals: { revenue: 0, duration: 0, bookedHours: 0, count: 0 },
      degraded: { metrics: false },
    }),
    getWeeklyRank: jest.fn().mockResolvedValue({
      metric: 'revenue',
      weekStart: '2026-11-02',
      weekEnd: '2026-11-08',
      scope: 'booked_this_week',
      items: [],
      metricAsOf: '2026-11-04T13:00:00.000Z',
      settledThrough: '2026-11-03',
      isPartial: true,
      degraded: false,
    }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [LiveWallController],
      providers: [
        PermissionGuard,
        { provide: LiveWallService, useValue: service },
        {
          provide: SystemSettingsService,
          useValue: settings,
        },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    const userContext = new UserContextMiddleware();
    app.use(userContext.use.bind(userContext));
    await app.init();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (app) await app.close();
    seedDefaultStaffRoster();
    delete process.env.ADMIN_USER_IDS;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    settings.getCurrentSettings.mockResolvedValue({ enableLiveWall: true });
    seedDefaultStaffRoster();
    delete process.env.ADMIN_USER_IDS;
  });

  async function get(path: string, headers: Record<string, string> = {}) {
    return fetch(`${baseUrl}${path}`, {
      headers: { connection: 'close', ...headers },
    });
  }

  it('匿名请求三个端点均为 401，业务服务零调用', async () => {
    expect((await get(WALL)).status).toBe(401);
    expect((await get(WEEK)).status).toBe(401);
    expect((await get(RANK)).status).toBe(401);
    expect(service.getWall).not.toHaveBeenCalled();
    expect(service.getStreamerWeek).not.toHaveBeenCalled();
    expect(service.getWeeklyRank).not.toHaveBeenCalled();
  });

  it.each([
    ['operator', 200],
    ['branch_viewer', 200],
    ['team_leader', 200],
    ['admin', 200],
    ['makeup_artist', 403],
    ['debug_technician', 403],
    ['debug_leader', 403],
  ] as const)('%s 打开房间墙 → %i', async (role, expected) => {
    const userId = `u-${role}`;
    seedAs(userId, role);

    const response = await get(WALL, identityHeaders(userId, role));

    expect(response.status).toBe(expected);
  });

  it('本周预约抽屉认 schedule.read：妆造师可以打开（不因大屏点位被挡住）', async () => {
    seedAs('u-artist', 'makeup_artist');

    const response = await get(WEEK, identityHeaders('u-artist', 'makeup_artist'));

    expect(response.status).toBe(200);
  });

  it.each([
    ['operator', 200],
    ['branch_viewer', 200],
    ['team_leader', 200],
    ['admin', 200],
    ['makeup_artist', 403],
    ['debug_technician', 403],
    ['debug_leader', 403],
  ] as const)('%s 打开本周榜单 → %i', async (role, expected) => {
    const userId = `u-rank-${role}`;
    seedAs(userId, role);

    const response = await get(RANK, identityHeaders(userId, role));

    expect(response.status).toBe(expected);
    if (expected === 403) {
      expect(service.getWeeklyRank).not.toHaveBeenCalled();
    }
  });

  it('非法 metric 返回 400（不透传服务层）', async () => {
    seedAs('u-admin', 'admin');

    expect(
      (await get('/api/live-wall/weekly-rank?metric=reward', identityHeaders('u-admin', 'admin')))
        .status,
    ).toBe(400);
  });

  it('线上调试组长两个端点都是 403，业务服务零调用', async () => {
    seedAs('u-debug-leader', 'debug_leader');

    expect((await get(WALL, identityHeaders('u-debug-leader', '组长'))).status).toBe(403);
    expect((await get(WEEK, identityHeaders('u-debug-leader', '组长'))).status).toBe(403);
    expect(service.getWall).not.toHaveBeenCalled();
    expect(service.getStreamerWeek).not.toHaveBeenCalled();
  });

  it('停用直播墙拒绝大屏与榜单，但保留共用主播周排班查询', async () => {
    settings.getCurrentSettings.mockResolvedValue({ enableLiveWall: false });
    seedAs('u-admin-disabled', 'admin');

    expect((await get(WALL, identityHeaders('u-admin-disabled', 'admin'))).status).toBe(403);
    expect((await get(RANK, identityHeaders('u-admin-disabled', 'admin'))).status).toBe(403);
    expect((await get(WEEK, identityHeaders('u-admin-disabled', 'admin'))).status).toBe(200);
    expect(service.getWall).not.toHaveBeenCalled();
    expect(service.getWeeklyRank).not.toHaveBeenCalled();
    expect(service.getStreamerWeek).toHaveBeenCalledTimes(1);
  });

  it('缺 sphId 与非法 weekStart 返回 400（不落到 PG 日期比较上）', async () => {
    seedAs('u-admin', 'admin');

    expect((await get('/api/live-wall/streamer-week', identityHeaders('u-admin', 'admin'))).status).toBe(400);
    expect(
      (
        await get(
          '/api/live-wall/streamer-week?sphId=sph-1&weekStart=2026-13-01',
          identityHeaders('u-admin', 'admin'),
        )
      ).status,
    ).toBe(400);
  });
});
