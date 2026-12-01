import {
  decideApprovalStatus,
  liveClaimLockKeys,
  occupants,
  type LiveOccupant,
} from '@server/common/live-occupancy';
import type { BookingExecutor } from '@server/common/booking-lock';
import { fake } from '../helpers/test-doubles';

/**
 * 直播占用接缝的行为测试，分三块：
 *
 * 1. `occupants`（读）—— 用一个假执行器喂候选行，断言返回哪些行。
 *    只断言外部可见行为（返回了哪些行），**不断言 SQL 文本、不断言调用次数**：
 *    状态集合、前后三天窗口由类型与复查保证，SQL 条件本身需要真实数据库才能覆盖。
 *    唯一例外：`forUpdate` 没有任何返回值投影，无法按行为断言。假执行器把「被以何种
 *    模式取行」公开为状态（`lockMode()`），断言该公开状态——这是仓库显式授权的唯一例外。
 * 2. `decideApprovalStatus`（纯函数）—— 这条规则此前内联在创建路径里，没有任何测试。
 * 3. `liveClaimLockKeys`（键推导）—— 键集是并发安全的前提，尤其「跨午夜要锁两天」。
 */
function candidate(partial: Partial<LiveOccupant>): LiveOccupant {
  return {
    id: 'b-x',
    bookingDate: '2026-08-20',
    startHour: 10,
    endHour: 12,
    streamerNickname: '主播甲',
    streamerSphId: 'sph-a',
    operatorName: '运营甲',
    status: 'confirmed',
    bookedBy: 'u-1',
    createdAt: new Date('2026-08-01T00:00:00Z'),
    ...partial,
  };
}

/**
 * 假执行器：链式 select/from/where 自身可 await（模拟 drizzle 查询构建器）；
 * `for('update')` 亦返回同一批行，并把加锁模式记录为自己的公开状态。
 */
function fakeExecutor(rows: LiveOccupant[]) {
  let lockMode: string | null = null;
  const builder = {
    from: () => builder,
    where: () => builder,
    for: (mode: string) => {
      lockMode = mode;
      return Promise.resolve(rows);
    },
    then: (resolve: (value: LiveOccupant[]) => unknown) =>
      Promise.resolve(rows).then(resolve),
  };
  const executor = { select: () => builder };
  return { executor: fake<BookingExecutor>(executor), lockMode: () => lockMode };
}

const target = {
  roomId: 'room-1',
  bookingDate: '2026-08-20',
  startHour: 11,
  endHour: 13,
};

describe('occupants — 占用的跨日查询', () => {
  it('只返回与目标时段相交的候选预约', async () => {
    const { executor } = fakeExecutor([
      candidate({ id: 'overlap', startHour: 10, endHour: 12 }),
      candidate({ id: 'disjoint', startHour: 14, endHour: 16 }),
    ]);

    const result = await occupants(executor, target);

    expect(result.map((r) => r.id)).toEqual(['overlap']);
  });

  it('目标跨午夜时，次日凌晨的候选预约算作相交', async () => {
    const { executor } = fakeExecutor([
      candidate({ id: 'next-day-early', bookingDate: '2026-08-21', startHour: 1, endHour: 5 }),
    ]);

    const result = await occupants(executor, {
      ...target,
      startHour: 22,
      endHour: 2,
    });

    expect(result.map((r) => r.id)).toEqual(['next-day-early']);
  });

  it('首尾相接不算相交', async () => {
    const { executor } = fakeExecutor([
      candidate({ id: 'touching', startHour: 13, endHour: 15 }),
    ]);

    const result = await occupants(executor, target);

    expect(result).toEqual([]);
  });

  it('excludeId 命中时不把该条预约算作冲突', async () => {
    const { executor } = fakeExecutor([
      candidate({ id: 'self', startHour: 10, endHour: 12 }),
      candidate({ id: 'other', startHour: 10, endHour: 12 }),
    ]);

    const result = await occupants(executor, target, { excludeId: 'self' });

    expect(result.map((r) => r.id)).toEqual(['other']);
  });

  it('forUpdate 为真时以排他锁模式取候选行', async () => {
    const { executor, lockMode } = fakeExecutor([
      candidate({ id: 'overlap', startHour: 10, endHour: 12 }),
    ]);

    await occupants(executor, target, { forUpdate: true });

    expect(lockMode()).toBe('update');
  });

  it('forUpdate 缺省时不加锁（预检路径不占用行锁）', async () => {
    const { executor, lockMode } = fakeExecutor([
      candidate({ id: 'overlap', startHour: 10, endHour: 12 }),
    ]);

    await occupants(executor, target);

    expect(lockMode()).toBeNull();
  });

  it('待审批的候选预约算冲突（占用 = 非终态，见 ADR-0001）', async () => {
    const { executor } = fakeExecutor([
      candidate({ id: 'pending-one', status: 'pending_approval', startHour: 10, endHour: 12 }),
    ]);

    const result = await occupants(executor, target);

    expect(result.map((r) => r.id)).toEqual(['pending-one']);
  });

  it('已取消与被替换的候选预约不算冲突（终态不再占用时段）', async () => {
    const { executor } = fakeExecutor([
      candidate({ id: 'cancelled-one', status: 'cancelled', startHour: 10, endHour: 12 }),
      candidate({ id: 'replaced-one', status: 'replaced', startHour: 10, endHour: 12 }),
    ]);

    const result = await occupants(executor, target);

    expect(result).toEqual([]);
  });
});

describe('decideApprovalStatus — 单场或单天累计超过 6 小时需审批', () => {
  it('单场未超且累计未超 → 直接确认', () => {
    expect(decideApprovalStatus(3, 0)).toBe('confirmed');
    expect(decideApprovalStatus(2, 3)).toBe('confirmed');
  });

  it('恰好 6 小时不算超（边界：> 而非 >=）', () => {
    expect(decideApprovalStatus(6, 0)).toBe('confirmed');
    expect(decideApprovalStatus(3, 3)).toBe('confirmed');
  });

  it('单场超过 6 小时 → 待审批', () => {
    expect(decideApprovalStatus(6.5, 0)).toBe('pending_approval');
    expect(decideApprovalStatus(7, 0)).toBe('pending_approval');
  });

  it('单场未超但累计跨过 6 小时 → 待审批', () => {
    expect(decideApprovalStatus(3, 4)).toBe('pending_approval');
    expect(decideApprovalStatus(0.5, 6)).toBe('pending_approval');
  });
});

describe('liveClaimLockKeys — 锁键推导', () => {
  const base = {
    range: { roomId: 'room-B1', bookingDate: '2026-09-01', startHour: 14, endHour: 20 },
    streamer: { sphId: 'SPH1', nickname: '小鱼' },
  };

  it('当天内时段仅生成单日房间键（+ 主播当日累计键）', () => {
    expect(liveClaimLockKeys(base)).toEqual([
      'room-B1:2026-09-01',
      'daily:sph:SPH1:2026-09-01',
      'daily:nick:小鱼:2026-09-01',
    ]);
  });

  it('跨午夜时段生成当日与次日两把房间键', () => {
    const keys = liveClaimLockKeys({
      ...base,
      range: { ...base.range, startHour: 22, endHour: 2 },
    });
    expect(keys).toContain('room-B1:2026-09-01');
    expect(keys).toContain('room-B1:2026-09-02');
  });

  it('改签时新时段与原时段的房间键都进锁集（只锁新时段会让交错改签挪成重叠）', () => {
    const keys = liveClaimLockKeys({
      ...base,
      previousRange: {
        roomId: 'room-A1',
        bookingDate: '2026-09-05',
        startHour: 10,
        endHour: 12,
      },
    });
    expect(keys).toContain('room-B1:2026-09-01');
    expect(keys).toContain('room-A1:2026-09-05');
  });

  it('extraLockKeys 并入锁集（联合预约锁妆造房间的过渡参数）', () => {
    const keys = liveClaimLockKeys({ ...base, extraLockKeys: ['makeup-M1:2026-09-01'] });
    expect(keys).toContain('makeup-M1:2026-09-01');
  });

  it('占位 SPH ID（新人试播）不参与按 SphID 的累计键，只留昵称键', () => {
    const keys = liveClaimLockKeys({
      ...base,
      streamer: { sphId: 'NEW_STREAMER', nickname: '小鱼' },
    });
    expect(keys.some((k) => k.startsWith('daily:sph:'))).toBe(false);
    expect(keys).toContain('daily:nick:小鱼:2026-09-01');
  });
});
