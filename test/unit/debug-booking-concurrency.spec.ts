import { ConflictException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { fake } from '../helpers/test-doubles';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import { DEBUG_SLOT_TAKEN_MESSAGE } from '@shared/debug-booking';
import { debugBooking, liveBooking } from '@server/database/schema';
import type { CreateDebugBookingDto } from '@server/dto/debug-booking.dto';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedDefaultStaffRoster } from './support/staff-roster';

/**
 * 先到先得的**并发**断言（工单 15 的必补断言之二）。
 *
 * 与其它用例的根本差别：这里的替身在「档期占用」上**是有状态的**——
 * 第一次提交的 `insert` 会写进占用表，第二次提交在锁内复查时必须看到它。
 * 没有这一点，两个并发请求会双双成功，"先到先得"就变成了"后到也先得"。
 *
 * 断言的是**外部行为**：必出一成一败，且失败方是冲突类错误（409），文案是"该档期已被预约"。
 *
 * ⚠️ 必须同时记住这个用例的**局限**（照 spec 的要求如实记录）：
 * 真实的并发保障是「进程内互斥锁 + 锁内复查」，本用例验证的是**这段逻辑本身**，
 * 并**不能**验证数据库级串行化。仓库已知「多实例部署需以条件唯一索引兜底」，
 * 该唯一索引是独立事项，不在本工单内。
 */

const NOW_ISO = '2026-09-18T17:00:00+08:00';
/** 下周一，全员在岗；在冻结时刻属于「窗口内且未开始」的合法目标 */
const TARGET_DATE = '2026-09-21';
const SLOT_INDEX = 1;

const baseDto = (): CreateDebugBookingDto =>
  ({
    bookingDate: TARGET_DATE,
    technicianId: 'debug_a',
    slotIndex: SLOT_INDEX,
    streamerNickname: '小鱼',
    streamerSphId: 'SPH123',
    streamerCategory: 'dance',
    debugTypes: ['beauty'],
    beforeImage: 'https://cdn/before.jpg',
  }) as CreateDebugBookingDto;

const requester = { userId: 'u-1', userName: '赵一' };

/** 档期占用表：本用例的关键状态（键 = 日期 + 档位） */
type Occupancy = Set<string>;

/**
 * 有状态替身，且**与读序无关**。
 *
 * 上一版按"读序取模"供数，并发用例直接把它暴露为缺陷：互斥锁是在**第 7 步**才拿的，
 * 因此两个并发请求的前 4 次读会**交错**，按顺序下标立刻错位——测试挂了，但挂的是替身而不是实现。
 *
 * 改为**按表 + 投影键控**（每个查询都从 `from` 开始，天然与交错无关）：
 *   - `debug_booking` + 反馈投影 → 反馈挂起
 *   - `debug_booking` 其余       → 锁内复查占用（**读活的占用表**，这是能验证"先到先得"的前提）
 *   - `live_booking` / 其它表    → 空（资格前置已取消 ADR-0022；线下凭证 ADR-0024 场景两侧都无线下凭证）
 * 每次 `select()` 返回**独立的**链式构建器：多个查询交错时不会互相污染（真实数据库亦然）。
 */
function makeStatefulDb(occupancy: Occupancy) {
  // 占用行按真实出参给全：接缝在出口处还要按「占用 = 非终态」兜底一次，
  // 只给 id 的行在真实数据库里不存在
  const occupancyRow = () =>
    occupancy.has(`${TARGET_DATE}:${SLOT_INDEX}`)
      ? [{ id: 'occupant-1', status: 'confirmed' }]
      : [];

  const makeBuilder = (shape?: Record<string, unknown>) => {
    let table: unknown = null;
    const projection = shape ?? {};

    const rowsFor = () => {
      if (table === debugBooking) {
        // 挂起查询会投影反馈字段；占用复查只取 id —— 用投影区分，比"读序"稳健得多
        return 'feedbackImage' in projection ? [] : occupancyRow();
      }
      // live_booking（匹配 / 线下凭证 ADR-0024）等其余表给空集：
      // 本域资格前置已取消（ADR-0022），先到先得场景两侧主播都无线下凭证
      return [];
    };

    const builder: Record<string, unknown> = {
      from: (target: unknown) => {
        table = target;
        return builder;
      },
      where: () => builder,
      leftJoin: () => builder,
      orderBy: () => builder,
      limit: () => Promise.resolve(rowsFor()),
      // 有占用时接缝在事务内以 for update 复查（挤占路径，ADR-0022）
      for: () => Promise.resolve(rowsFor()),
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(rowsFor()).then(resolve),
    };
    return builder;
  };

  const stateful = fake<PostgresJsDatabase>({
    select: (shape?: unknown) =>
      makeBuilder((shape ?? undefined) as Record<string, unknown> | undefined),
    insert: () => ({
      values: () => ({
        returning: async () => {
          // 写入即占用；此后任何一次锁内复查都会看到它
          occupancy.add(`${TARGET_DATE}:${SLOT_INDEX}`);
          return [{ id: 'new-booking-id' }];
        },
      }),
    }),
  } as unknown as PostgresJsDatabase);
  // 撞档路径由接缝开事务（挤占是两写，ADR-0022）；替身直接把同一份有状态表面
  // 当作事务句柄——用例关心的是「锁内复查看得到占用」，不是事务语义。
  (stateful as { transaction?: unknown }).transaction = async (
    fn: (tx: PostgresJsDatabase) => Promise<unknown>,
  ) => fn(stateful);
  return stateful;
}

function makeService(db: PostgresJsDatabase): DebugBookingService {
  return new DebugBookingService(
    db,
    fake<RoomMaintenanceService>({
      assertDebugSlotOpen: async () => undefined,
      listPausedDebugSlots: async () => [],
    }),
    fake<AuditService>({ record: async () => ({}) }),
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
    new DebugBanService(db, fake<AuditService>({ record: async () => ({}) })),
  );
}

describe('先到先得：并发撞档必出一成一败', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterEach(() => jest.useRealTimers());

  it('同一调试师的同一档期被并发提交 → 一成一败，失败方为冲突错误', async () => {
    const occupancy: Occupancy = new Set();
    const service = makeService(makeStatefulDb(occupancy));

    const results = await Promise.allSettled([
      service.createBooking(baseDto(), requester),
      service.createBooking(baseDto(), requester),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // 失败方必须是"档期已被预约"这类冲突，而不是 500 或别的校验错误
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect((rejected[0].reason as Error).message).toBe(DEBUG_SLOT_TAKEN_MESSAGE);

    // 占用表里只留下一条（后到的没有被写进去）
    expect([...occupancy]).toEqual([`${TARGET_DATE}:${SLOT_INDEX}`]);
  });

  it('串行提交的第二次同样被拒（先到先得的顺序语义与并发一致）', async () => {
    const occupancy: Occupancy = new Set();
    const service = makeService(makeStatefulDb(occupancy));

    await expect(service.createBooking(baseDto(), requester)).resolves.toMatchObject(
      { status: 'confirmed' },
    );
    await expect(service.createBooking(baseDto(), requester)).rejects.toThrow(
      DEBUG_SLOT_TAKEN_MESSAGE,
    );
  });
});
