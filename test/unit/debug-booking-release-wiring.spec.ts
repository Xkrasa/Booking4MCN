import { liveBooking, liveRoom, streamerScore, debugBooking } from '@server/database/schema';
import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import { notifyInvalidatedDebugBookings } from '@server/common/debug-booking-invalidation';
import { fake } from '../helpers/test-doubles';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { resolveOperatorOpenId } from '@server/common/operator-notify';

// 释放函数换成"会记录调用、但执行真实实现"的替身：既能证明入口被真实触达，又不失去真实行为
jest.mock('@server/common/debug-booking-invalidation', () => {
  const actual = jest.requireActual('@server/common/debug-booking-invalidation');
  return {
    ...actual,
    notifyInvalidatedDebugBookings: jest.fn(actual.notifyInvalidatedDebugBookings),
  };
});

/**
 * ADR-0005 的**主动层联动**断言（工单 08）。
 *
 * 这组用例刻意不做孤立单测：释放逻辑虽是独立函数，但真正的风险是"孤立单测全绿、生产脱靶"，
 * 所以这里**用真服务驱动真实链路**（直播取消 / 置换 / 管理员改时段 / 审批驳回），
 * 断言外部可见结果——`debug_booking` 上确实出现了"系统自动释放"的写入，或明确没有。
 *
 * 同时把释放函数换成"会记录调用、但执行真实实现"的替身：既能证明入口被触达，
 * 又不会让用例失去真实行为。
 *
 * 假执行器的设计（沿用 `booking-conflict-wiring.spec.ts` 的思路，并补两处必需能力）：
 *   1. **按表键控**：服务层会查多张表，按表喂行，避免"别的查询拿到不该拿的行"而假通过。
 *   2. **点查与列表分离**：`limit()` 侧喂点查（按 id 取目标预约），`then` 侧喂列表查询
 *      （资格重评估、冲突查询）。这是本文件不可或缺的一点——同一个 `live_booking` 表上，
 *      "被取消的那条目标预约"与"是否还有另一条在册预约"是两个不同的问题。
 *   3. **行对象共享**：把同一个行对象同时喂进两套行表，`set` 的变更对所有侧可见，
 *      从而忠实模拟"事务提交后世界已经变了"。
 *   4. **列表侧剔除终态行**：真实 SQL 有 `status IN (非终态)`，这里显式模拟，
 *      否则资格重评估会看到真实查询根本不会返回的行。
 */

const FROZEN = new Date('2026-09-10T15:00:00+08:00'); // 周四 15:00，避开周五让步窗口
const FRIDAY_WINDOW = new Date('2026-09-11T17:00:00+08:00'); // 周五让步窗口内
const BOOKING_DATE = '2026-09-10';

const TERMINAL = new Set(['cancelled', 'replaced', 'rejected', 'lifted']);

const INVALIDATION_FRAGMENT = '关联直播间已失效';

type LiveDeps = ConstructorParameters<typeof LiveBookingService>;
type AdminDeps = ConstructorParameters<typeof AdminScheduleService>;

function fakeBookingDb() {
  /** 点查：`limit(1)` 按 id 取单条（目标预约） */
  const pointRows = new Map<unknown, unknown[]>();
  /** 列表查询：资格重评估、冲突查询等不带 limit 的查询 */
  const listRows = new Map<unknown, unknown[]>();
  const writes: Array<{ table: unknown; values: Record<string, unknown> }> = [];

  /**
   * 是否把写入应用到行对象上（模拟"事务提交后世界已经变了"）。
   * 默认关闭：假执行器无法解析 `where`，若默认开启会把同表**所有**行一起改掉，
   * 让"取消 A 不该影响 B"这类断言失去意义。需要状态流转的用例显式打开。
   */
  const state = { mutateOnWrite: false };

  const raw = (map: Map<unknown, unknown[]>, table: unknown) => map.get(table) ?? [];
  /** 模拟真实 SQL 里由 WHERE 完成的过滤：终态行、以及已判定履约的调试预约都不该被看到 */
  const visible = (map: Map<unknown, unknown[]>, table: unknown) =>
    raw(map, table).filter((row) => {
      const { status, verdict } = row as { status?: string; verdict?: string | null };
      if (status && TERMINAL.has(status)) return false;
      if (verdict !== undefined && verdict !== null) return false;
      return true;
    });

  function makeExecutor() {
    let table: unknown = null;
    const builder: Record<string, unknown> = {
      from: (target: unknown) => {
        table = target;
        return builder;
      },
      leftJoin: () => builder,
      where: () => builder,
      orderBy: () => builder,
      limit: () => Promise.resolve(visible(pointRows, table)),
      for: () => Promise.resolve(visible(listRows, table)),
      values: () => builder,
      set: (values: Record<string, unknown>) => {
        writes.push({ table, values });
        if (state.mutateOnWrite) {
          for (const row of [...raw(pointRows, table), ...raw(listRows, table)]) {
            Object.assign(row as object, values);
          }
        }
        return builder;
      },
      returning: () =>
        Promise.resolve(
          [...raw(pointRows, table), ...raw(listRows, table)].map((row) => ({
            id: (row as { id?: string }).id ?? 'affected',
            associatedNickname:
              (row as { associatedNickname?: string }).associatedNickname ?? '',
            associatedSphId: (row as { associatedSphId?: string }).associatedSphId ?? '',
          })),
        ),
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(visible(listRows, table)).then(resolve),
    };
    return {
      select: () => builder,
      update: (target: unknown) => {
        table = target;
        return builder;
      },
      insert: (target: unknown) => {
        table = target;
        return builder;
      },
      execute: () => Promise.resolve([]),
    };
  }

  const executor = makeExecutor();
  const db = {
    select: executor.select,
    update: executor.update,
    insert: executor.insert,
    execute: executor.execute,
    transaction: (cb: (handle: unknown) => Promise<unknown>) => cb(executor),
  };

  return { db, pointRows, listRows, writes, state };
}

type Store = ReturnType<typeof fakeBookingDb>;

/** 取出对某张表的写入（按表筛选，忽略其它表的写入） */
const writesTo = (store: Store, table: unknown) =>
  store.writes.filter((write) => write.table === table);

function liveHarness() {
  const store = fakeBookingDb();
  // 房间有效性守卫（票 09）会经 limit 点查 liveRoom——喂一间在用直播间
  store.pointRows.set(liveRoom, [{ name: '直播间B', active: true }]);
  const enqueue = jest.fn(async () => ({ inserted: true }));
  const auditRecord = jest.fn(async () => ({}));
  const externalStreamer = fake<LiveDeps[2]>({
    getOperatorNameBySphId: jest.fn(async () => null),
    getLiveScoreMap: jest.fn(async () => new Map<string, { score: number }>()),
  });
  // 出箱替身复用真实的共享入口：既记录入队、又保留真实的载荷构造
  const outboxService = fake<LiveDeps[1]>({
    enqueue,
    enqueueText: OutboxService.prototype.enqueueText,
  });
  // 取消路径改为强制留痕（recordRequired 接事务句柄），替身两套入口并存
  const auditService = fake<LiveDeps[7]>({ record: auditRecord, recordRequired: auditRecord });
  const service = new LiveBookingService(
    store.db as unknown as LiveDeps[0],
    outboxService,
    externalStreamer,
    fake<LiveDeps[3]>({
      assertLiveHoursOpen: jest.fn(async () => undefined),
      assertMakeupSlotOpen: jest.fn(async () => undefined),
      assertMakeupArtistOpen: jest.fn(async () => undefined),
    }),
    fake<LiveDeps[4]>({}),
    fake<LiveDeps[5]>({}),
    fake<LiveDeps[6]>({ listMonthlyLiveAttendanceRecords: jest.fn(async () => []) }),
    auditService,
  );
  return {
    service,
    enqueue,
    auditRecord,
    externalStreamer,
    auditService,
    outboxService,
    ...store,
  };
}

function adminHarness() {
  const store = fakeBookingDb();
  const enqueue = jest.fn(async () => ({ inserted: true }));
  const auditRecord = jest.fn(async () => ({}));
  const outboxService = fake<AdminDeps[2]>({
    enqueue,
    enqueueText: OutboxService.prototype.enqueueText,
  });
  const auditService = fake<AdminDeps[3]>({ record: auditRecord });
  const service = new AdminScheduleService(
    store.db as unknown as AdminDeps[0],
    fake<AdminDeps[1]>({ getOperatorNameBySphId: jest.fn(async () => null) }),
    outboxService,
    auditService,
    fake<AdminDeps[4]>({
      getBlocksForDates: jest.fn(async () => ({})),
      findLiveHoursOverlap: jest.fn(async () => null),
    }),
  );
  return {
    service,
    enqueue,
    auditRecord,
    auditService,
    outboxService,
    ...store,
  };
}

/** 一条进行中的直播预约（点查侧的目标） */
function liveRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'live-1',
    roomId: 'room-1',
    bookingDate: BOOKING_DATE,
    startHour: 15,
    endHour: 16,
    streamerNickname: '小鱼',
    streamerSphId: 'sph-a',
    operatorName: '赵一',
    bookedBy: 'u-1',
    status: 'confirmed',
    bookingType: 'streamer',
    roomName: '直播间A',
    ...overrides,
  };
}

/**
 * 一条待释放的调试预约（列表侧候选）。
 * 取第 4 档（18:00-19:00）：冻结时钟在 15:00，档期**尚未开始**——
 * 已开始的档期按设计不释放（它已进入履约过程，公平性由调试确认的兜底保证）。
 */
function debugRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bk-debug-1',
    bookingDate: BOOKING_DATE,
    slotIndex: 4,
    slotName: '第4档 18:00-19:00',
    streamerNickname: '小鱼',
    streamerSphId: 'sph-a',
    operatorName: '赵一',
    status: 'confirmed',
    verdict: null,
    ...overrides,
  };
}

const releaseMock = notifyInvalidatedDebugBookings as unknown as jest.Mock;
const actualNotify = jest.requireActual<{
  notifyInvalidatedDebugBookings: typeof notifyInvalidatedDebugBookings;
}>('@server/common/debug-booking-invalidation').notifyInvalidatedDebugBookings;

describe('ADR-0005 主动层联动：直播预约失效 → 调试预约重新评估', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
    releaseMock.mockClear();
  });
  afterEach(() => jest.useRealTimers());

  describe('重评估函数本身（边界口径）', () => {
    const depsOf = (harness: Store & { auditService: unknown; outboxService: unknown }) => ({
      db: harness.db,
      auditService: harness.auditService,
      outboxService: harness.outboxService,
    });

    it('档期尚未开始且资格不再成立 → 不取消，只返回受影响清单', async () => {
      const harness = liveHarness();
      harness.listRows.set(debugBooking, [debugRow()]);

      const released = await actualNotify(fake(depsOf(harness)), {
        nickname: '小鱼',
        sphId: 'sph-a',
        affectedDates: [BOOKING_DATE],
        reason: '对应的直播间预约已取消',
      });

      expect(released).toHaveLength(1);
      const write = writesTo(harness, debugBooking)[0];
      expect(writesTo(harness, debugBooking)).toHaveLength(0);
      
    });

    it('档期已开始 → 不释放（改由调试确认的兜底判定负责免责）', async () => {
      jest.setSystemTime(new Date('2026-09-10T20:00:00+08:00'));
      const harness = liveHarness();
      harness.listRows.set(debugBooking, [debugRow()]);

      const released = await actualNotify(fake(depsOf(harness)), {
        nickname: '小鱼',
        affectedDates: [BOOKING_DATE],
        reason: '对应的直播间预约已取消',
      });

      expect(released).toHaveLength(0);
      expect(writesTo(harness, debugBooking)).toHaveLength(0);
    });

    it('已有履约判定的档期 → 不释放（不污染历史）', async () => {
      const harness = liveHarness();
      harness.listRows.set(debugBooking, [debugRow({ verdict: 'normal' })]);

      await actualNotify(fake(depsOf(harness)), {
        nickname: '小鱼',
        affectedDates: [BOOKING_DATE],
        reason: '对应的直播间预约已取消',
      });

      // 真实 SQL 会按 verdict IS NULL 过滤；这里喂入已判定的行，断言不会写入
      expect(
        writesTo(harness, debugBooking).filter(
          (write) => write.values.status === 'cancelled',
        ),
      ).toHaveLength(0);
    });

    it('缺少主播身份 → 直接返回，不查库', async () => {
      const harness = liveHarness();
      harness.listRows.set(debugBooking, [debugRow()]);

      const released = await actualNotify(fake(depsOf(harness)), {
        nickname: '   ',
        affectedDates: [BOOKING_DATE],
        reason: '对应的直播间预约已取消',
      });

      expect(released).toHaveLength(0);
      expect(writesTo(harness, debugBooking)).toHaveLength(0);
    });
  });

  describe('取消链路', () => {
    it('直播预约被取消 → 调试预约保持原状，只通报关联直播间已失效', async () => {
      const harness = liveHarness();
      const target = liveRow();
      const debug = debugRow();
      // 点查侧：目标直播预约；列表侧：待释放的调试预约（且已无其它在册直播预约）
      harness.pointRows.set(liveBooking, [target]);
      harness.listRows.set(debugBooking, [debug]);

      await harness.service.cancelBooking('live-1', 'u-1', '临时调整', '赵一');

      expect(releaseMock).toHaveBeenCalledTimes(1);
      expect(releaseMock.mock.calls[0][1]).toMatchObject({
        nickname: '小鱼',
        sphId: 'sph-a',
        reason: expect.stringContaining('取消'),
      });

      const debugWrites = writesTo(harness, debugBooking).filter(
        (write) => write.values.status === 'cancelled',
      );
      expect(debugWrites).toHaveLength(0);
      

      // 释放必须让对方知情，否则运营会在不知情下未到场。
      // 断言到**通道、收件人、幂等键**，不只断言正文：只测正文的话，
      // 出箱形状（topic / 幂等键 / 收件人解析）的回归会漏网。
      const releaseCalls = (
        harness.enqueue.mock.calls as unknown as Array<
          [string, { text?: string }, Record<string, unknown>]
        >
      ).filter((call) =>
        String(call[1]?.text ?? '').includes('关联直播间已失效'),
      );
      expect(releaseCalls).toHaveLength(1);
      const [topic, payload, options] = releaseCalls[0] as [
        string,
        { receiver_open_ids: string[]; text: string },
        { idempotencyKey: string; relatedBookingId?: string },
      ];
      expect(topic).toBe('feishu.openapi_text');
      expect(payload.receiver_open_ids).toEqual([
        resolveOperatorOpenId(debugRow().operatorName),
      ]);
      // 幂等键按**预约维度**固定：重放/重复释放不会重复打扰
      expect(options.idempotencyKey).toBe('debug_booking_live_invalidated:bk-debug-1');
      expect(options.relatedBookingId).toBe('bk-debug-1');

      // 审计留痕（释放那一条）
      // 通报层不改状态、不写审计（唯一写审计的是直播域自己的取消动作）
    });

    it('该主播仍有另一条重叠的在册直播预约 → 不释放', async () => {
      const harness = liveHarness();
      harness.pointRows.set(liveBooking, [liveRow()]);
      harness.listRows.set(debugBooking, [debugRow()]);
      // 另一条同主播、同时段重叠的在册预约：调试资格依然成立
      harness.listRows.set(liveBooking, [
        liveRow({
          id: 'live-other',
          startHour: 17,
          endHour: 20,
          status: 'confirmed',
        }),
      ]);

      await harness.service.cancelBooking('live-1', 'u-1', '临时调整', '赵一');

      expect(
        writesTo(harness, debugBooking).filter(
          (write) => write.values.status === 'cancelled',
        ),
      ).toHaveLength(0);
    });
  });

  describe('管理员改时段链路', () => {
    it('改时段使资格失效 → 调试预约被释放（原日期与新日期都重评估）', async () => {
      const harness = adminHarness();
      harness.pointRows.set(liveBooking, [liveRow({ startHour: 16, endHour: 18 })]);
      harness.pointRows.set(liveRoom, [{ id: 'room-1', active: true }]);
      harness.listRows.set(debugBooking, [debugRow()]);

      await harness.service.updateBooking(
        'live-1',
        { startHour: 20, endHour: 22 },
        'u-admin',
        '管理员乙',
      );

      expect(releaseMock).toHaveBeenCalledTimes(1);
      const releaseCall = releaseMock.mock.calls[0][1] as { affectedDates: string[] };
      // 前后一天都要评估（跨午夜），至少必须覆盖预约当日
      expect(releaseCall.affectedDates).toContain(BOOKING_DATE);

      // 不再取消：调试预约保持原状（ADR-0022 决策 5）
      expect(writesTo(harness, debugBooking)).toHaveLength(0);
    });
  });

  describe('审批驳回链路', () => {
    it('待审批的直播预约被驳回 → 依据它建立的调试资格不再成立，释放调试预约', async () => {
      const harness = adminHarness();
      harness.pointRows.set(liveBooking, [liveRow({ status: 'pending_approval' })]);
      harness.listRows.set(debugBooking, [debugRow()]);

      await harness.service.approveBooking('live-1', 'reject', 'u-admin', '管理员乙', '资质不符');

      expect(releaseMock).toHaveBeenCalledTimes(1);
      expect(releaseMock.mock.calls[0][1]).toMatchObject({
        nickname: '小鱼',
        reason: expect.stringContaining('驳回'),
      });
      // 不再取消：调试预约保持原状（ADR-0022 决策 5）
      expect(writesTo(harness, debugBooking)).toHaveLength(0);
    });
  });

  describe('置换链路（既有实现此前完全没有级联）', () => {
    it('被更高分主播置换 → 调试预约被释放', async () => {
      jest.setSystemTime(FRIDAY_WINDOW);
      const harness = liveHarness();
      const occupant = liveRow({
        id: 'occupant-1',
        bookingDate: '2026-09-11',
        startHour: 18,
        endHour: 20,
        streamerNickname: '主播乙',
        streamerSphId: 'sph-b',
        operatorName: '运营乙',
        bookedBy: 'u-2',
      });
      const debug = debugRow({
        id: 'bk-debug-b',
        bookingDate: '2026-09-11',
        slotIndex: 4,
        slotName: '第4档 18:00-19:00',
        streamerNickname: '主播乙',
        streamerSphId: 'sph-b',
        operatorName: '运营乙',
      });
      // 开启写入落地：事务把占用者置为 replaced 后，资格重评估立即看不到它
      harness.state.mutateOnWrite = true;
      harness.pointRows.set(liveBooking, [occupant]);
      harness.listRows.set(liveBooking, [occupant]);
      harness.listRows.set(debugBooking, [debug]);
      harness.pointRows.set(streamerScore, [{ sphId: 'sph-a', operator: '运营甲', lateCount: 0 }]);
      harness.listRows.set(streamerScore, [{ sphId: 'sph-a', operator: '运营甲', lateCount: 0 }]);
      // 新预约 100 分高于占用者 10 分 → 预检与锁内复查都判定置换
      (
        harness.externalStreamer.getLiveScoreMap as unknown as jest.Mock
      ).mockResolvedValue(
        new Map([
          ['sph-a', { score: 100 }],
          ['sph-b', { score: 10 }],
        ]),
      );

      await harness.service.createBooking(
        fake({
          roomId: 'room-1',
          bookingDate: '2026-09-11',
          startHour: 18,
          endHour: 20,
          streamerNickname: '主播甲',
          streamerSphId: 'sph-a',
          bookingType: 'streamer',
        }),
        'u-1',
        '运营甲',
      );

      expect(releaseMock).toHaveBeenCalled();
      // 不再取消：调试预约保持原状（ADR-0022 决策 5）
      expect(writesTo(harness, debugBooking)).toHaveLength(0);
    });
  });
});
