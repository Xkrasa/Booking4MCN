import type { PostgresJsDatabase } from '@server/platform';
import { ConflictException } from '@nestjs/common';
import {
  claim,
  makeupClaimLockKeys,
  occupants,
  type MakeupOccupant,
} from '@server/common/makeup-occupancy';
import type { BookingExecutor } from '@server/common/booking-lock';
import { fake } from '../helpers/test-doubles';

/**
 * 妆造占用接缝的行为测试：占用查询（读）、占住档位（写）、锁键。
 *
 * 只断言外部可见行为。唯一例外与直播接缝一致：`forUpdate` 没有返回值投影，
 * 只能靠假执行器公开的 `lockMode()` 去证——这是仓库显式授权的例外。
 */
function occupant(partial: Partial<MakeupOccupant> = {}): MakeupOccupant {
  return {
    id: 'mb-1',
    artistName: '妆造师甲',
    associatedSphId: 'sph-a',
    associatedNickname: '主播甲',
    bookedBy: 'u-1',
    status: 'confirmed',
    createdAt: new Date('2026-09-01T00:00:00Z'),
    ...partial,
  };
}

function fakeExecutor(rows: MakeupOccupant[]) {
  let lockMode: string | null = null;
  const builder = {
    from: () => builder,
    where: () => builder,
    for: (mode: string) => {
      lockMode = mode;
      return Promise.resolve(rows);
    },
    then: (resolve: (value: MakeupOccupant[]) => unknown) =>
      Promise.resolve(rows).then(resolve),
  };
  const executor = { select: () => builder };
  return { executor: fake<BookingExecutor>(executor), lockMode: () => lockMode };
}

/** 只实现 claim 需要的那一半：`transaction` 直接把事务句柄交给回调 */
function fakeDb(rows: MakeupOccupant[]) {
  const { executor, lockMode } = fakeExecutor(rows);
  const db = {
    transaction: (cb: (tx: BookingExecutor) => Promise<unknown>) => cb(executor),
    // 接缝忙碌拒绝前的冲突打点（recordBookingConflict）需要外层连接池可 insert；
    // 本文件不验证打点内容，见 test/unit/booking-conflict-stat.spec.ts。
    insert: () => ({ values: () => Promise.resolve() }),
  } as unknown as PostgresJsDatabase;
  return { db, tx: executor, lockMode };
}

const range = { roomId: 'makeup-1', bookingDate: '2026-09-01', slotIndex: 3 };

describe('occupants — 档位占用查询', () => {
  it('返回仍占用的占用者', async () => {
    const { executor } = fakeExecutor([occupant()]);
    const result = await occupants(executor, range);
    expect(result.map((r) => r.id)).toEqual(['mb-1']);
  });

  it('已取消 / 被替换的预约不算占用（终态不再占档，见 ADR-0001）', async () => {
    const { executor } = fakeExecutor([
      occupant({ id: 'cancelled-one', status: 'cancelled' }),
      occupant({ id: 'replaced-one', status: 'replaced' }),
    ]);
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

  it('forUpdate 缺省时不加锁（预检路径不占用行锁）', async () => {
    const { executor, lockMode } = fakeExecutor([occupant()]);
    await occupants(executor, range);
    expect(lockMode()).toBeNull();
  });
});

describe('claim — 占住一个档位', () => {
  it('锁内复查发现占用者时抛调用方给的文案', async () => {
    const { db } = fakeDb([occupant()]);
    const write = jest.fn();

    await expect(
      claim(db, { range, busyMessage: '该档位刚被预约，请刷新后重试' }, write),
    ).rejects.toThrow(ConflictException);

    // 忙的路径不该把事务交给 write —— 否则「忙了还照写」这种失败模式会回来
    expect(write).not.toHaveBeenCalled();
  });

  it('锁内复查以排他锁取行（并发双插的防线）', async () => {
    const { db, lockMode } = fakeDb([]);
    await claim(db, { range, busyMessage: 'x' }, async () => undefined);
    expect(lockMode()).toBe('update');
  });

  it('省略 busyMessage 时把占用者交给 write 自行裁决（评分替换分支）', async () => {
    const { db } = fakeDb([occupant({ id: 'occupant-1' })]);

    const seen = await claim(db, { range }, async ({ occupants: found }) =>
      found.map((o) => o.id),
    );

    expect(seen).toEqual(['occupant-1']);
  });

  it('无占用时 write 收到空数组与事务句柄', async () => {
    const { db, tx } = fakeDb([]);

    const received = await claim(db, { range, busyMessage: 'x' }, async (ctx) => {
      expect(ctx.occupants).toEqual([]);
      expect(ctx.executor).toBe(tx);
      return 'inserted';
    });

    expect(received).toBe('inserted');
  });
});

describe('makeupClaimLockKeys — 锁键推导', () => {
  it('一天一把键（档位不跨午夜，也不需要主播维度）', () => {
    expect(makeupClaimLockKeys(range)).toEqual(['makeup-1:2026-09-01']);
  });
});
