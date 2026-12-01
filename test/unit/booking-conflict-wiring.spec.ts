import { ConflictException } from '@nestjs/common';
import { liveBooking, liveRoom, streamerScore } from '@server/database/schema';
import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import type { LiveOccupant } from '@server/common/live-occupancy';
import { fake } from '../helpers/test-doubles';

/**
 * 服务层 ↔ 占用接缝（`server/common/live-occupancy.ts`）的「接线」测试。
 *
 * 本文件不放模块替身：真模块跑在假执行器上，因此断言停留在**外部可见结果**——
 * 「有冲突就中断、无冲突就放行」，而 `excludeId` 是否生效由「只喂一条自身重叠行时是否放行」体现
 * （自身行若未被排除，必然被判冲突）。
 *
 * 两个必要的假执行器设计：
 *   1. **按表取行**：服务层会查多张表（预约、直播间、评分快照…）。若所有查询都回放同一批行，
 *      用例会因为「别的查询拿到不该拿的行」而假通过。按表键控让喂给某张表的候选行只影响该表。
 *   2. **按执行器分侧**：预检走连接池、复查走事务句柄。两侧各自持有一批候选行，因此
 *      「把冲突行只放进事务侧，服务仍中断」就证明了复查确实落在事务内。
 */

const FROZEN = new Date('2026-09-10T15:00:00+08:00'); // 周四 15:00，避开周五让步窗口

const BOOKING_DATE = '2026-09-10';
const START_HOUR = 16;
const END_HOUR = 18;

type LiveDeps = ConstructorParameters<typeof LiveBookingService>;
type AdminDeps = ConstructorParameters<typeof AdminScheduleService>;

function conflictRow(partial: Partial<LiveOccupant> = {}): LiveOccupant {
  return {
    id: 'conflict-1',
    bookingDate: BOOKING_DATE,
    startHour: START_HOUR,
    endHour: END_HOUR,
    streamerNickname: '主播乙',
    streamerSphId: 'sph-b',
    operatorName: '运营乙',
    status: 'pending_approval',
    bookedBy: 'u-2',
    createdAt: new Date('2026-09-01T00:00:00Z'),
    ...partial,
  };
}

/**
 * 假数据库：连接池侧与事务侧各一套按表键控的行，并各自公开加锁模式。
 * 链式构建器自身可 await，`limit()` / `for()` 亦返回该表的行。
 */
function fakeBookingDb() {
  const dbRows = new Map<unknown, unknown[]>();
  const txRows = new Map<unknown, unknown[]>();

  function makeExecutor(rows: Map<unknown, unknown[]>) {
    let table: unknown = null;
    const rowsForTable = () => (table ? (rows.get(table) ?? []) : []);
    const builder: Record<string, unknown> = {
      from: (target: unknown) => {
        table = target;
        return builder;
      },
      leftJoin: () => builder,
      where: () => builder,
      set: () => builder,
      values: () => builder,
      orderBy: () => builder,
      returning: () => Promise.resolve([{ id: 'affected-1' }]),
      limit: () => Promise.resolve(rowsForTable()),
      for: () => Promise.resolve(rowsForTable()),
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(rowsForTable()).then(resolve),
    };
    const executor = {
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
    return { executor };
  }

  const poolSide = makeExecutor(dbRows);
  const txSide = makeExecutor(txRows);
  const db = {
    select: poolSide.executor.select,
    update: poolSide.executor.update,
    insert: poolSide.executor.insert,
    execute: poolSide.executor.execute,
    transaction: (cb: (handle: unknown) => Promise<unknown>) => cb(txSide.executor),
  };

  return { db, dbRows, txRows };
}

function liveHarness() {
  const store = fakeBookingDb();
  // 房间有效性守卫（票 09）会经 limit 点查 liveRoom——喂一间在用直播间
  store.dbRows.set(liveRoom, [{ name: '直播间B', active: true }]);
  // 评分地图按调用次序喂值：置换分支在预检与锁内复查各查一次数仓
  const getLiveScoreMap = jest.fn(async () => new Map<string, { score: number }>());
  const assertLiveHoursOpen = jest.fn(async (..._args: unknown[]) => undefined);
  const service = new LiveBookingService(
    fake<LiveDeps[0]>(store.db),
    fake<LiveDeps[1]>({ enqueue: jest.fn() }),
    fake<LiveDeps[2]>({
      getOperatorNameBySphId: jest.fn(async () => null),
      getLiveScoreMap,
    }),
    fake<LiveDeps[3]>({
      assertLiveHoursOpen,
      assertMakeupSlotOpen: jest.fn(async () => undefined),
      assertMakeupArtistOpen: jest.fn(async () => undefined),
    }),
    fake<LiveDeps[4]>({}),
    fake<LiveDeps[5]>({}),
    fake<LiveDeps[6]>({ listMonthlyLiveAttendanceRecords: jest.fn(async () => []) }),
    fake<LiveDeps[7]>({ record: jest.fn() }),
  );
  return { service, getLiveScoreMap, assertLiveHoursOpen, ...store };
}

function adminHarness(bookingRow: Record<string, unknown> | null) {
  const store = fakeBookingDb();
  const service = new AdminScheduleService(
    fake<AdminDeps[0]>(store.db),
    fake<AdminDeps[1]>({ getOperatorNameBySphId: jest.fn(async () => null) }),
    fake<AdminDeps[2]>({ enqueue: jest.fn() }),
    fake<AdminDeps[3]>({ record: jest.fn() }),
    fake<AdminDeps[4]>({
      getBlocksForDates: jest.fn(async () => ({})),
      findLiveHoursOverlap: jest.fn(async () => null),
    }),
  );
  if (bookingRow) {
    store.dbRows.set(liveBooking, [bookingRow]);
  }
  return { service, ...store };
}

function pendingApprovalBookingRow() {
  return {
    id: 'target-booking',
    roomId: 'room-1',
    bookingDate: BOOKING_DATE,
    startHour: START_HOUR,
    endHour: END_HOUR,
    status: 'pending_approval',
    streamerNickname: '主播甲',
    streamerSphId: 'sph-a',
    operatorName: '运营甲',
    bookedBy: null,
    roomName: '直播间A',
    bookingType: 'streamer',
  };
}

function editableBookingRow() {
  return {
    id: 'target-booking',
    roomId: 'room-1',
    bookingDate: BOOKING_DATE,
    startHour: START_HOUR,
    endHour: END_HOUR,
    status: 'confirmed',
    bookingType: 'streamer',
    streamerNickname: '主播甲',
    streamerSphId: '',
    operatorName: '运营甲',
    bookedBy: 'u-1',
  };
}

const liveBookingBody = {
  roomId: 'room-1',
  bookingDate: BOOKING_DATE,
  startHour: START_HOUR,
  endHour: END_HOUR,
  streamerNickname: '主播甲',
  streamerSphId: '',
  operatorName: '运营甲',
  bookingType: 'streamer' as const,
};

/**
 * 服务层与占用接缝的接线。
 *
 * 本文件曾有 7 处「复查以排他锁取行」的断言，落在假件公开的 `lockMode()` 上——那是
 * 整改 spec 显式授权的唯一例外，理由是 `forUpdate` 没有返回值投影。
 *
 * **该例外现已失效**：`forUpdate` 收进了占用接缝内部，服务层不再传它，再接假件的加锁模式
 * 等于断言一个服务层看不见、也不该知道的东西。断言已删；「复查确实加锁」由三条接缝自己的
 * spec 断言（`live/makeup/debug-occupancy.spec.ts`）——在那里 `forUpdate` 是读动作的**公开入参**，
 * 而这里的用例只保留**行为断言**（冲突被拒）。
 *
 * 注意：并发用例**接不住**这类回归——进程内键锁会把并发串行化，即使去掉行锁也照样通过。
 * 所以那 9 处接缝层的加锁断言不是「实现细节癖好」，是这条不变量唯一的守卫。
 */
describe('服务层与占用接缝的接线', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('LiveBookingService.createBooking', () => {
    it('预检发现冲突时中断创建', async () => {
      const { service, dbRows } = liveHarness();
      dbRows.set(liveBooking, [conflictRow()]);

      await expect(
        service.createBooking(liveBookingBody, 'u-1', '运营甲'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('预检放行、事务内复查才发现冲突时同样中断', async () => {
      const { service, txRows } = liveHarness();
      // 冲突行只放进事务侧：预检（连接池侧）看不到，只有复查落在事务内才会中断
      txRows.set(liveBooking, [conflictRow()]);

      await expect(
        service.createBooking(liveBookingBody, 'u-1', '运营甲'),
      ).rejects.toBeInstanceOf(ConflictException);

    });

    it('维保校验在锁内且晚于占用复查：同时命中「锁内占用」与「维保关闭」时报占用', async () => {
      const { service, txRows, assertLiveHoursOpen } = liveHarness();
      txRows.set(liveBooking, [conflictRow()]);
      assertLiveHoursOpen.mockRejectedValue(
        new ConflictException('该时段直播间处于维保/关闭状态（原因：灯光改造），无法排班'),
      );

      await expect(
        service.createBooking(liveBookingBody, 'u-1', '运营甲'),
      ).rejects.toThrow('该时段刚被预约，请刷新后重试');

      // 占用复查先拦下 → 维保校验根本没被执行。若把维保校验挪回锁外，
      // 这条断言会翻转为「维保先报」。
      expect(assertLiveHoursOpen).not.toHaveBeenCalled();
    });

    it('维保校验失败时创建被拒（校验在锁内，不再是锁外预检）', async () => {
      const { service, assertLiveHoursOpen } = liveHarness();
      assertLiveHoursOpen.mockRejectedValue(
        new ConflictException('该时段直播间处于维保/关闭状态（原因：灯光改造），无法排班'),
      );

      await expect(
        service.createBooking(liveBookingBody, 'u-1', '运营甲'),
      ).rejects.toThrow('维保/关闭状态');

      expect(assertLiveHoursOpen).toHaveBeenCalledTimes(1);
      expect(assertLiveHoursOpen.mock.calls[0]?.[4]).toBeDefined();
    });
  });

  describe('LiveBookingService.createBooking — 周五让步窗口内的评分置换分支', () => {
    // 置换只发生在周五 16:00-20:00 的让步窗口内，故本块单独把时钟挪到窗口内
    const FRIDAY = new Date('2026-09-11T17:00:00+08:00');
    const FRIDAY_DATE = '2026-09-11';
    const fridayBody = {
      ...liveBookingBody,
      bookingDate: FRIDAY_DATE,
      startHour: 18,
      endHour: 20,
      streamerSphId: 'sph-a',
    };
    const occupant = conflictRow({
      id: 'occupant-1',
      bookingDate: FRIDAY_DATE,
      startHour: 18,
      endHour: 20,
      streamerSphId: 'sph-b',
      status: 'confirmed',
    });
    // 责任运营校验读 streamerScore：喂一条与调用方姓名一致的数仓快照
    const operatorRow = { sphId: 'sph-a', operator: '运营甲', lateCount: 0 };

    beforeEach(() => {
      jest.setSystemTime(FRIDAY);
    });

    it('预检胜出、锁内复查却发现更高分占用者时中断', async () => {
      const { service, dbRows, txRows, getLiveScoreMap } = liveHarness();
      dbRows.set(liveBooking, [occupant]);
      dbRows.set(streamerScore, [operatorRow]);
      txRows.set(liveBooking, [occupant]);
      txRows.set(streamerScore, [operatorRow]);
      // 预检：新预约 100 高于占用者 10，允许置换；锁内复查：占用者已变为 999，判定不再置换
      getLiveScoreMap
        .mockResolvedValueOnce(
          new Map([['sph-a', { score: 100 }], ['sph-b', { score: 10 }]]),
        )
        .mockResolvedValueOnce(
          new Map([['sph-a', { score: 100 }], ['sph-b', { score: 999 }]]),
        );

      // 中断原因必须来自锁内复查（「刚被更高分主播抢占」），而不是预检阶段
      await expect(
        service.createBooking(fridayBody, 'u-1', '运营甲'),
      ).rejects.toThrow('抢占');

    });

    it('新预约无数仓评分数据：按 -1 分恒被拒绝，文案与真实原因一致', async () => {
      const { service, dbRows, txRows, getLiveScoreMap } = liveHarness();
      dbRows.set(liveBooking, [occupant]);
      dbRows.set(streamerScore, [operatorRow]);
      txRows.set(liveBooking, [occupant]);
      txRows.set(streamerScore, [operatorRow]);
      // 数仓无此人：Map 无新预约键（占用方 10 分也救不了 -1）
      getLiveScoreMap.mockResolvedValue(new Map([['sph-b', { score: 10 }]]));

      await expect(
        service.createBooking(fridayBody, 'u-1', '运营甲'),
      ).rejects.toThrow('暂无数仓评分数据');
    });
  });

  describe('LiveBookingService.createCombinedBooking', () => {
    const combinedBody = { ...liveBookingBody, needMakeup: false };

    it('预检发现冲突时中断联动预约', async () => {
      const { service, dbRows } = liveHarness();
      dbRows.set(liveBooking, [conflictRow({ status: 'confirmed' })]);

      await expect(
        service.createCombinedBooking(combinedBody, 'u-1', '运营甲'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('事务内复查发现冲突时中断', async () => {
      const { service, txRows } = liveHarness();
      txRows.set(liveBooking, [conflictRow({ status: 'confirmed' })]);

      await expect(
        service.createCombinedBooking(combinedBody, 'u-1', '运营甲'),
      ).rejects.toBeInstanceOf(ConflictException);

    });
  });

  describe('AdminScheduleService.approveBooking', () => {
    it('复查发现冲突时中断审批', async () => {
      const { service, txRows } = adminHarness(pendingApprovalBookingRow());
      txRows.set(liveBooking, [conflictRow({ id: 'other', status: 'confirmed' })]);

      await expect(
        service.approveBooking('target-booking', 'approve', 'admin-1', '管理员乙'),
      ).rejects.toBeInstanceOf(ConflictException);

    });

    it('占用的只有自身那条预约时放行审批（排除自身生效）', async () => {
      const { service, txRows } = adminHarness(pendingApprovalBookingRow());
      // 与目标时段完全重叠、但 id 就是目标自身：未被排除则必然判冲突
      txRows.set(liveBooking, [conflictRow({ id: 'target-booking', status: 'confirmed' })]);

      await expect(
        service.approveBooking('target-booking', 'approve', 'admin-1', '管理员乙'),
      ).resolves.toEqual(expect.objectContaining({ success: true }));
    });
  });

  describe('AdminScheduleService.updateBooking', () => {
    it('时段真正变化时，复查发现冲突中断改签', async () => {
      const { service, dbRows, txRows } = adminHarness(null);
      dbRows.set(liveBooking, [editableBookingRow()]);
      dbRows.set(liveRoom, [{ id: 'room-1' }]);
      txRows.set(liveBooking, [conflictRow({ id: 'other', status: 'confirmed' })]);

      await expect(
        service.updateBooking(
          'target-booking',
          // 只挪时段：与新时段重叠的占用者必须拦下（改签语义不变）
          fake({ startHour: START_HOUR + 1, endHour: END_HOUR + 1 }),
          'admin-1',
          '管理员乙',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('时段未变化时，既有共存不阻断保存（纯状态调整放行）', async () => {
      const { service, dbRows, txRows } = adminHarness(null);
      dbRows.set(liveBooking, [editableBookingRow()]);
      dbRows.set(liveRoom, [{ id: 'room-1' }]);
      // 与目标共存的另一条活跃预约（如脏数据残留）：时段没动，保存不应被它劫持
      txRows.set(liveBooking, [conflictRow({ id: 'other', status: 'confirmed' })]);

      (service as unknown as { releaseDebugBookingsFor: unknown }).releaseDebugBookingsFor =
        jest.fn(async () => undefined);

      await expect(
        service.updateBooking('target-booking', {}, 'admin-1', '管理员乙'),
      ).resolves.toEqual(expect.objectContaining({ success: true }));
    });

    it('占用的只有自身那条预约时改签成功（排除自身生效）', async () => {
      const { service, dbRows, txRows } = adminHarness(null);
      dbRows.set(liveBooking, [editableBookingRow()]);
      dbRows.set(liveRoom, [{ id: 'room-1' }]);
      txRows.set(liveBooking, [conflictRow({ id: 'target-booking', status: 'confirmed' })]);

      await expect(
        service.updateBooking('target-booking', {}, 'admin-1', '管理员乙'),
      ).resolves.toEqual(expect.objectContaining({ success: true }));
    });

    it('只改文字（运营名）时不连带取消关联妆造：级联不出队', async () => {
      const { service, dbRows, txRows } = adminHarness(null);
      dbRows.set(liveBooking, [editableBookingRow()]);
      dbRows.set(liveRoom, [{ id: 'room-1' }]);
      txRows.set(liveBooking, [conflictRow({ id: 'target-booking', status: 'confirmed' })]);

      const cancelSpy = jest.fn(async () => []);
      (service as unknown as { releaseDebugBookingsFor: unknown }).releaseDebugBookingsFor =
        jest.fn(async () => undefined);
      const cascadeModule = await import('@server/common/linked-makeup-cascade');
      const origCascade = cascadeModule.cancelLinkedMakeupBookings;
      (cascadeModule as unknown as Record<string, unknown>).cancelLinkedMakeupBookings = cancelSpy;
      try {
        await service.updateBooking(
          'target-booking',
          fake({ operatorName: '新运营名' }),
          'admin-1',
          '管理员乙',
        );
        // 纯文字修改：级联函数一次也不应被调用（调用即档位无故丢失）
        expect(cancelSpy).not.toHaveBeenCalled();
      } finally {
        (cascadeModule as unknown as Record<string, unknown>).cancelLinkedMakeupBookings = origCascade;
      }
    });

    it('换主播时原主播资格同步释放：新旧身份各释放一次', async () => {
      const { service, dbRows, txRows } = adminHarness(null);
      dbRows.set(liveBooking, [editableBookingRow()]);
      dbRows.set(liveRoom, [{ id: 'room-1' }]);
      txRows.set(liveBooking, [conflictRow({ id: 'target-booking', status: 'confirmed' })]);

      const releaseCalls: Array<{ nickname?: string | null }> = [];
      (service as unknown as { releaseDebugBookingsFor: unknown }).releaseDebugBookingsFor =
        jest.fn(async (input: { nickname?: string | null }) => {
          releaseCalls.push({ nickname: input.nickname });
        });
      await service.updateBooking(
        'target-booking',
        fake({ streamerNickname: '新主播', streamerSphId: 'sph-new' }),
        'admin-1',
        '管理员乙',
      );
      const names = releaseCalls.map((c) => c.nickname);
      // 新身份与原身份都要出现：只释新不释旧即退化（原主播资格漏释）
      expect(names).toContain('新主播');
      expect(names).toContain('主播甲');
    });
  });

  describe('AdminScheduleService.forceCreateBooking', () => {
    it('复查发现冲突时中断强制插入', async () => {
      const { service, dbRows, txRows } = adminHarness(null);
      dbRows.set(liveRoom, [{ id: 'room-1', name: '直播间B' }]);
      txRows.set(liveBooking, [conflictRow({ id: 'other', status: 'confirmed' })]);

      await expect(
        service.forceCreateBooking(
          {
            roomId: 'room-1',
            bookingDate: BOOKING_DATE,
            startHour: START_HOUR,
            endHour: END_HOUR,
            streamerNickname: '主播甲',
          },
          'admin-1',
          '管理员乙',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

    });
  });
});
