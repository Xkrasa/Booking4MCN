import { ConflictException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import {
  recordBookingConflict,
  type BookingConflictPoint,
} from '@server/common/booking-conflict-stat';
import { claim as liveClaim } from '@server/common/live-occupancy';
import { claim as makeupClaim } from '@server/common/makeup-occupancy';
import { claim as debugClaim } from '@server/common/debug-occupancy';

/**
 * 冲突打点的行为测试。
 *
 * 只测外部行为：
 *   1. 打点函数写入的字段值正确；写入失败被吞，不抛出——**Promise 拒绝与同步抛错两条路径都要覆盖**。
 *   2. 三域接缝的占用拒绝发生 → 打点被调用一次且参数正确、拒绝文案不变。
 *   3. 打点写入失败（含同步抛错）→ 拒绝行为与文案完全不变（观测不引入新故障面）。
 *
 * `void` 只丢弃返回值、捕获不了同步异常，所以「只测 reject」会漏掉一整条路径——
 * 两条路径各有独立用例，且都在接缝层再验一次「拒绝仍是接缝自己的文案」。
 *
 * 口径注记：只打接缝拒绝点——妆造评分替换、直播置换分支省略 `busyMessage`，
 * 走「拿到占用者再裁决」的路径，不打点；本文件不为那条路径造用例。
 */

interface InsertCapture {
  values: BookingConflictPoint & Record<string, unknown>;
}

/**
 * 占用行按域给全形态：妆造/调试的 occupants 出口只依赖 id + status；
 * 直播的 occupants 还要在 JS 侧做绝对小时区间求交，行必须带时段字段且与目标相交。
 */
const OCCUPIED_ROWS = [
  {
    id: 'occupant-1',
    status: 'confirmed',
    bookingDate: '2026-09-20',
    startHour: 15,
    endHour: 16,
  },
];

function makeSelectBuilder(rows: unknown[]) {
  const builder: {
    from: () => unknown;
    where: () => unknown;
    for: (mode: string) => Promise<unknown[]>;
    then: (resolve: (value: unknown[]) => unknown) => Promise<unknown>;
  } = {
    from: () => builder,
    where: () => builder,
    for: () => Promise.resolve(rows),
    then: (resolve) => Promise.resolve(rows).then(resolve),
  };
  return builder;
}

/**
 * 假连接池：select 返回占用行；insert 记录打点参数（可选失败）；
 * transaction 直接执行回调（直播/妆造接缝的忙碌路径在事务回调内拒绝，
 * 但打点必须落在**外层**连接池上——用同一份捕获列表同时验证这一点）。
 */
function makeFakeDb(
  options: {
    insertShouldFail?: boolean;
    insertShouldThrowSync?: boolean;
    rows?: unknown[];
  } = {},
) {
  const inserts: InsertCapture[] = [];
  const selectBuilder = makeSelectBuilder(options.rows ?? OCCUPIED_ROWS);
  const db = {
    select: () => selectBuilder,
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    insert: () => ({
      values: (row: BookingConflictPoint & Record<string, unknown>) => {
        inserts.push({ values: row });
        // 同步抛错与异步拒绝是两条不同的路径：前者 `void` 捕获不到，只能靠 try/catch。
        if (options.insertShouldThrowSync) {
          throw new Error('insert builder exploded');
        }
        return options.insertShouldFail
          ? Promise.reject(new Error('db down'))
          : Promise.resolve();
      },
    }),
  } as unknown as PostgresJsDatabase;
  return { db, inserts };
}

describe('recordBookingConflict — 打点函数', () => {
  it('写入的字段与入参一致', () => {
    const { db, inserts } = makeFakeDb();
    recordBookingConflict(db, {
      domain: 'makeup',
      resourceKey: 'room-1',
      bookingDate: '2026-09-20',
      slotKey: '3',
    });
    expect(inserts).toHaveLength(1);
    expect(inserts[0].values).toMatchObject({
      domain: 'makeup',
      resourceKey: 'room-1',
      bookingDate: '2026-09-20',
      slotKey: '3',
    });
  });

  it('写入时显式置空被拒者身份列（US7 红线：表里不落被拒者身份）', () => {
    const { db, inserts } = makeFakeDb();
    recordBookingConflict(db, {
      domain: 'makeup',
      resourceKey: 'room-1',
      bookingDate: '2026-09-20',
      slotKey: '3',
    });
    // 库侧 `_created_by` 默认取 current_setting('app.user_id')，而打点在被拒请求的
    // 会话内执行 —— 不显式置空，落库的就是被拒者本人。断言点必须在**写入参数**上，
    // 而不是在「库侧默认值是什么」上。
    expect(inserts[0].values.createdBy).toBeNull();
  });

  it('Promise 拒绝被吞，不向调用方抛出', () => {
    const { db } = makeFakeDb({ insertShouldFail: true });
    expect(() =>
      recordBookingConflict(db, {
        domain: 'debug',
        resourceKey: 'debug_a',
        bookingDate: '2026-09-20',
        slotKey: '1',
      }),
    ).not.toThrow();
  });

  it('同步抛错同样被吞（void 捕获不了同步异常，只有 try/catch 能）', () => {
    const { db, inserts } = makeFakeDb({ insertShouldThrowSync: true });
    expect(() =>
      recordBookingConflict(db, {
        domain: 'live',
        resourceKey: 'room-1',
        bookingDate: '2026-09-20',
        slotKey: '15-16',
      }),
    ).not.toThrow();
    expect(inserts).toHaveLength(1);
  });
});

describe('三域接缝：占用拒绝即打点，打点失败不改变拒绝行为', () => {
  it('直播：拒绝 + 打点参数（slotKey = 起止小时）', async () => {
    const { db, inserts } = makeFakeDb();
    await expect(
      liveClaim(
        db,
        {
          range: { bookingDate: '2026-09-20', roomId: 'room-1', startHour: 15, endHour: 16 },
          streamer: { sphId: 'SPH1', nickname: '小鱼' },
          busyMessage: '该时段已被预约',
        },
        async () => 'unreachable',
      ),
    ).rejects.toThrow('该时段已被预约');
    expect(inserts).toHaveLength(1);
    expect(inserts[0].values).toMatchObject({
      domain: 'live',
      resourceKey: 'room-1',
      bookingDate: '2026-09-20',
      slotKey: '15-16',
    });
  });

  it('妆造：拒绝 + 打点参数（slotKey = 档位序号）', async () => {
    const { db, inserts } = makeFakeDb();
    await expect(
      makeupClaim(
        db,
        {
          range: { roomId: 'room-2', bookingDate: '2026-09-20', slotIndex: 3 },
          busyMessage: '该档位已被预约',
        },
        async () => 'unreachable',
      ),
    ).rejects.toThrow('该档位已被预约');
    expect(inserts).toHaveLength(1);
    expect(inserts[0].values).toMatchObject({
      domain: 'makeup',
      resourceKey: 'room-2',
      slotKey: '3',
    });
  });

  it('调试：拒绝 + 打点参数（resourceKey = 调试师）', async () => {
    const { db, inserts } = makeFakeDb();
    await expect(
      debugClaim(
        db,
        {
          range: { technicianId: 'debug_a', bookingDate: '2026-09-20', slotIndex: 1 },
        },
        async (ctx) => ctx.reject('该档期已被预约'),
      ),
    ).rejects.toThrow('该档期已被预约');
    expect(inserts).toHaveLength(1);
    expect(inserts[0].values).toMatchObject({
      domain: 'debug',
      resourceKey: 'debug_a',
      slotKey: '1',
    });
  });

  it('打点写入失败时，三域拒绝文案不变（观测不引入新故障面）', async () => {
    const busyMessages = ['该时段已被预约', '该档位已被预约', '该档期已被预约'];
    const { db } = makeFakeDb({ insertShouldFail: true });
    await expect(
      liveClaim(
        db,
        {
          range: { bookingDate: '2026-09-20', roomId: 'room-1', startHour: 15, endHour: 16 },
          streamer: { sphId: 'SPH1', nickname: '小鱼' },
          busyMessage: busyMessages[0],
        },
        async () => 'unreachable',
      ),
    ).rejects.toThrow(busyMessages[0]);
    await expect(
      makeupClaim(
        db,
        {
          range: { roomId: 'room-2', bookingDate: '2026-09-20', slotIndex: 3 },
          busyMessage: busyMessages[1],
        },
        async () => 'unreachable',
      ),
    ).rejects.toThrow(busyMessages[1]);
    await expect(
      debugClaim(
        db,
        {
          range: { technicianId: 'debug_a', bookingDate: '2026-09-20', slotIndex: 1 },
        },
        async (ctx) => ctx.reject(busyMessages[2]),
      ),
    ).rejects.toThrow(busyMessages[2]);
  });

  it('打点同步抛错时，直播拒绝仍是接缝自己的文案（不被原始错误顶替）', async () => {
    const { db } = makeFakeDb({ insertShouldThrowSync: true });
    await expect(
      liveClaim(
        db,
        {
          range: { bookingDate: '2026-09-20', roomId: 'room-1', startHour: 15, endHour: 16 },
          streamer: { sphId: 'SPH1', nickname: '小鱼' },
          busyMessage: '该时段已被预约',
        },
        async () => 'unreachable',
      ),
    ).rejects.toThrow('该时段已被预约');
  });
});
