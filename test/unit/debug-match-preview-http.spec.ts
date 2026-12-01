import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  JwtAuthGuard,
  UserContextMiddleware,
  signJwt,
} from '@server/platform';
import type { AddressInfo } from 'net';
import { DebugBookingController } from '@server/modules/debug-booking/debug-booking.controller';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';

/**
 * `GET /api/debug-bookings/match-preview` 的**参数接线**测试。
 *
 * 为什么必须走 HTTP 而不是直接调服务：ADR-0022 上线时 `technicianId` 在控制器层
 * 就漏了声明（route 上没有这个 `@Query`），于是服务层 `if (technicianId)` 的整段
 * 撞档裁决**从未执行**、`occupancy` 恒 null，界面上「能否挤占」根本不可达。
 *
 * 这个缺口**任何服务层测试都抓不到**（直接调 `service.previewMatch()` 天然就能传参），
 * `tsc` 也抓不到（`technicianId` 是可选参数，少接不报错）。
 * 唯一能钉住它的是「发一个真实 HTTP 请求、看服务层收到了什么」——就是本文件。
 */

function identityHeaders(userId: string, userName: string): Record<string, string> {
  return {
    authorization: `Bearer ${signJwt({ sub: userId, name: userName })}`,
  };
}

describe('匹配预览 HTTP 接线（technicianId 必须传到服务层）', () => {
  jest.setTimeout(30_000);

  let app: INestApplication;
  let baseUrl: string;
  const service = {
    previewMatch: jest.fn().mockResolvedValue({
      candidates: [],
      onlineStreamer: null,
      distanceMinutes: null,
      offline: false,
      occupancy: null,
      message: 'ok',
      eligible: true,
      liveBookingId: null,
    }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DebugBookingController],
      providers: [
        { provide: DebugBookingService, useValue: service },
        // 控制器还注入封禁服务（本接口用不到，给空壳即可）
        { provide: DebugBanService, useValue: {} },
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
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  async function get(path: string, headers: Record<string, string> = {}) {
    return fetch(`${baseUrl}${path}`, {
      headers: { connection: 'close', ...headers },
    });
  }

  it('带 technicianId 时原样透传给服务层（撞档裁决才有输入）', async () => {
    const response = await get(
      '/api/debug-bookings/match-preview?bookingDate=2030-09-16&slotIndex=3&nickname=%E5%B0%8F%E9%B1%BC&technicianId=debug_a',
      identityHeaders('u-operator', '运营甲'),
    );

    expect(response.status).toBe(200);
    expect(service.previewMatch).toHaveBeenCalledTimes(1);
    expect(service.previewMatch).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingDate: '2030-09-16',
        slotIndex: '3',
        nickname: '小鱼',
        technicianId: 'debug_a',
      }),
    );
  });

  it('不带 technicianId 时该字段为 undefined（只回答匹配部分）', async () => {
    const response = await get(
      '/api/debug-bookings/match-preview?bookingDate=2030-09-16&slotIndex=3&nickname=%E5%B0%8F%E9%B1%BC',
      identityHeaders('u-operator', '运营甲'),
    );

    expect(response.status).toBe(200);
    expect(service.previewMatch).toHaveBeenCalledWith(
      expect.objectContaining({ technicianId: undefined }),
    );
  });
});
