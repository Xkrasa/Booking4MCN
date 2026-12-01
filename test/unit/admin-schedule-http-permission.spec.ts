import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  JwtAuthGuard,
  UserContextMiddleware,
  signJwt,
} from '@server/platform';
import type { AddressInfo } from 'net';
import { AdminScheduleController } from '@server/modules/admin-schedule/admin-schedule.controller';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { PermissionGuard } from '@server/common/guards/permission.guard';
import { seedDefaultStaffRoster, seedStaffRoster } from './support/staff-roster';

const READ_ENDPOINTS = [
  '/api/admin/schedule',
  '/api/admin/schedule/rooms',
  '/api/admin/schedule/streamer-search',
  '/api/admin/conflicts',
] as const;

const ALLOWED_IDENTITIES = [
  { userId: 'u-operator', role: 'operator' },
  { userId: 'u-artist', role: 'makeup_artist' },
  { userId: 'u-technician', role: 'debug_technician' },
  { userId: 'u-viewer', role: 'branch_viewer' },
  { userId: 'u-team-leader', role: 'team_leader' },
  { userId: 'u-admin', role: 'admin' },
] as const;

function identityHeaders(userId: string, userName: string): Record<string, string> {
  return {
    authorization: `Bearer ${signJwt({ sub: userId, name: userName })}`,
  };
}

describe('排班读接口 Nest HTTP 权限接缝', () => {
  jest.setTimeout(30_000);

  let app: INestApplication;
  let baseUrl: string;
  const service = {
    getSchedule: jest.fn().mockResolvedValue({ rooms: [], timeSlots: [] }),
    listRooms: jest.fn().mockResolvedValue({ rooms: [] }),
    searchStreamerBookings: jest.fn().mockResolvedValue([]),
    getConflicts: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminScheduleController],
      providers: [
        PermissionGuard,
        { provide: AdminScheduleService, useValue: service },
        { provide: AuditService, useValue: { record: jest.fn() } },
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

  afterEach(() => {
    seedDefaultStaffRoster();
    delete process.env.ADMIN_USER_IDS;
  });

  async function get(path: string, headers: Record<string, string> = {}) {
    return fetch(`${baseUrl}${path}`, {
      headers: { connection: 'close', ...headers },
    });
  }

  it('匿名请求四个读端点均为 401，业务服务零调用', async () => {
    for (const endpoint of READ_ENDPOINTS) {
      const response = await get(endpoint);
      expect(response.status).toBe(401);
    }
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });

  it('线上调试组长四个读端点均为 403，业务服务零调用', async () => {
    seedStaffRoster([
      {
        userId: 'u-debug-leader',
        name: '线上调试组长',
        roles: [{ role: 'debug_leader' }],
      },
    ]);

    for (const endpoint of READ_ENDPOINTS) {
      const response = await get(
        endpoint,
        identityHeaders('u-debug-leader', '线上调试组长'),
      );
      expect(response.status).toBe(403);
    }
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });

  it.each(ALLOWED_IDENTITIES)('$role 四个读端点均为 200', async ({ userId, role }) => {
    if (role === 'admin') {
      process.env.ADMIN_USER_IDS = userId;
      seedStaffRoster([]);
    } else {
      seedStaffRoster([
        { userId, name: role, roles: [{ role }] },
      ]);
    }

    for (const endpoint of READ_ENDPOINTS) {
      const response = await get(endpoint, identityHeaders(userId, role));
      expect(response.status).toBe(200);
    }
  });
});
