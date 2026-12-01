import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  JwtAuthGuard,
  UserContextMiddleware,
  signJwt,
} from '@server/platform';
import type { AddressInfo } from 'net';
import { StreamerScoreController } from '@server/modules/streamer-score/streamer-score.controller';
import { StreamerScoreService } from '@server/modules/streamer-score/streamer-score.service';
import { PermissionGuard } from '@server/common/guards/permission.guard';
import { seedDefaultStaffRoster, seedStaffRoster } from './support/staff-roster';

/**
 * 主播周期榜的权限接缝。
 *
 * 为什么单独守：本榜是**全量数仓口径**（比旧周榜「只算本周有预约的主播」暴露面更宽），
 * 所以它特意多挂了一道 `schedule.read` —— 旧看板端点只有登录。线上调试组长没有
 * `schedule.read`，界面会被重定向走，但直调这条路只有服务端门禁能堵。
 */
const RANK = '/api/admin/dashboard/streamer-rank?dimension=month&metric=revenue';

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

describe('主播周期榜 Nest HTTP 权限接缝', () => {
  jest.setTimeout(30_000);

  let app: INestApplication;
  let baseUrl: string;
  const service = {
    getStreamerRank: jest.fn().mockResolvedValue({
      dimension: 'month',
      metric: 'revenue',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      scope: 'all_warehouse',
      items: [],
      metricAsOf: '2026-11-04T13:00:00.000Z',
      settledThrough: '2026-11-03',
      isPartial: true,
      degraded: false,
    }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [StreamerScoreController],
      providers: [
        PermissionGuard,
        { provide: StreamerScoreService, useValue: service },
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
    seedDefaultStaffRoster();
    delete process.env.ADMIN_USER_IDS;
  });

  async function get(path: string, headers: Record<string, string> = {}) {
    return fetch(`${baseUrl}${path}`, {
      headers: { connection: 'close', ...headers },
    });
  }

  it('匿名 401，业务服务零调用', async () => {
    expect((await get(RANK)).status).toBe(401);
    expect(service.getStreamerRank).not.toHaveBeenCalled();
  });

  it.each([
    ['operator', 200],
    ['makeup_artist', 200],
    ['debug_technician', 200],
    ['branch_viewer', 200],
    ['team_leader', 200],
    ['admin', 200],
    // 唯一没有 schedule.read 的业务角色：界面进不去，直调也必须 403
    ['debug_leader', 403],
  ] as const)('%s 调用周期榜 → %i', async (role, expected) => {
    const userId = `u-${role}`;
    seedAs(userId, role);

    const response = await get(RANK, identityHeaders(userId, role));

    expect(response.status).toBe(expected);
  });

  it('参数非法一律 400（不落到数仓查询上）', async () => {
    seedAs('u-admin', 'admin');

    for (const path of [
      '/api/admin/dashboard/streamer-rank?dimension=quarter',
      '/api/admin/dashboard/streamer-rank?metric=viewers',
      '/api/admin/dashboard/streamer-rank?anchor=2026-13-40',
    ]) {
      const response = await get(path, identityHeaders('u-admin', 'admin'));
      expect(response.status).toBe(400);
    }
    expect(service.getStreamerRank).not.toHaveBeenCalled();
  });
});
