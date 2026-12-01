import type { PostgresJsDatabase } from '@server/platform';
import { BadRequestException } from '@nestjs/common';
import { fake } from '../helpers/test-doubles';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import {
  findMatchingLiveBookings,
  findOverlappingLiveBooking,
  resolveDebugLiveMatch,
} from '@server/common/debug-live-match';
import { debugSlotOpening } from '@server/database/schema';
import { isPlaceholderSphId } from '@shared/live-booking';
import { normalizeDebugTypes } from '@shared/debug-booking';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { sqlTextOf } from '../helpers/sql-text';
import { seedDefaultStaffRoster, seedStaffRoster } from './support/staff-roster';

/**
 * 调试预约查询层：档期视图状态、我的预约归属、调试资格预检。
 *
 * 时间相关的档位状态用**远离当前时刻**的日期固定（2020 年全为已过、2030 年全为未来），
 * 避免用例随运行时间漂移。
 */

/** 2020-01-06 为周一（远过去） */
const PAST_MONDAY = '2020-01-06';
/** 2030-09-16 为周一（远未来） */
const FUTURE_MONDAY = '2030-09-16';
/** 2030-09-21 为周六（远未来，默认休息） */
const FUTURE_SATURDAY = '2030-09-21';

/** 最小可用的 drizzle 查询替身：只在链式方法上透传，await 时返回给定行 */
function dbReturning(
  rows: unknown[],
  openingRows: unknown[] = [],
): PostgresJsDatabase {
  const chain: Record<string, unknown> = {};
  const passthrough = () => chain;
  let selected: unknown[] = rows;
  Object.assign(chain, {
    from: (table: unknown) => {
      selected = table === debugSlotOpening ? openingRows : rows;
      return chain;
    },
    leftJoin: passthrough,
    where: passthrough,
    orderBy: passthrough,
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(selected).then(resolve),
  });
  return fake<PostgresJsDatabase>({ select: () => chain });
}

/**
 * 同上，但把 where 收到的条件收集到 `whereArgs`——用于断言「匹配口径」本身
 * （返回行只是 mock 固定值，证明不了 SQL 条件里有没有昵称分支）。
 */
function dbCapturingWhere(rows: unknown[], whereArgs: unknown[]): PostgresJsDatabase {
  const chain: Record<string, unknown> = {};
  const passthrough = () => chain;
  Object.assign(chain, {
    from: passthrough,
    leftJoin: passthrough,
    where: (condition: unknown) => {
      whereArgs.push(condition);
      return chain;
    },
    orderBy: passthrough,
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(rows).then(resolve),
  });
  return fake<PostgresJsDatabase>({ select: () => chain });
}

function maintenanceWith(paused: Record<string, number[]>): RoomMaintenanceService {
  return fake<RoomMaintenanceService>({
    listPausedDebugSlots: async (technicianId: string) =>
      paused[technicianId] ?? [],
  });
}

function makeService(options: {
  rows?: unknown[];
  openings?: unknown[];
  paused?: Record<string, number[]>;
}): DebugBookingService {
  const db = dbReturning(options.rows ?? [], options.openings ?? []);
  return new DebugBookingService(
    db,
    maintenanceWith(options.paused ?? {}),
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

describe('调试档期视图', () => {
  // 在岗推导的输入是**名册**（数据库快照），不再是代码常量：每个用例前装配一位不变的默认名册
  beforeEach(() => {
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });

  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  it('周日不排班：serving=false 且无调试师', async () => {
    // 2026-09-20 为周日
    const res = await makeService({}).getSchedule('2026-09-20');
    expect(res).toEqual({ date: '2026-09-20', serving: false, technicians: [] });
  });

  it('周一至周五双人在岗，各 9 档（共 18 档）', async () => {
    const res = await makeService({}).getSchedule(FUTURE_MONDAY);
    expect(res.serving).toBe(true);
    expect(res.technicians.map((t) => t.technicianId)).toEqual([
      'debug_a',
      'debug_b',
    ]);
    expect(res.technicians.every((t) => t.slots.length === 9)).toBe(true);
  });

  it('周六默认休息：无档期行（不再自动轮值）', async () => {
    const res = await makeService({}).getSchedule(FUTURE_SATURDAY);
    expect(res).toEqual({
      date: FUTURE_SATURDAY,
      serving: false,
      technicians: [],
    });
  });

  it('周六管理员加开某档后：该档可约，其余档为休息', async () => {
    const res = await makeService({
      openings: [{ technicianId: 'debug_a', slotIndex: 3 }],
    }).getSchedule(FUTURE_SATURDAY);
    expect(res.serving).toBe(false);
    expect(res.technicians).toHaveLength(1);
    const slots = res.technicians[0].slots;
    expect(slots.find((s) => s.slotIndex === 3)?.state).toBe('available');
    expect(slots.filter((s) => s.state === 'closed')).toHaveLength(8);
  });

  it('已过去的日期全部档位标记为 past', async () => {
    const res = await makeService({}).getSchedule(PAST_MONDAY);
    const states = res.technicians.flatMap((t) => t.slots.map((s) => s.state));
    expect(new Set(states)).toEqual(new Set(['past']));
  });

  it('已占用档位带占用者摘要', async () => {
    const res = await makeService({
      rows: [
        {
          id: 'b-1',
          technicianId: 'debug_a',
          slotIndex: 3,
          streamerNickname: '小鱼',
          operatorName: '赵一',
          isNewbie: false,
        },
      ],
    }).getSchedule(FUTURE_MONDAY);

    const slot = res.technicians[0].slots.find((s) => s.slotIndex === 3);
    expect(slot?.state).toBe('booked');
    expect(slot?.occupant).toEqual({
      id: 'b-1',
      streamerNickname: '小鱼',
      operatorName: '赵一',
      isNewbie: false,
    });
  });

  it('被暂停的档位标记为 suspended', async () => {
    const res = await makeService({
      paused: { debug_a: [4] },
    }).getSchedule(FUTURE_MONDAY);

    const a = res.technicians.find((t) => t.technicianId === 'debug_a');
    const b = res.technicians.find((t) => t.technicianId === 'debug_b');
    expect(a?.slots.find((s) => s.slotIndex === 4)?.state).toBe('suspended');
    // 同一档位在另一位调试师处不受影响
    expect(b?.slots.find((s) => s.slotIndex === 4)?.state).toBe('available');
  });

  it('状态优先级：已占用压过已暂停', async () => {
    const res = await makeService({
      rows: [
        {
          id: 'b-9',
          technicianId: 'debug_a',
          slotIndex: 5,
          streamerNickname: '阿梨',
          operatorName: '赵一',
          isNewbie: true,
        },
      ],
      paused: { debug_a: [5] },
    }).getSchedule(FUTURE_MONDAY);

    const slot = res.technicians[0].slots.find((s) => s.slotIndex === 5);
    expect(slot?.state).toBe('booked');
  });

  it('暂停过的过去档位显示为 suspended（管理动作在视图里可见）', async () => {
    const res = await makeService({ paused: { debug_a: [1] } }).getSchedule(
      PAST_MONDAY,
    );
    const slot = res.technicians[0].slots.find((s) => s.slotIndex === 1);
    expect(slot?.state).toBe('suspended');
  });

  it('非法日期被拒绝', async () => {
    await expect(makeService({}).getSchedule('2026/09/26')).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('档期板行 = 在岗成员 ∪ 该日有预约的成员', () => {
  beforeEach(() => {
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });

  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  /** 一条已离册成员留下的预约（他的标识仍在库里，只是名册里已没有他） */
  const retiredRow = {
    id: 'b-retired',
    technicianId: 'debug_a',
    technicianName: '调试师甲',
    slotIndex: 3,
    streamerNickname: '小鱼',
    operatorName: '赵一',
    isNewbie: false,
  };

  it('已离册成员在其有预约的那一天仍有一行（否则历史与清理入口一起消失）', async () => {
    // 名册里只剩 debug_b：debug_a 已停用
    seedStaffRoster([
      {
        userId: 'u-tech-b',
        name: '调试师乙',
        roles: [
          { role: 'debug_technician', domainCode: 'debug_b', weekendRotation: true },
        ],
      },
    ]);

    const res = await makeService({ rows: [retiredRow] }).getSchedule(FUTURE_MONDAY);

    const ids = res.technicians.map((t) => t.technicianId);
    expect(ids).toContain('debug_a');
    expect(ids).toContain('debug_b');
    // 展示名优先名册、名册没有则回退预约行上的快照姓名——绝不显示成空白或标识
    const retired = res.technicians.find((t) => t.technicianId === 'debug_a');
    expect(retired?.technicianName).toBe('调试师甲');
    // 他的格子仍是「已占用」，因此仍可在档期板上被强制取消
    expect(retired?.slots.find((s) => s.slotIndex === 3)?.state).toBe('booked');
    // 在岗者没有被这件事影响
    expect(res.technicians.find((t) => t.technicianId === 'debug_b')?.slots).toHaveLength(9);
    expect(res.serving).toBe(true);
  });

  it('周日有历史预约时：serving 仍为 false（该日确实不排班），但那一行会渲染', async () => {
    // 2026-09-20 为周日
    const res = await makeService({ rows: [retiredRow] }).getSchedule('2026-09-20');

    expect(res.serving).toBe(false);
    expect(res.technicians).toHaveLength(1);
    expect(res.technicians[0].technicianId).toBe('debug_a');
  });

  it('没有任何预约时，行仍然只由在岗规则决定（不凭空多出行）', async () => {
    const res = await makeService({}).getSchedule(FUTURE_MONDAY);
    expect(res.technicians.map((t) => t.technicianId)).toEqual([
      'debug_a',
      'debug_b',
    ]);
  });
});

describe('我的调试预约', () => {
  const rawRow = {
    id: 'b-1',
    bookingDate: '2030-09-16',
    technicianId: 'debug_a',
    technicianName: '调试师A',
    slotIndex: 2,
    slotName: '第2档 16:00-17:00',
    streamerNickname: '小鱼',
    streamerSphId: null,
    isNewbie: false,
    streamerCategory: 'dance',
    debugTypes: ['beauty', 'unknown-value', 42],
    debugOtherNote: null,
    operatorName: '赵一',
    status: 'confirmed',
    verdict: null,
    attribution: null,
    attributionNote: null,
    cancelReason: null,
  };

  it('jsonb 调试类型在出口处被收窄，脏值被剔除', async () => {
    const res = await makeService({ rows: [rawRow] }).getMyBookings('u-1', 'all');
    expect(res.items[0].debugTypes).toEqual(['beauty']);
  });

  it('待确认（verdict 为空）原样返回，不臆造判定', async () => {
    const res = await makeService({ rows: [rawRow] }).getMyBookings('u-1', 'all');
    expect(res.items[0].verdict).toBeNull();
    expect(res.items[0].status).toBe('confirmed');
  });

  it('返回字段完整（含主播与档期标识）', async () => {
    const res = await makeService({ rows: [rawRow] }).getMyBookings('u-1', 'all');
    expect(res.items[0]).toMatchObject({
      id: 'b-1',
      technicianId: 'debug_a',
      slotIndex: 2,
      slotName: '第2档 16:00-17:00',
      streamerNickname: '小鱼',
      operatorName: '赵一',
      streamerCategory: 'dance',
    });
  });

  it('读回包含调试前照片（运营在创建时提交的基线）', async () => {
    const res = await makeService({
      rows: [{ ...rawRow, beforeImage: 'https://cdn/before.jpg' }],
    }).getMyBookings('u-1', 'all');
    expect(res.items[0].beforeImage).toBe('https://cdn/before.jpg');
  });

  it('存量预约（该列上线前创建）读回 null，不臆造地址', async () => {
    const res = await makeService({
      rows: [{ ...rawRow, beforeImage: null }],
    }).getMyBookings('u-1', 'all');
    expect(res.items[0].beforeImage).toBeNull();
  });
});

describe('匹配预览（原「调试资格预检」，ADR-0022 取消资格前置）', () => {
  it('命中时把候选直播间列出来（兼容字段仍给首条 id）', async () => {
    const service = makeService({
      rows: [
        {
          id: 'live-1',
          bookingDate: '2030-09-16',
          startHour: 16,
          endHour: 18,
        },
      ],
    });
    const res = await service.previewMatch({
      bookingDate: '2030-09-16',
      slotIndex: '3',
      nickname: '小鱼',
    });
    expect(res.candidates.map((c) => c.id)).toEqual(['live-1']);
    expect(res.liveBookingId).toBe('live-1');
    // 预览不再是门禁：任何主播都能约调试
    expect(res.eligible).toBe(true);
  });

  it('无同时段直播预约时仍可提交（不再拦「请先预约对应时段的直播间」）', async () => {
    const res = await makeService({ rows: [] }).previewMatch({
      bookingDate: '2030-09-16',
      slotIndex: 3,
      nickname: '小鱼',
    });
    expect(res.eligible).toBe(true);
    expect(res.candidates).toEqual([]);
    expect(res.liveBookingId).toBeNull();
    expect(res.message).toContain('没有同时段直播间预约');
  });

  it('非法档期被拒绝', async () => {
    await expect(
      makeService({}).previewMatch({
        bookingDate: '2030-09-16',
        slotIndex: '0',
        nickname: '小鱼',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('调试资格：直播预约时段重叠判定', () => {
  const live = (
    id: string,
    bookingDate: string,
    startHour: number,
    endHour: number,
  ) => ({ id, bookingDate, startHour, endHour });

  it('同日在档期内即命中（16:00-18:00 直播 vs 第2档 16:00-17:00）', async () => {
    const db = dbReturning([live('l1', '2030-09-16', 16, 18)]);
    const hit = await findOverlappingLiveBooking(db, {
      bookingDate: '2030-09-16',
      slotIndex: 2,
      nickname: '小鱼',
    });
    expect(hit?.id).toBe('l1');
  });

  it('端点相接不算命中（18:00 开播 vs 第2档结束于 17:00）', async () => {
    const db = dbReturning([live('l1', '2030-09-16', 18, 20)]);
    const hit = await findOverlappingLiveBooking(db, {
      bookingDate: '2030-09-16',
      slotIndex: 2,
      nickname: '小鱼',
    });
    expect(hit).toBeNull();
  });

  it('跨午夜直播覆盖次日头段（前一日 22:00-02:00 vs 次日第1档 15:00 之前不命中）', async () => {
    const db = dbReturning([live('l1', '2030-09-15', 22, 2)]);
    const hit = await findOverlappingLiveBooking(db, {
      bookingDate: '2030-09-16',
      slotIndex: 1,
      nickname: '小鱼',
    });
    expect(hit).toBeNull();
  });

  it('第9档（23:00-24:00）被当日 22:00-24:00 直播覆盖', async () => {
    const db = dbReturning([live('l9', '2030-09-16', 22, 24)]);
    const hit = await findOverlappingLiveBooking(db, {
      bookingDate: '2030-09-16',
      slotIndex: 9,
      nickname: '小鱼',
    });
    expect(hit?.id).toBe('l9');
  });

  it('既无 SPH ID 也无昵称时直接判定不成立（不误查全表）', async () => {
    const db = dbReturning([live('l1', '2030-09-16', 16, 18)]);
    const hit = await findOverlappingLiveBooking(db, {
      bookingDate: '2030-09-16',
      slotIndex: 2,
    });
    expect(hit).toBeNull();
  });

  it('非法日期直接判定不成立', async () => {
    const db = dbReturning([live('l1', '2030-09-16', 16, 18)]);
    const hit = await findOverlappingLiveBooking(db, {
      bookingDate: 'bad-date',
      slotIndex: 2,
      nickname: '小鱼',
    });
    expect(hit).toBeNull();
  });

  it('SphID 与库中预约不一致时，昵称仍能命中（与「当天直播间」面板同口径）', async () => {
    // 线上实例（2026-10-19）：主播在调试预约页下拉里能看到当天直播间，
    // 资格校验却提示「请先预约对应时段的直播间」。根因是此处曾用
    // streamerMatchCondition 匹配，其昵称兜底带 `sph_id IS NULL` 前置，
    // 而 live_booking.streamer_sph_id 是 NOT NULL 列——主播换号 / 管理员补录
    // （SPH_ADMIN）/ 运营手填（NEW_STREAMER）时该分支恒为假，昵称兜底失效。
    const whereArgs: unknown[] = [];
    const db = dbCapturingWhere([live('l1', '2030-09-16', 23, 24)], whereArgs);
    const hit = await findOverlappingLiveBooking(db, {
      bookingDate: '2030-09-16',
      slotIndex: 9,
      sphId: 'SPH_NEW_ID',
      nickname: '主播甲808',
    });
    expect(hit?.id).toBe('l1');
    // 主播匹配必须是「SphID 或昵称」的并集，否则面板与资格会再次分叉
    const whereText = sqlTextOf(whereArgs);
    expect(whereText).toContain('streamer_sph_id');
    expect(whereText).toContain('streamer_nickname');
    expect(whereText).toContain('主播甲808');
  });

  it('占位 SphID（TRIAL/NEW_STREAMER/SPH_ADMIN）不参与身份匹配，仍可按昵称命中', async () => {
    const whereArgs: unknown[] = [];
    const db = dbCapturingWhere([live('l2', '2030-09-16', 23, 24)], whereArgs);
    const hit = await findOverlappingLiveBooking(db, {
      bookingDate: '2030-09-16',
      slotIndex: 9,
      sphId: 'SPH_ADMIN',
      nickname: '小鱼',
    });
    expect(hit?.id).toBe('l2');
    // 占位值被归零后不应出现在 SQL 里
    expect(sqlTextOf(whereArgs)).not.toContain('SPH_ADMIN');
  });

  it('多候选：返回全部重叠场次（不只第一条），不重叠的候选被过滤', async () => {
    const db = dbReturning([
      live('l-early', '2030-09-16', 15, 17),
      live('l-late', '2030-09-16', 16, 18),
      live('l-after', '2030-09-16', 18, 20),
    ]);
    const hits = await findMatchingLiveBookings(db, {
      bookingDate: '2030-09-16',
      slotIndex: 2,
      nickname: '小鱼',
    });
    expect(hits.map((h) => h.id)).toEqual(['l-early', 'l-late']);
  });

  it('多候选顺序稳定：同日起播时间升序，跨日场次按日期在前', async () => {
    const db = dbReturning([
      live('l-16', '2030-09-16', 16, 18),
      live('l-prev', '2030-09-15', 23, 18),
      live('l-14', '2030-09-16', 14, 17),
    ]);
    const hits = await findMatchingLiveBookings(db, {
      bookingDate: '2030-09-16',
      slotIndex: 2,
      nickname: '小鱼',
    });
    expect(hits.map((h) => h.id)).toEqual(['l-prev', 'l-14', 'l-16']);
  });

  it('resolveDebugLiveMatch：单次查库同时返回带规范化 roomName 的跨午夜候选与全天最小距离快照', async () => {
    const db = dbReturning([
      {
        id: 'l-cross',
        bookingDate: '2030-09-15',
        startHour: 22,
        endHour: 17,
        roomName: 'B13楼（B1）',
      },
      {
        id: 'l-later',
        bookingDate: '2030-09-16',
        startHour: 19,
        endHour: 21,
        roomName: '',
      },
    ]);
    const res = await resolveDebugLiveMatch(db, {
      bookingDate: '2030-09-16',
      slotIndex: 2, // 16:00-17:00
      nickname: '小鱼',
    });
    expect(res.candidates).toEqual([
      {
        id: 'l-cross',
        bookingDate: '2030-09-15',
        startHour: 22,
        endHour: 17,
        roomName: 'B13-B1',
      },
    ]);
    expect(res.priority).toEqual({
      offline: true,
      distanceMinutes: 0,
      onlineStreamer: false,
    });
  });
});

describe('占位 SPH ID 与调试类型收窄', () => {
  it('新人/占位标识被识别为占位（绝不能参与按 SPH ID 匹配）', () => {
    expect(isPlaceholderSphId('TRIAL')).toBe(true);
    expect(isPlaceholderSphId('new_streamer')).toBe(true);
    expect(isPlaceholderSphId('SPH_ADMIN')).toBe(true);
    expect(isPlaceholderSphId('  trial ')).toBe(true);
  });

  it('真实 SPH ID 与空值不被视为占位', () => {
    expect(isPlaceholderSphId('SPH12345')).toBe(false);
    expect(isPlaceholderSphId('')).toBe(false);
    expect(isPlaceholderSphId(null)).toBe(false);
    expect(isPlaceholderSphId(undefined)).toBe(false);
  });

  it('normalizeDebugTypes 只保留合法词汇，且容忍非数组', () => {
    expect(normalizeDebugTypes(['beauty', 'sound'])).toEqual(['beauty', 'sound']);
    expect(normalizeDebugTypes(['beauty', 'x', 1, null])).toEqual(['beauty']);
    expect(normalizeDebugTypes('beauty')).toEqual([]);
    expect(normalizeDebugTypes(null)).toEqual([]);
    expect(normalizeDebugTypes(undefined)).toEqual([]);
  });
});
