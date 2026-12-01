import { resolveAdminUserIds } from '@server/common/admin-ids';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import type { PostgresJsDatabase } from '@server/platform';
import type { AuditService } from '@server/modules/audit/audit.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import type { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import type { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';
import { MakeupBookingService } from '@server/modules/makeup-booking/makeup-booking.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import type { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { makeupRoom, streamerScore } from '@server/database/schema';
import type { CreateDebugBookingDto } from '@server/dto/debug-booking.dto';
import type { CreateMakeupBookingBody } from '@shared/makeup-booking';
import { fake } from '../helpers/test-doubles';
import {
  seedDefaultStaffRoster,
  seedStaffRoster,
} from './support/staff-roster';

/**
 * 管理员权限放宽与「以运营身份预演」的行为测试（需求：管理员权限）。
 *
 * 断言的三条不变量：
 *   1. 妆造创建：预约窗口与「档位已过」对管理员豁免（普通运营照旧被拦）；
 *   2. 调试创建：调试资格（前置直播间预约）对管理员豁免，
 *      豁免后 `linkedLiveBookingId` 落空且不误判；
 *   3. 预演（`preview: true`）：仅对管理生生生效，按**普通运营**口径跑完整校验链、
 *      不落库、不发通知；非管理员携带 preview 一律忽略（不构成旁路）。
 *
 * 时间冻结在北京时间 2026-09-11（周五）15:00：
 * 当日第 2 档（12:45）已过、第 5 档（18:00）未开始；`2026-10-20` 落在预约窗口外。
 */

const FROZEN = new Date('2026-09-11T15:00:00+08:00');
const DATE = '2026-09-11';
const OUT_OF_WINDOW_DATE = '2026-10-20';
const ADMIN_ID = resolveAdminUserIds()[0];

/* ============================================================
 * 妆造域替身
 * ============================================================ */

interface MakeupRow {
  startHour: number;
  operator?: string;
}

type Chain = {
  from: (target?: unknown) => Chain;
  leftJoin: () => Chain;
  where: () => Chain;
  orderBy: () => Promise<MakeupRow[]>;
  limit: (count: number) => Promise<unknown[]>;
  for: () => Promise<MakeupRow[]>;
  then: (resolve: (value: MakeupRow[]) => unknown) => Promise<unknown>;
};

function makeMakeupService(rows: MakeupRow[]): {
  service: MakeupBookingService;
  insertSpy: jest.Mock;
  enqueueSpy: jest.Mock;
} {
  let table: unknown = null;
  const builder: Chain = {
    from: (target?: unknown) => {
      table = target;
      return builder;
    },
    leftJoin: () => builder,
    where: () => builder,
    orderBy: () => Promise.resolve(rows),
    limit: (count: number) => {
      // 房间有效性守卫点查 makeup_room → 喂一间在用化妆间
      if (table === makeupRoom) {
        return Promise.resolve([{ active: true }]);
      }
      // 责任运营校验点查 streamer_score → 责任运营与用例里的登录名一致
      if (table === streamerScore) {
        return Promise.resolve([{ operator: '运营甲' }]);
      }
      return Promise.resolve(rows.slice(0, count));
    },
    for: () => Promise.resolve(rows),
    then: (resolve) => Promise.resolve(rows).then(resolve),
  };
  const insertSpy = jest.fn(() => ({
    values: () => ({ returning: () => Promise.resolve([{ id: 'mb-new-1' }]) }),
  }));
  const tx = { select: () => builder, insert: insertSpy };
  const db = {
    select: () => builder,
    // 封禁校验（assertNotMakeupBanned）走原生 SQL；无行即视为未封禁
    execute: () => Promise.resolve([]),
    transaction: (cb: (executor: unknown) => Promise<unknown>) => cb(tx),
  };
  const enqueueSpy = jest.fn(async () => undefined);

  return {
    service: new MakeupBookingService(
      fake<PostgresJsDatabase>(db),
      fake<ExternalStreamerService>({ getOperatorNameBySphId: async () => null }),
      fake<RoomMaintenanceService>({
        assertMakeupSlotOpen: async () => undefined,
        assertMakeupArtistOpen: async () => undefined,
      }),
      fake<MakeupAttendanceService>({}),
      fake<OutboxService>({ enqueue: enqueueSpy }),
      fake<AuditService>({}),
    ),
    insertSpy,
    enqueueSpy,
  };
}

function makeupBody(
  overrides: Partial<CreateMakeupBookingBody> = {},
): CreateMakeupBookingBody {
  return {
    roomId: 'makeup-room-1',
    bookingDate: DATE,
    slotIndex: 5,
    artistName: '妆造师A',
    associatedSphId: 'sph-a',
    associatedNickname: '主播甲',
    operatorName: '运营甲',
    bookingType: 'streamer',
    ...overrides,
  };
}

describe('妆造创建：管理员豁免时间限制', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  const rows: MakeupRow[] = [{ startHour: 20, operator: '运营甲' }];

  it('窗口外日期：管理员可创建，普通运营被拦（对照）', async () => {
    const admin = makeMakeupService(rows);
    await expect(
      admin.service.createBooking(
        makeupBody({ bookingDate: OUT_OF_WINDOW_DATE }),
        ADMIN_ID,
        '运营甲',
      ),
    ).resolves.toEqual({ status: 'confirmed', message: '预约成功' });

    const operator = makeMakeupService(rows);
    await expect(
      operator.service.createBooking(
        makeupBody({ bookingDate: OUT_OF_WINDOW_DATE }),
        'u-1',
        '运营甲',
      ),
    ).rejects.toThrow('不在可预约范围内');
  });

  it('已过档位（第 2 档 12:45，now=15:00）：管理员可创建，普通运营被拦（对照）', async () => {
    const passedRows: MakeupRow[] = [{ startHour: 14, operator: '运营甲' }];
    const admin = makeMakeupService(passedRows);
    await expect(
      admin.service.createBooking(
        makeupBody({ slotIndex: 2 }),
        ADMIN_ID,
        '运营甲',
      ),
    ).resolves.toEqual({ status: 'confirmed', message: '预约成功' });

    const operator = makeMakeupService(passedRows);
    await expect(
      operator.service.createBooking(
        makeupBody({ slotIndex: 2 }),
        'u-1',
        '运营甲',
      ),
    ).rejects.toThrow('该档位时段已过');
  });
});

describe('妆造创建：管理员豁免前置直播预约', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  // rows 同时供数：当日无任何直播排班（findLiveBookingStartHours 空）、档位无占用
  it('当天无直播排班：管理员可创建（第 5 档未开始），普通运营被前置校验拦下（对照）', async () => {
    const admin = makeMakeupService([]);
    await expect(
      admin.service.createBooking(makeupBody({ slotIndex: 5 }), ADMIN_ID, '运营甲'),
    ).resolves.toEqual({ status: 'confirmed', message: '预约成功' });

    const operator = makeMakeupService([]);
    await expect(
      operator.service.createBooking(makeupBody({ slotIndex: 5 }), 'u-1', '运营甲'),
    ).rejects.toThrow('该主播当天还没有直播间预约');
  });

  it('新人试妆（trial）：管理员同样免「先有试播排班」前置', async () => {
    const admin = makeMakeupService([]);
    await expect(
      admin.service.createBooking(
        makeupBody({
          bookingType: 'trial',
          associatedSphId: '',
          associatedNickname: '新人甲',
          slotIndex: 5,
        }),
        ADMIN_ID,
        '运营甲',
      ),
    ).resolves.toEqual({ status: 'confirmed', message: '预约成功' });

    const operator = makeMakeupService([]);
    await expect(
      operator.service.createBooking(
        makeupBody({
          bookingType: 'trial',
          associatedSphId: '',
          associatedNickname: '新人甲',
          slotIndex: 5,
        }),
        'u-1',
        '运营甲',
      ),
    ).rejects.toThrow('需先预约当天直播间试播');
  });

  it('预演不豁免前置：管理员带 preview 也按运营口径被拦', async () => {
    const { service } = makeMakeupService([]);
    await expect(
      service.createBooking(
        makeupBody({ slotIndex: 5, preview: true }),
        ADMIN_ID,
        '运营甲',
      ),
    ).rejects.toThrow('该主播当天还没有直播间预约');
  });
});

describe('妆造创建：以运营身份预演（管理员专用，不落库）', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('预演按运营口径执行：窗口外日期被拦', async () => {
    const { service } = makeMakeupService([{ startHour: 20, operator: '运营甲' }]);
    await expect(
      service.createBooking(
        makeupBody({ bookingDate: OUT_OF_WINDOW_DATE, preview: true }),
        ADMIN_ID,
        '运营甲',
      ),
    ).rejects.toThrow('不在可预约范围内');
  });

  it('预演通过时返回预演标记，且不落库、不发通知', async () => {
    // 22:00 开播 → 窗口 [20:00,22:00] 命中第 5 档（20:10-21:40）；makeupBody 默认 slotIndex 5
    const { service, insertSpy, enqueueSpy } = makeMakeupService([
      { startHour: 22, operator: '运营甲' },
    ]);
    const res = await service.createBooking(
      makeupBody({ preview: true }),
      ADMIN_ID,
      '运营甲',
    );
    expect(res.preview).toBe(true);
    expect(res.message).toContain('预演');
    expect(insertSpy).not.toHaveBeenCalled();
    expect(enqueueSpy).not.toHaveBeenCalled();
  });

  it('非管理员携带 preview 被忽略：仍按真实提交落库', async () => {
    const { service, insertSpy } = makeMakeupService([
      { startHour: 22, operator: '运营甲' },
    ]);
    const res = await service.createBooking(
      makeupBody({ preview: true }),
      'u-1',
      '运营甲',
    );
    expect(res.preview).toBeUndefined();
    expect(insertSpy).toHaveBeenCalled();
  });
});

/* ============================================================
 * 调试域替身
 * ============================================================ */

const NOW_ISO = '2026-09-18T17:00:00+08:00';
/** 下周一，全员在岗，且尚未开始 */
const TARGET_DATE = '2026-09-21';
/** 一条与第 1 档（15:00-16:00）重叠的在册直播预约 */
const ELIGIBLE_LIVE = {
  id: 'live-1',
  bookingDate: TARGET_DATE,
  startHour: 15,
  endHour: 16,
};

function makeDebugDoubles(input: { selects?: unknown[][] } = {}): {
  db: PostgresJsDatabase;
  service: DebugBookingService;
  insertSpy: jest.Mock;
  insertedValues: Array<Record<string, unknown>>;
} {
  let selectIndex = 0;
  const chain = (rows: unknown[]) => {
    const node: Record<string, unknown> = {};
    const passthrough = () => node;
    Object.assign(node, {
      from: passthrough,
      leftJoin: passthrough,
      where: passthrough,
      orderBy: passthrough,
      limit: passthrough,
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(rows).then(resolve),
    });
    return node;
  };
  const insertedValues: Array<Record<string, unknown>> = [];
  const insertSpy = jest.fn(() => ({
    values: (values: Record<string, unknown>) => {
      insertedValues.push(values);
      return { returning: async () => [{ id: 'dbg-new-1', values }] };
    },
  }));
  const db = fake<PostgresJsDatabase>({
    select: () => {
      const rows = input.selects?.[selectIndex] ?? [];
      selectIndex += 1;
      return chain(rows);
    },
    insert: insertSpy,
  });
  const maintenance = fake<RoomMaintenanceService>({
    assertDebugSlotOpen: async () => undefined,
    listPausedDebugSlots: async () => [],
  });
  const audit = fake<AuditService>({ record: async () => ({}) });
  const outbox = fake<OutboxService>({
    enqueue: jest.fn(async () => ({ inserted: true })),
    enqueueText: OutboxService.prototype.enqueueText,
  });

  return {
    db,
    service: new DebugBookingService(
      db,
      maintenance,
      audit,
      outbox,
      fake<FeishuOpenIdResolver>({
        resolveStaffOpenId: async (staff) => ({
          openId: staff.openId?.trim() || null,
          source: 'fallback',
        }),
      }),
      new DebugBanService(db, audit),
    ),
    insertSpy,
    insertedValues,
  };
}

function debugBody(
  overrides: Partial<CreateDebugBookingDto> = {},
): CreateDebugBookingDto {
  return {
    bookingDate: TARGET_DATE,
    technicianId: 'debug_a',
    slotIndex: 1,
    streamerNickname: '小鱼',
    streamerSphId: 'SPH123',
    streamerCategory: 'dance',
    debugTypes: ['beauty'],
    beforeImage: 'https://cdn/before.jpg',
    ...overrides,
  } as CreateDebugBookingDto;
}

describe('调试创建：资格前置已取消（ADR-0022），无直播预约同样可约', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('管理员：无前置直播间预约也可创建，linkedLiveBookingId 落空', async () => {
    // 读序：挂起 → 封禁 → 匹配与优先快照 → 新人；匹配查询返回空 = 无前置直播间预约
    const doubles = makeDebugDoubles({ selects: [[], [], []] });
    const res = await doubles.service.createBooking(debugBody(), {
      userId: ADMIN_ID,
      userName: '管理员',
    });
    expect(res.status).toBe('confirmed');
    expect(doubles.insertedValues[0]?.linkedLiveBookingId).toBeNull();
  });

  it('普通运营：无直播预约同样可创建（资格前置已取消，线上主播能约了）', async () => {
    const doubles = makeDebugDoubles({ selects: [[], [], []] });
    const res = await doubles.service.createBooking(debugBody(), {
      userId: 'u-1',
      userName: '运营甲',
    });
    expect(res.status).toBe('confirmed');
    expect(doubles.insertedValues[0]?.linkedLiveBookingId).toBeNull();
  });

  it('线上调试组长：无前置直播间预约也可创建（资格豁免，2026-10-13 拍板 4B）', async () => {
    // 他们只做线上调试，约的主播未必有同时段直播间预约；按普通运营口径会被全部挡死。
    // 名册须含默认调试师（debug_a）——seedStaffRoster 是整体替换，否则先被「无效的调试师」拦下。
    seedStaffRoster([
      {
        userId: 'u-tech-a',
        name: '调试师甲',
        roles: [
          { role: 'debug_technician', domainCode: 'debug_a', weekendRotation: true },
        ],
      },
      { userId: 'u-leader', name: '组长甲', roles: [{ role: 'debug_leader' }] },
    ]);
    const doubles = makeDebugDoubles({ selects: [[], [], []] });
    const res = await doubles.service.createBooking(debugBody(), {
      userId: 'u-leader',
      userName: '组长甲',
    });
    expect(res.status).toBe('confirmed');
    expect(doubles.insertedValues[0]?.linkedLiveBookingId).toBeNull();
  });

  it('预演：无直播预约时照常通过，并在结论里说明按线上调试', async () => {
    const doubles = makeDebugDoubles({ selects: [[], [], []] });
    const res = await doubles.service.createBooking(debugBody({ preview: true }), {
      userId: ADMIN_ID,
      userName: '管理员',
    });
    expect(res.preview).toBe(true);
    expect(res.message).toContain('没有同时段直播间预约');
    expect(doubles.insertSpy).not.toHaveBeenCalled();
  });

  it('预演通过时返回预演标记，且不落库', async () => {
    const doubles = makeDebugDoubles({
      selects: [[], [], [ELIGIBLE_LIVE]],
    });
    const res = await doubles.service.createBooking(debugBody({ preview: true }), {
      userId: ADMIN_ID,
      userName: '管理员',
    });
    expect(res.preview).toBe(true);
    expect(res.message).toContain('预演');
    expect(doubles.insertSpy).not.toHaveBeenCalled();
  });

  it('单候选直播间：不传 liveBookingId 也自动关联（调试师有房间可去）', async () => {
    const doubles = makeDebugDoubles({ selects: [[], [], [ELIGIBLE_LIVE]] });
    await doubles.service.createBooking(debugBody(), {
      userId: ADMIN_ID,
      userName: '管理员',
    });
    expect(doubles.insertedValues[0]?.linkedLiveBookingId).toBe(ELIGIBLE_LIVE.id);
  });

  it('多候选直播间未选择 → 拒绝创建（不允许默认取第一条）', async () => {
    const doubles = makeDebugDoubles({
      selects: [
        [],
        [],
        [ELIGIBLE_LIVE, { ...ELIGIBLE_LIVE, id: 'live-2', endHour: 17 }],
      ],
    });
    await expect(
      doubles.service.createBooking(debugBody(), {
        userId: ADMIN_ID,
        userName: '管理员',
      }),
    ).rejects.toThrow('请选择本次调试对应的直播间');
    expect(doubles.insertSpy).not.toHaveBeenCalled();
  });

  it('多候选直播间：选中的那一条落库（不是候选里的第一条）', async () => {
    const doubles = makeDebugDoubles({
      selects: [
        [],
        [],
        [ELIGIBLE_LIVE, { ...ELIGIBLE_LIVE, id: 'live-2', endHour: 17 }],
      ],
    });
    const res = await doubles.service.createBooking(
      debugBody({ liveBookingId: 'live-2' }),
      { userId: ADMIN_ID, userName: '管理员' },
    );
    expect(res.status).toBe('confirmed');
    expect(doubles.insertedValues[0]?.linkedLiveBookingId).toBe('live-2');
  });

  it('指定的直播间不在候选内 → 拒绝（前端缓存/并发改时段兜底）', async () => {
    const doubles = makeDebugDoubles({ selects: [[], [], [ELIGIBLE_LIVE]] });
    await expect(
      doubles.service.createBooking(debugBody({ liveBookingId: 'live-404' }), {
        userId: ADMIN_ID,
        userName: '管理员',
      }),
    ).rejects.toThrow('所选直播间与该主播或档期时段不匹配');
  });
});

/* ============================================================
 * 直播域：预演（直播创建本身没有管理员豁免）
 * ============================================================ */

function makeLiveService(): {
  service: LiveBookingService;
  insertSpy: jest.Mock;
} {
  const insertSpy = jest.fn();
  const db = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockResolvedValue([]),
    // 房间校验恒返一间在用直播间；责任运营查询读不到 operator 时按放行处理
    limit: jest.fn().mockResolvedValue([{ name: '直播间B', active: true }]),
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve([]).then(resolve),
    execute: jest.fn().mockResolvedValue([]),
    insert: insertSpy,
  };
  return {
    service: new LiveBookingService(
      fake(db),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
    ),
    insertSpy,
  };
}

describe('直播创建：管理员豁免时间限制', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  const body = {
    roomId: 'r-1',
    bookingDate: DATE,
    streamerNickname: '主播甲',
    operatorName: '运营甲',
    bookingType: 'streamer' as const,
  };

  /**
   * 管理员豁免后的「通过」证明方式：本替身不含 claim 所需的 transaction，
   * 执行会停在后续写入阶段——因此断言**不再出现两道时间守卫的文案**
   * （守卫若仍生效会第一时间抛出，走不到写入阶段）。
   */
  it('窗口外日期 + 已过时段：管理员越过两道时间守卫，普通运营分别被拦（对照）', async () => {
    const admin = makeLiveService();
    const adminOutcome = await admin.service
      .createBooking(
        { ...body, bookingDate: OUT_OF_WINDOW_DATE, startHour: 10, endHour: 12 },
        ADMIN_ID,
        '运营甲',
      )
      .catch((err: unknown) => err);
    const adminText = adminOutcome instanceof Error ? adminOutcome.message : '';
    expect(adminText).not.toContain('不在可预约范围内');
    expect(adminText).not.toContain('已过');

    const operatorWindow = makeLiveService();
    await expect(
      operatorWindow.service.createBooking(
        { ...body, bookingDate: OUT_OF_WINDOW_DATE, startHour: 16, endHour: 18 },
        'u-1',
        '运营甲',
      ),
    ).rejects.toThrow('不在可预约范围内');

    const operatorPast = makeLiveService();
    await expect(
      operatorPast.service.createBooking(
        { ...body, startHour: 10, endHour: 12 },
        'u-1',
        '运营甲',
      ),
    ).rejects.toThrow('时段 10:00 已过');
  });

  it('联动预约（combined）：管理员同样越过窗口与已过守卫', async () => {
    const { service } = makeLiveService();
    const outcome = await service
      .createCombinedBooking(
        {
          roomId: 'r-1',
          bookingDate: OUT_OF_WINDOW_DATE,
          startHour: 10,
          endHour: 12,
          streamerNickname: '主播甲',
          operatorName: '运营甲',
          bookingType: 'streamer',
          needMakeup: true,
          makeupConfig: { makeupRoomId: 'm-1', slotIndex: 5, artistName: '妆造师A' },
        },
        ADMIN_ID,
        '运营甲',
      )
      .catch((err: unknown) => err);
    const text = outcome instanceof Error ? outcome.message : '';
    expect(text).not.toContain('不在可预约范围内');
    expect(text).not.toContain('已过');
    // 普通运营对照：窗口守卫照常生效
    const operator = makeLiveService();
    await expect(
      operator.service.createCombinedBooking(
        {
          roomId: 'r-1',
          bookingDate: OUT_OF_WINDOW_DATE,
          startHour: 16,
          endHour: 18,
          streamerNickname: '主播甲',
          operatorName: '运营甲',
          bookingType: 'streamer',
          needMakeup: true,
          makeupConfig: { makeupRoomId: 'm-1', slotIndex: 5, artistName: '妆造师A' },
        },
        'u-1',
        '运营甲',
      ),
    ).rejects.toThrow('不在可预约范围内');
  });
});

describe('直播创建：以运营身份预演', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN);
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  const body = {
    roomId: 'r-1',
    bookingDate: DATE,
    streamerNickname: '主播甲',
    operatorName: '运营甲',
    bookingType: 'streamer' as const,
  };

  it('预演按运营口径执行：已过时段被拦', async () => {
    const { service } = makeLiveService();
    await expect(
      service.createBooking(
        { ...body, startHour: 10, endHour: 12, preview: true },
        ADMIN_ID,
        '运营甲',
      ),
    ).rejects.toThrow('时段 10:00 已过');
  });

  it('预演通过时返回预演标记，且不落库', async () => {
    const { service, insertSpy } = makeLiveService();
    const res = await service.createBooking(
      { ...body, startHour: 16, endHour: 18, preview: true },
      ADMIN_ID,
      '运营甲',
    );
    expect(res.preview).toBe(true);
    expect(res.message).toContain('预演');
    expect(insertSpy).not.toHaveBeenCalled();
  });

  // 「非管理员携带 preview 被忽略」的落库断言见妆造域的同名对照用例：
  // 三域共用同一 `preview === true && isAdminUserId(userId)` 判定，此处不再重复。
});


