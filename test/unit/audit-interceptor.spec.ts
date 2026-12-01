import { firstValueFrom, of } from 'rxjs';
import { AuditInterceptor } from '@server/modules/audit/audit.interceptor';

import { fake } from '../helpers/test-doubles';
/**
 * 审计拦截器（验收票 06 + 18-2）：
 * - bookingId 提取正则须同时认直播（/api/admin/schedule/:id）与妆造
 *   （/api/admin/makeup-bookings/:id）两个强删入口——此前妆造强删的审计行
 *   booking_id 落空串，「按预约回查谁强删的」链路断掉；
 * - DELETE 无请求体，query 里的 reason 须并入 afterState。
 */

function makeCtx(req: Record<string, unknown>) {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  };
}

async function runInterceptor(req: Record<string, unknown>) {
  const record = jest.fn().mockResolvedValue(undefined);
  const interceptor = new AuditInterceptor(fake({ record }));
  await firstValueFrom(
    interceptor.intercept(fake(makeCtx(req)), fake({ handle: () => of('ok') })).pipe(),
  );
  return record;
}

describe('AuditInterceptor — 强删审计留痕（票 06 / 18-2）', () => {
  it('妆造强删 URL：bookingId 提取自 /api/admin/makeup-bookings/:id，query.reason 入 afterState', async () => {
    const record = await runInterceptor({
      method: 'DELETE',
      url: '/api/admin/makeup-bookings/b-123?reason=%E5%BC%82%E5%B8%B8%E6%95%B0%E6%8D%AE',
      query: { reason: '异常数据' },
      body: {},
      userContext: { userId: 'u-admin', userName: '管理员' },
    });

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({
      bookingId: 'b-123',
      action: 'booking.delete',
      afterState: { reason: '异常数据' },
    });
  });

  it('直播强删 URL：行为不回归', async () => {
    const record = await runInterceptor({
      method: 'DELETE',
      url: '/api/admin/schedule/b-456?reason=x',
      query: { reason: 'x' },
      body: {},
      userContext: { userId: 'u-admin' },
    });

    expect(record.mock.calls[0][0]).toMatchObject({
      bookingId: 'b-456',
      action: 'booking.delete',
    });
  });

  it('PATCH 强改：bookingId 与 body 照常提取', async () => {
    const record = await runInterceptor({
      method: 'PATCH',
      url: '/api/admin/schedule/b-789',
      query: {},
      body: { startHour: 10 },
      userContext: { userId: 'u-admin' },
    });

    expect(record.mock.calls[0][0]).toMatchObject({
      bookingId: 'b-789',
      action: 'booking.update',
      afterState: { startHour: 10 },
    });
  });

  it('GET 不记审计', async () => {
    const record = await runInterceptor({
      method: 'GET',
      url: '/api/admin/schedule',
      query: {},
      body: {},
    });

    expect(record).not.toHaveBeenCalled();
  });
});
