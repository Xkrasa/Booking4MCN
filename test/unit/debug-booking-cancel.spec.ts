import type { PostgresJsDatabase } from '@server/platform';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { fake } from '../helpers/test-doubles';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import { resolveAdminUserIds } from '@server/common/admin-ids';
import type { CancelDebugBookingDto } from '@server/dto/debug-booking.dto';

/**
 * 取消调试预约：时间守卫、归属校验与管理员豁免。
 *
 * 时间用 jest 假时钟固定在 **2026-09-18（周五）17:00 北京时间**：
 * - 「开播前」：2026-09-26 第 1 档（15:00 开始）→ 未开始
 * - 「开播后」：2026-09-18 第 1 档（15:00 开始）→ 已开始
 * - 「已过时段」：2026-09-10 第 1 档 → 已开始且已结束
 */

const NOW_ISO = '2026-09-18T17:00:00+08:00';
const ADMIN_USER_ID = resolveAdminUserIds()[0];

const OPERATOR = { userId: 'u-operator', userName: '赵一' };
const OTHER_OPERATOR = { userId: 'u-other', userName: '李四' };
const ADMIN = { userId: ADMIN_USER_ID, userName: '管理员乙' };

const reasonDto = (reason = '主播临时停播'): CancelDebugBookingDto =>
  ({ reason }) as CancelDebugBookingDto;

function targetRow(overrides: Record<string, unknown> = {}) {
  return {
    bookingDate: '2026-09-26',
    slotIndex: 1,
    streamerNickname: '小鱼',
    streamerSphId: 'SPH123',
    bookedBy: 'u-operator',
    operatorName: '赵一',
    status: 'confirmed',
    ...overrides,
  };
}

interface Doubles {
  db: PostgresJsDatabase;
  audit: AuditService;
  setSpy: jest.Mock;
}

/** 按读取顺序供数的 drizzle 替身；update 链返回给定行并记录 set 载荷 */
function makeDoubles(input: {
  selects?: unknown[][];
  updatedRows?: unknown[];
}): Doubles {
  let selectIndex = 0;
  const node = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {};
    const passthrough = () => chain;
    Object.assign(chain, {
      from: passthrough,
      where: passthrough,
      leftJoin: passthrough,
      orderBy: passthrough,
      limit: passthrough,
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(rows).then(resolve),
    });
    return chain;
  };

  const setSpy = jest.fn();
  const updatedRows = input.updatedRows ?? [{ id: 'bk-1' }];
  const db = fake<PostgresJsDatabase>({
    select: () => {
      const rows = input.selects?.[selectIndex] ?? [];
      selectIndex += 1;
      return node(rows);
    },
    update: () => ({
      set: (values: unknown) => {
        setSpy(values);
        return {
          where: () => ({
            returning: async () => updatedRows,
          }),
        };
      },
    }),
  });

  return {
    db,
    audit: fake<AuditService>({ record: async () => ({}) }),
    setSpy,
  };
}

function makeService(doubles: Doubles): DebugBookingService {
  return new DebugBookingService(
    doubles.db,
    fake<RoomMaintenanceService>({
      assertDebugSlotOpen: async () => undefined,
      listPausedDebugSlots: async () => [],
    }),
    doubles.audit,
    fake<OutboxService>({
      enqueue: async () => ({ inserted: true }),
      enqueueText: OutboxService.prototype.enqueueText,
    }),
    fake<FeishuOpenIdResolver>({
      resolveStaffOpenId: async (staff) => ({
        openId: staff.openId?.trim() || null,
        source: 'fallback',
      }),
    }),
    new DebugBanService(doubles.db, doubles.audit),
  );
}

describe('取消调试预约 - 时间步进', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('① 开播前：运营可取消成功', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const res = await makeService(doubles).cancelBooking(
      'bk-1',
      reasonDto(),
      OPERATOR,
    );
    expect(res).toEqual({ id: 'bk-1', status: 'cancelled', message: '已取消' });
  });

  it('② 开播后：运营被拒（客户端错误）', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ bookingDate: '2026-09-18' })]],
    });
    await expect(
      makeService(doubles).cancelBooking('bk-1', reasonDto(), OPERATOR),
    ).rejects.toThrow(BadRequestException);
    await expect(
      makeService(
        makeDoubles({ selects: [[targetRow({ bookingDate: '2026-09-18' })]] }),
      ).cancelBooking('bk-1', reasonDto(), OPERATOR),
    ).rejects.toThrow('该档期已开始，不可取消');
  });

  it('③ 已过时段：运营被拒，而管理员豁免时间限制并可成功', async () => {
    const past = targetRow({ bookingDate: '2026-09-10' });

    await expect(
      makeService(makeDoubles({ selects: [[past]] })).cancelBooking(
        'bk-1',
        reasonDto(),
        OPERATOR,
      ),
    ).rejects.toThrow('该档期已开始，不可取消');

    const adminDoubles = makeDoubles({ selects: [[past]] });
    const res = await makeService(adminDoubles).cancelBooking(
      'bk-1',
      reasonDto('清理周五拨测残留'),
      ADMIN,
    );
    expect(res).toEqual({ id: 'bk-1', status: 'cancelled', message: '已强制取消' });
  });

  it('③ 附带：取消不写入任何履约判定，因此不可能被计为爽约', async () => {
    const doubles = makeDoubles({ selects: [[targetRow({ bookingDate: '2026-09-10' })]] });
    await makeService(doubles).cancelBooking('bk-1', reasonDto(), ADMIN);

    const payload = doubles.setSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual([
      'cancelReason',
      'status',
      'updatedAt',
      'updatedBy',
    ]);
    // 爽约的判定依据是 verdict + attribution，取消路径完全不碰它们
    expect(payload).not.toHaveProperty('verdict');
    expect(payload).not.toHaveProperty('attribution');
  });

  it('管理员取消的原因带「管理员强制取消」前缀，便于事后追溯', async () => {
    const doubles = makeDoubles({ selects: [[targetRow({ bookingDate: '2026-09-10' })]] });
    await makeService(doubles).cancelBooking('bk-1', reasonDto('平账'), ADMIN);
    const payload = doubles.setSpy.mock.calls[0][0] as { cancelReason: string };
    expect(payload.cancelReason).toBe('管理员强制取消：平账');
  });
});

describe('取消调试预约 - 守卫与归属', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('取消原因必填（空白不算）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await expect(
      makeService(doubles).cancelBooking('bk-1', reasonDto('   '), OPERATOR),
    ).rejects.toThrow('请填写取消原因');
  });

  it('预约不存在时返回 404', async () => {
    const doubles = makeDoubles({ selects: [[]] });
    await expect(
      makeService(doubles).cancelBooking('bk-x', reasonDto(), OPERATOR),
    ).rejects.toThrow(NotFoundException);
  });

  it('已取消的档期再次取消 → 明确拒绝而非 500', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ status: 'cancelled' })]],
    });
    await expect(
      makeService(doubles).cancelBooking('bk-1', reasonDto(), OPERATOR),
    ).rejects.toThrow('当前预约状态不可取消');
  });

  it('非归属运营取消他人档期 → 403', async () => {
    // 第 2 次读：数仓责任运营查询返回空 → 归属不成立
    const doubles = makeDoubles({ selects: [[targetRow()], []] });
    await expect(
      makeService(doubles).cancelBooking('bk-1', reasonDto(), OTHER_OPERATOR),
    ).rejects.toThrow(ForbiddenException);
  });

  it('时间守卫先于归属校验：已开始时，非归属者也得到「已开始」而非「无权」', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ bookingDate: '2026-09-18' })]],
    });
    await expect(
      makeService(doubles).cancelBooking('bk-1', reasonDto(), OTHER_OPERATOR),
    ).rejects.toThrow('该档期已开始，不可取消');
  });

  it('锁外被抢先取消时返回冲突，而不是 500', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow()]],
      updatedRows: [],
    });
    await expect(
      makeService(doubles).cancelBooking('bk-1', reasonDto(), OPERATOR),
    ).rejects.toThrow(ConflictException);
  });

  it('成功取消后写审计（booking.cancel）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const recordSpy = jest.spyOn(doubles.audit, 'record');
    await makeService(doubles).cancelBooking('bk-1', reasonDto(), OPERATOR);
    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(recordSpy.mock.calls[0][0]).toMatchObject({
      bookingId: 'bk-1',
      action: 'booking.cancel',
      afterState: { status: 'cancelled' },
    });
  });
});
