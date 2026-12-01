import type { PostgresJsDatabase } from '@server/platform';
import { ConflictException } from '@nestjs/common';
import {
  claim,
  debugClaimLockKeys,
  occupants,
  type DebugClaimContext,
  type DebugOccupant,
} from '@server/common/debug-occupancy';
import type { BookingExecutor } from '@server/common/booking-lock';
import { fake } from '../helpers/test-doubles';

/**
 * 调试占用接缝的行为测试。除与另两条接缝同形的部分外，这里额外钉住三件本域特有的事：
 *
 * 1. **有占用时不自己裁决、也不直接抛**（ADR-0022）：接缝把占用者与 `reject` 交给调用方，
 *    「占住 / 挤占 / 拒绝」由 `resolveDebugSlotPriority` 决定。
 * 2. **有占用才开事务**：挤占是两写（取消占用 + 插入新单），必须原子；空档位仍只锁不事务。
 * 3. **拒绝走 `ctx.reject`**：冲突打点因此只有接缝这一个落点。
 */
function occupant(partial: Partial<DebugOccupant> = {}): DebugOccupant {
  return {
    id: 'db-1',
    bookingDate: '2026-09-01',
    technicianId: 'debug_a',
    slotIndex: 3,
    status: 'confirmed',
    createdAt: new Date('2026-09-01T00:00:00Z'),
    streamerNickname: '小鱼',
    streamerSphId: 'SPH123',
    operatorName: '赵一',
    bookedBy: 'u-1',
    ...partial,
  };
}

function fakeExecutor(rows: DebugOccupant[]) {
  let lockMode: string | null = null;
  const builder = {
    from: () => builder,
    where: () => builder,
    for: (mode: string) => {
      lockMode = mode;
      return Promise.resolve(rows);
    },
    then: (resolve: (value: DebugOccupant[]) => unknown) =>
      Promise.resolve(rows).then(resolve),
  };
  const executor = { select: () => builder };
  return { executor: fake<BookingExecutor>(executor), lockMode: () => lockMode };
}

/**
 * 假连接池。`transaction` 记录调用次数并复用同一个执行器——用例关心的是
 * 「有没有开事务、拿到的是不是事务句柄」，不是事务语义本身。
 */
function fakeDb(rows: DebugOccupant[]) {
  const { executor, lockMode } = fakeExecutor(rows);
  let transactionCalls = 0;
  const db = {
    select: () => {
      const built = executor as unknown as { select: () => unknown };
      return built.select();
    },
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      transactionCalls += 1;
      return fn(executor);
    },
    // 拒绝前的冲突打点（recordBookingConflict）需要连接池可 insert；
    // 本文件不验证打点内容，见 test/unit/booking-conflict-stat.spec.ts。
    insert: () => ({ values: () => Promise.resolve() }),
    execute: () => Promise.resolve(),
  } as unknown as PostgresJsDatabase;
  return {
    db,
    pool: executor,
    lockMode,
    transactionCalls: () => transactionCalls,
  };
}

const range = { technicianId: 'debug_a', bookingDate: '2026-09-01', slotIndex: 3 };

describe('occupants — 档期占用查询', () => {
  it('返回仍占用的预约', async () => {
    const { executor } = fakeExecutor([occupant()]);
    expect((await occupants(executor, range)).map((r) => r.id)).toEqual(['db-1']);
  });

  /**
   * 裁决要算「对方」的凭证、要通知对方运营，因此这四个字段是契约的一部分：
   * 少了它们，挤占只能在接缝外再查一次占用行（同一个事实两份读法）。
   */
  it('占用行带齐裁决与通知所需的字段', async () => {
    const { executor } = fakeExecutor([occupant()]);
    const [row] = await occupants(executor, range);
    expect(row).toMatchObject({
      streamerNickname: '小鱼',
      streamerSphId: 'SPH123',
      operatorName: '赵一',
      bookedBy: 'u-1',
    });
  });

  it('已取消的预约不算占用（调试域终态只有「已取消」，见 ADR-0001/0002）', async () => {
    const { executor } = fakeExecutor([occupant({ status: 'cancelled' })]);
    expect(await occupants(executor, range)).toEqual([]);
  });

  it('excludeId 命中时不把该条预约算作占用', async () => {
    const { executor } = fakeExecutor([
      occupant({ id: 'self' }),
      occupant({ id: 'other' }),
    ]);
    const result = await occupants(executor, range, { excludeId: 'self' });
    expect(result.map((r) => r.id)).toEqual(['other']);
  });

  it('forUpdate 为真时以排他锁模式取候选行', async () => {
    const { executor, lockMode } = fakeExecutor([occupant()]);
    await occupants(executor, range, { forUpdate: true });
    expect(lockMode()).toBe('update');
  });

  it('forUpdate 缺省时不加锁', async () => {
    const { executor, lockMode } = fakeExecutor([occupant()]);
    await occupants(executor, range);
    expect(lockMode()).toBeNull();
  });
});

describe('claim — 占住一个档期', () => {
  it('空档位：不开事务，把连接池作为执行器交给 write', async () => {
    const { db, transactionCalls } = fakeDb([]);

    const received = await claim(db, { range }, async (ctx) => {
      expect(ctx.executor).toBe(db);
      expect(ctx.occupants).toEqual([]);
      return 'ok';
    });

    expect(received).toBe('ok');
    expect(transactionCalls()).toBe(0);
  });

  it('有占用：开事务、以 for update 复查，并把占用者交给 write（不自己抛）', async () => {
    const { db, lockMode, transactionCalls } = fakeDb([occupant()]);
    const write = jest.fn(async (_ctx: DebugClaimContext) => 'decided');

    const received: unknown = await claim(db, { range }, write);

    expect(received).toBe('decided');
    expect(transactionCalls()).toBe(1);
    expect(lockMode()).toBe('update');
    expect(write).toHaveBeenCalledTimes(1);
    const ctx = write.mock.calls[0][0] as {
      occupants: DebugOccupant[];
      executor: unknown;
    };
    expect(ctx.occupants.map((row) => row.id)).toEqual(['db-1']);
    // 有占用时执行器必须是事务句柄（挤占的两写要同事务）
    expect(ctx.executor).not.toBe(db as unknown);
  });

  it('ctx.reject 抛 409（挤占失败 / 先到先得的出口）', async () => {
    const { db } = fakeDb([occupant()]);

    await expect(
      claim(db, { range }, async (ctx) => {
        ctx.reject('该档期已由线下主播优先占用');
        return 'unreachable';
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('ctx.reject 的文案原样透出（前端据此区分三档拒绝理由）', async () => {
    const { db } = fakeDb([occupant()]);

    await expect(
      claim(db, { range }, async (ctx) => {
        ctx.reject('该档期已被距直播时段更近的线下主播占用');
        return 'unreachable';
      }),
    ).rejects.toThrow('该档期已被距直播时段更近的线下主播占用');
  });
});

describe('debugClaimLockKeys — 锁键推导', () => {
  it('一天一把键（档期不跨午夜，也不需要主播维度）', () => {
    expect(debugClaimLockKeys(range)).toEqual(['debug_a:2026-09-01']);
  });
});
