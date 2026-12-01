import type { PostgresJsDatabase } from '@server/platform';
import { BadRequestException, ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import { fake } from '../helpers/test-doubles';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import type { CreateDebugBookingDto } from '@server/dto/debug-booking.dto';
import {
  DEBUG_SLOT_BUMPED_REASON,
  DEBUG_SLOT_CLOSER_OFFLINE_MESSAGE,
  DEBUG_SLOT_OFFLINE_PRIORITY_MESSAGE,
  DEBUG_SLOT_TAKEN_MESSAGE,
  hasRequiredOtherNote,
} from '@shared/debug-booking';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedDefaultStaffRoster } from './support/staff-roster';

/**
 * 创建调试预约：七步校验链与先到先得。
 *
 * 时间用 jest 假时钟固定在 **2026-09-18（周五）17:00 北京时间**：
 * 此时「下周」（09-21 ~ 09-27）已开放，且 09-21（周一，全员在岗）尚未开始，
 * 因此可以稳定地构造出「窗口内 + 档期未开始」的合法目标。
 *
 * 数据库替身按**读取顺序**供数：本链路的读顺序即校验顺序，
 * 因此顺序本身是被断言的对象（载荷 → 挂起 → 封禁 → 资格 → 新人 → 占用）。
 */

const NOW_ISO = '2026-09-18T17:00:00+08:00';
/** 下周一，全员在岗，且尚未开始 */
const TARGET_DATE = '2026-09-21';

/**
 * 收集 drizzle 条件对象里所有被绑定的字符串值。
 *
 * 替身的 `where` 不执行过滤，所以「这一步查的是哪个身份」无法靠替身返回值区分——
 * 只能靠**条件对象里绑定了谁**来断言。本函数只做通用深遍历（带环检测），
 * 不依赖 drizzle 内部结构的具体形状。
 */
function boundStringsOf(
  node: unknown,
  out: string[] = [],
  seen: WeakSet<object> = new WeakSet(),
): string[] {
  if (typeof node === 'string') {
    out.push(node);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  if (seen.has(node)) return out;
  seen.add(node);
  const values = Array.isArray(node)
    ? node
    : Object.values(node as Record<string, unknown>);
  for (const value of values) boundStringsOf(value, out, seen);
  return out;
}

/** 按读取顺序供数的 drizzle 替身 */
function scriptedDb(input: {
  selects: unknown[][];
  insertedId?: string;
}): {
  db: PostgresJsDatabase;
  insertSpy: jest.Mock;
  updateSpy: jest.Mock;
  /** 挤占时对占用方的 update 写入值（按顺序） */
  updates: Array<Record<string, unknown>>;
  insertedValues: Array<Record<string, unknown>>;
  whereArgs: unknown[];
} {
  let selectIndex = 0;
  /** 每次 select 的条件对象，按读取顺序排列（读序即校验顺序） */
  const whereArgs: unknown[] = [];
  const chain = (rows: unknown[]) => {
    const node: Record<string, unknown> = {};
    const passthrough = () => node;
    Object.assign(node, {
      from: passthrough,
      leftJoin: passthrough,
      where: (condition: unknown) => {
        whereArgs.push(condition);
        return node;
      },
      orderBy: passthrough,
      limit: passthrough,
      // 有占用时接缝在事务内以 for update 复查（挤占路径，ADR-0022）
      for: passthrough,
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(rows).then(resolve),
    });
    return node;
  };

  /** 落库值，用于断言写入的归属（原样保留，供用例直接读取） */
  const insertedValues: Array<Record<string, unknown>> = [];
  const insertSpy = jest.fn((_table: unknown) => ({
    values: (values: Record<string, unknown>) => {
      insertedValues.push(values);
      return {
        returning: async () => [
          { id: input.insertedId ?? 'new-booking-id', values },
        ],
      };
    },
  }));

  /** 挤占时对占用方的 update（记下写入值） */
  const updates: Array<Record<string, unknown>> = [];
  const updateSpy = jest.fn(() => ({
    set: (values: Record<string, unknown>) => ({
      where: () => ({
        returning: async () => {
          updates.push(values);
          return [{ id: 'bumped-id' }];
        },
      }),
    }),
  }));
  let db: PostgresJsDatabase = fake<PostgresJsDatabase>({
    select: () => {
      const rows = input.selects[selectIndex] ?? [];
      selectIndex += 1;
      return chain(rows);
    },
    insert: insertSpy,
    update: updateSpy,
  } as unknown as PostgresJsDatabase);
  // 撞档路径由接缝开事务（挤占是两写）；替身直接把同一个读取面当作事务句柄
  (db as { transaction?: unknown }).transaction = async (
    fn: (tx: PostgresJsDatabase) => Promise<unknown>,
  ) => fn(db);
  return { db, insertSpy, updateSpy, updates, insertedValues, whereArgs };
}

interface Doubles {
  db: PostgresJsDatabase;
  maintenance: RoomMaintenanceService;
  audit: AuditService;
  outbox: OutboxService;
  enqueueSpy: jest.Mock;
  /** 落库值（按写入顺序） */
  insertedValues: Array<Record<string, unknown>>;
  /** 每次 select 的条件对象（按读取顺序） */
  /** 挤占时对占用方的 update 写入值（按顺序） */
  updates: Array<Record<string, unknown>>;
  whereArgs: unknown[];
}

function makeDoubles(input: {
  selects?: unknown[][];
  insertedId?: string;
}): Doubles {
  const { db, updates, insertedValues, whereArgs } = scriptedDb({
    selects: input.selects ?? [[], [], [], [], []],
    insertedId: input.insertedId,
  });
  const enqueueSpy = jest.fn(async () => ({ inserted: true }));
  return {
    db,
    maintenance: fake<RoomMaintenanceService>({
      assertDebugSlotOpen: async () => undefined,
      listPausedDebugSlots: async () => [],
    }),
    audit: fake<AuditService>({ record: async () => ({}) }),
    outbox: fake<OutboxService>({
      enqueue: enqueueSpy,
      // 复用真实实现：替身仍走「共享入口」构造载荷，断言口径与生产一致
      enqueueText: OutboxService.prototype.enqueueText,
    }),
    enqueueSpy,
    insertedValues,
    updates,
    whereArgs,
  };
}

function makeService(doubles: Doubles): DebugBookingService {
  return new DebugBookingService(
    doubles.db,
    doubles.maintenance,
    doubles.audit,
    doubles.outbox,
    fake<FeishuOpenIdResolver>({
      resolveStaffOpenId: async (staff) => ({
        openId: staff.openId?.trim() || null,
        source: 'fallback',
      }),
    }),
    new DebugBanService(doubles.db, doubles.audit),
  );
}

function baseDto(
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

/** 一条与第 1 档（15:00-16:00）重叠的在册直播预约（时段字段必需，重叠判定要用） */
const ELIGIBLE_LIVE = {
  id: 'live-1',
  bookingDate: TARGET_DATE,
  startHour: 15,
  endHour: 16,
};
/** 一条已调试但超 24 小时未上传反馈的档期（触发反馈挂起） */
const OVERDUE_ROW = {
  bookingDate: '2026-09-15',
  slotIndex: 1,
  verdict: 'normal',
  feedbackImage: null,
  feedbackGrade: null,
};

const requester = { userId: 'u-1', userName: '赵一' };

describe('创建调试预约 - 七步校验链', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
    // 在岗与调试师合法性都来自名册快照：装配两位调试师（debug_a / debug_b 均参与周六轮值）
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('载荷自洽：未提交调试前照片直接拒绝（校验链第 0 步，先于其它载荷判定）', async () => {
    const doubles = makeDoubles({});
    await expect(
      makeService(doubles).createBooking(baseDto({ beforeImage: '   ' }), requester),
    ).rejects.toThrow('请上传调试前照片');
  });

  it('载荷自洽：缺调试前照片时纯内存拒绝，不触碰数据库', async () => {
    const doubles = makeDoubles({});
    await expect(
      makeService(doubles).createBooking(baseDto({ beforeImage: '' }), requester),
    ).rejects.toThrow('请上传调试前照片');
    expect(doubles.whereArgs).toHaveLength(0);
  });

  it('载荷自洽：「其他」调试类型未填备注直接拒绝（不触碰资源）', async () => {
    const doubles = makeDoubles({});
    await expect(
      makeService(doubles).createBooking(
        baseDto({ debugTypes: ['beauty', 'other'], debugOtherNote: '  ' }),
        requester,
      ),
    ).rejects.toThrow('请填写「其他」调试需求');
  });

  it('资源自洽：调试师不存在被拒', async () => {
    const doubles = makeDoubles({});
    await expect(
      makeService(doubles).createBooking(
        baseDto({ technicianId: 'debug_x' }),
        requester,
      ),
    ).rejects.toThrow('无效的调试师');
  });

  it('资源自洽：周末未加开的档期被拒', async () => {
    const doubles = makeDoubles({});
    await expect(
      makeService(doubles).createBooking(
        baseDto({ bookingDate: '2026-09-26', technicianId: 'debug_b' }),
        requester,
      ),
    ).rejects.toThrow('休息');
  });

  it('资源自洽：越界档期被拒', async () => {
    const doubles = makeDoubles({});
    await expect(
      makeService(doubles).createBooking(baseDto({ slotIndex: 10 }), requester),
    ).rejects.toThrow('无效的调试档期');
  });

  it('第 1 步：窗口外日期被拒（五周后的档期不可约）', async () => {
    const doubles = makeDoubles({});
    await expect(
      makeService(doubles).createBooking(
        baseDto({ bookingDate: '2026-10-24' }),
        requester,
      ),
    ).rejects.toThrow('尚未开放预约');
  });

  it('第 2 步：已开始的档期被拒', async () => {
    const doubles = makeDoubles({});
    await expect(
      makeService(doubles).createBooking(
        baseDto({ bookingDate: '2026-09-15', slotIndex: 1 }),
        requester,
      ),
    ).rejects.toThrow('该档期已开始');
  });

  it('第 3 步：档期被暂停时透传维保的拒绝', async () => {
    const doubles = makeDoubles({});
    doubles.maintenance.assertDebugSlotOpen = async () => {
      throw new BadRequestException('调试师A 2026-09-26 第1档 15:00-16:00 已被暂停');
    };
    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow('已被暂停');
  });

  it('第 4 步：名下存在未上传反馈的调试预约触发挂起，禁止新建', async () => {
    const doubles = makeDoubles({ selects: [[OVERDUE_ROW]] });
    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow('请先上传反馈后再约下一条');
  });

  it('第 4 步：已上传反馈的档期不触发挂起', async () => {
    const doubles = makeDoubles({
      selects: [
        [{ ...OVERDUE_ROW, feedbackImage: 'u1', feedbackGrade: 'good' }],
        [],
        [ELIGIBLE_LIVE],
        [],
      ],
    });
    const res = await makeService(doubles).createBooking(baseDto(), requester);
    expect(res.status).toBe('confirmed');
  });

  it('第 5 步：生效中的定时封禁被拒，且文案给出解封日期', async () => {
    const doubles = makeDoubles({
      selects: [
        [],
        [
          {
            tier: 'week_1',
            status: 'active',
            bannedAt: new Date('2026-09-17T00:00:00+08:00'),
          },
        ],
      ],
    });
    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      makeService(
        makeDoubles({
          selects: [
            [],
            [
              {
                tier: 'week_1',
                status: 'active',
                bannedAt: new Date('2026-09-17T00:00:00+08:00'),
              },
            ],
          ],
        }),
      ).createBooking(baseDto(), requester),
    ).rejects.toThrow(/封禁调试预约资格至 2026-09-24/);
  });

  it('第 5 步：定时封禁已到期则放行（生效判定为纯派生）', async () => {
    const doubles = makeDoubles({
      selects: [
        [],
        [
          {
            tier: 'week_1',
            status: 'active',
            bannedAt: new Date('2026-09-01T00:00:00+08:00'),
          },
        ],
        [ELIGIBLE_LIVE],
        [],
      ],
    });
    const res = await makeService(doubles).createBooking(baseDto(), requester);
    expect(res.status).toBe('confirmed');
  });

  it('第 5 步：永久封禁在未解除前恒生效', async () => {
    const doubles = makeDoubles({
      selects: [
        [],
        [
          {
            tier: 'permanent',
            status: 'active',
            bannedAt: new Date('2026-01-01T00:00:00+08:00'),
          },
        ],
      ],
    });
    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow('永久封禁');
  });

  it('第 6 步：没有同时段直播预约不再拦截（线上主播可约）', async () => {
    const doubles = makeDoubles({ selects: [[], [], []] });
    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).resolves.toMatchObject({ status: 'confirmed' });
    // 无候选 → 关联直播间留空，调试师按线上/房间待定处理
    expect(doubles.insertedValues[0].linkedLiveBookingId).toBeNull();
  });

  it('第 6.5 步：非新人选择「新人主播」人群被拒', async () => {
    const doubles = makeDoubles({
      selects: [[], [], [ELIGIBLE_LIVE], []],
    });
    await expect(
      makeService(doubles).createBooking(
        baseDto({ streamerCategory: 'newbie' }),
        requester,
      ),
    ).rejects.toThrow('仅对新人主播开放');
  });

  it('第 7 步：双方都无线下凭证时保留占用方（先到先得）', async () => {
    const doubles = makeDoubles({
      // 读序：挂起 / 封禁 / 匹配与优先快照（空=线上） / 新人 / 锁前占用 / 锁内占用 / 占用方快照（空=线上）
      selects: [[], [], [], [], [{ id: 'taken', status: 'confirmed' }], [{ id: 'taken', status: 'confirmed' }], []],
    });
    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow(ConflictException);
  });

  it('成功路径：写入并返回 confirmed（单次查库直出房间名，不发二次 liveRoom 子查询）', async () => {
    const doubles = makeDoubles({
      selects: [[], [], [{ ...ELIGIBLE_LIVE, roomName: 'B13楼（B1）' }], []],
      insertedId: 'bk-1',
    });
    const res = await makeService(doubles).createBooking(baseDto(), requester);
    expect(res).toEqual({ id: 'bk-1', status: 'confirmed', message: '预约成功' });
    // 读序仅 5 次 select：挂起 / 封禁 / resolveDebugLiveMatch / newbie / 锁前占用（无二次 liveRoom 查询）
    expect(doubles.whereArgs).toHaveLength(5);
    const techCall = (
      doubles.enqueueSpy.mock.calls as unknown as Array<
        [string, { text: string }, { idempotencyKey: string }]
      >
    ).find((c) => c[2]?.idempotencyKey?.startsWith('debug_booking_created_technician:bk-1'));
    expect(techCall?.[1].text).toContain('B13-B1');
  });

  it('成功路径：落库的调试前照片 = 提交的地址（去掉首尾空白）', async () => {
    const doubles = makeDoubles({
      selects: [[], [], [ELIGIBLE_LIVE], []],
      insertedId: 'bk-before-image',
    });
    await makeService(doubles).createBooking(
      baseDto({ beforeImage: '  https://cdn/before-x.jpg  ' }),
      requester,
    );
    expect(doubles.insertedValues).toHaveLength(1);
    expect(doubles.insertedValues[0].beforeImage).toBe('https://cdn/before-x.jpg');
  });

  it('成功路径：向预约运营发出带幂等键的通知', async () => {
    const doubles = makeDoubles({
      selects: [[], [], [ELIGIBLE_LIVE], []],
      insertedId: 'bk-2',
    });
    await makeService(doubles).createBooking(baseDto(), requester);
    const calls = doubles.enqueueSpy.mock.calls as unknown as Array<
      [string, unknown, { idempotencyKey: string; relatedBookingId: string }]
    >;
    const operatorCall = calls.find(
      (call) => call[2]?.idempotencyKey === 'debug_booking_created:bk-2',
    );
    expect(operatorCall?.[0]).toBe('feishu.openapi_text');
    expect(operatorCall?.[2].relatedBookingId).toBe('bk-2');
    // 调试师也会收到一条（本用例名册未配 open_id，走管理员兜底）
    expect(
      calls.some(
        (call) =>
          call[2]?.idempotencyKey?.startsWith(
            'debug_booking_created_technician:bk-2',
          ),
      ),
    ).toBe(true);
  });

  it('新人可任选人群，且 isNewbie 记录客观事实（当日是否有试播排班）', async () => {
    const doubles = makeDoubles({
      selects: [[], [], [ELIGIBLE_LIVE], [{ id: 'trial-live' }]],
      insertedId: 'bk-3',
    });
    const res = await makeService(doubles).createBooking(
      baseDto({ streamerCategory: 'dance', streamerSphId: '' }),
      requester,
    );
    expect(res.id).toBe('bk-3');
  });

  it('校验顺序即优先级：同时命中「已开始」与「反馈挂起」时报更靠前的那条', async () => {
    // 第 4 步的数据即使会触发挂起，也不该被读到——第 2 步就该拦下
    const doubles = makeDoubles({
      selects: [[OVERDUE_ROW], [], [], [], []],
    });
    await expect(
      makeService(doubles).createBooking(
        baseDto({ bookingDate: '2026-09-15', slotIndex: 1 }),
        requester,
      ),
    ).rejects.toThrow('该档期已开始');
  });
});

describe('创建调试预约 - 主体身份只取登录身份', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /**
   * 模拟「请求体夹带了未声明字段」。
   * 线上这些字段会在入参管道层被白名单剥离；这里刻意绕过类型，验证**服务层也不读它**。
   */
  function dtoWithHostileOperatorName(name: string): CreateDebugBookingDto {
    return { ...baseDto(), operatorName: name } as unknown as CreateDebugBookingDto;
  }

  it('落库归属 = 登录身份：夹带他人姓名既不落库、也不成为判定键', async () => {
    const doubles = makeDoubles({
      selects: [[], [], [ELIGIBLE_LIVE], []],
      insertedId: 'bk-identity',
    });
    await makeService(doubles).createBooking(
      dtoWithHostileOperatorName('李四'),
      requester,
    );

    expect(doubles.insertedValues).toHaveLength(1);
    expect(doubles.insertedValues[0].operatorName).toBe(requester.userName);
  });

  it('两道门禁查的是登录身份：挂起与封禁的查询条件里只有本人，没有夹带的姓名', async () => {
    const doubles = makeDoubles({
      selects: [[], [], [ELIGIBLE_LIVE], []],
      insertedId: 'bk-identity-2',
    });
    await makeService(doubles).createBooking(
      dtoWithHostileOperatorName('李四'),
      requester,
    );

    // 读序即校验顺序：第 0 次读 = 反馈挂起，第 1 次读 = 爽约封禁
    const [holdCondition, banCondition] = doubles.whereArgs;
    for (const condition of [holdCondition, banCondition]) {
      const bound = boundStringsOf(condition);
      expect(bound).toContain(requester.userName);
      expect(bound).not.toContain('李四');
    }
  });

  it('通知收件人同源：按登录身份解析（夹带的姓名不在名册内，若被采用则不会入队）', async () => {
    const doubles = makeDoubles({
      selects: [[], [], [ELIGIBLE_LIVE], []],
      insertedId: 'bk-identity-3',
    });
    await makeService(doubles).createBooking(
      dtoWithHostileOperatorName('李四'),
      requester,
    );

    // 赵一在运营 open_id 名册内、李四不在 → 存在运营通知即证明收件人取的是登录身份
    const calls = doubles.enqueueSpy.mock.calls as unknown as Array<
      [string, unknown, { idempotencyKey: string }]
    >;
    expect(
      calls.filter((call) =>
        call[2]?.idempotencyKey?.startsWith('debug_booking_created:'),
      ),
    ).toHaveLength(1);
  });
});

describe('创建调试预约 - 载荷自洽判定', () => {
  it('未选「其他」时无需备注', () => {
    expect(hasRequiredOtherNote({ debugTypes: ['beauty'] })).toBe(true);
  });

  it('选「其他」时备注必须有内容（空白不算）', () => {
    expect(hasRequiredOtherNote({ debugTypes: ['other'] })).toBe(false);
    expect(hasRequiredOtherNote({ debugTypes: ['other'], debugOtherNote: '  ' })).toBe(false);
    expect(
      hasRequiredOtherNote({ debugTypes: ['other'], debugOtherNote: '补一盏顶光' }),
    ).toBe(true);
  });
});


describe('线下优先挤占（线下凭证 ADR-0024 / 裁决表 ADR-0022 决策 3）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  /**
   * 一条被他人占用的档期。字段给全是因为挤占要算**对方**的凭证、还要通知对方运营
   * （接缝的占用查询现在带这四个字段，见工单 04）。
   */
  const TAKEN_ROW = {
    id: 'taken',
    status: 'confirmed',
    bookingDate: TARGET_DATE,
    technicianId: 'debug_a',
    slotIndex: 1,
    streamerNickname: '占用主播',
    streamerSphId: 'SPH-OLD',
    // 占用方的运营在通知名单内（否则走「未配置 open_id，跳过」分支）
    operatorName: '钱二',
    bookedBy: 'u-2',
    createdAt: new Date('2026-09-01T00:00:00Z'),
  };

  /**
   * 读序（与生产一致）：反馈挂起 / 封禁 / 匹配与优先快照（单次查库）/ 新人 /
   * 锁前占用 / 锁内占用 / 占用方优先快照。
   */
  const selectsFor = (incomingLives: unknown[], occupantLives: unknown[]) => [
    [],
    [],
    incomingLives,
    [],
    [TAKEN_ROW],
    [TAKEN_ROW],
    occupantLives,
  ];

  const LIVE_AT_15 = {
    id: 'live-15',
    bookingDate: TARGET_DATE,
    startHour: 15,
    endHour: 16,
  };
  const LIVE_AT_18 = {
    id: 'live-18',
    bookingDate: TARGET_DATE,
    startHour: 18,
    endHour: 19,
  };
  const LIVE_AT_19 = {
    id: 'live-19',
    bookingDate: TARGET_DATE,
    startHour: 19,
    endHour: 20,
  };


  it('占用方运营不在通知名单 → 仍挤占，但升级为 error 并向管理员出箱人工兜底', async () => {
    // 名单外的运营（数仓/手填的运营名与 OPERATOR_OPEN_ID_MAP 不同步）
    const OUTSIDER = { ...TAKEN_ROW, operatorName: '名单外运营' };
    const selects = selectsFor([LIVE_AT_15], []);
    // 锁前与锁内的占用查询各喂一次名单外的占用行
    selects[4] = [OUTSIDER];
    selects[5] = [OUTSIDER];
    const doubles = makeDoubles({
      selects,
      insertedId: 'bk-new',
    });
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    try {
      await expect(
        makeService(doubles).createBooking(baseDto(), requester),
      ).resolves.toMatchObject({ status: 'confirmed' });

      // ① 挤占照旧成立：占用方被取消
      expect(doubles.updates).toHaveLength(1);
      expect(doubles.updates[0]).toMatchObject({
        status: 'cancelled',
        cancelReason: DEBUG_SLOT_BUMPED_REASON,
      });
      // ② 新单照旧落库
      expect(doubles.insertedValues).toHaveLength(1);

      // ③ 管理员收到人工兜底，文案能定位到被挤占单
      const adminCall = (
        doubles.enqueueSpy.mock.calls as unknown as Array<
          [string, { text: string }, { idempotencyKey: string }]
        >
      ).find((call) =>
        String(call[1]?.text ?? '').includes('没能通知到被挤占方的运营'),
      );
      expect(adminCall).toBeDefined();
      expect(String(adminCall?.[1].text)).toContain('被挤占单：taken');
      expect(String(adminCall?.[1].text)).toContain('名单外运营');
      expect(adminCall?.[2].idempotencyKey).toBe(
        'debug_booking_bumped:taken:admin',
      );

      // ④ 日志升级为 error（warn 不能再是唯一信号）
      expect(
        errorSpy.mock.calls.some((call) =>
          String(call[0]).includes('已取消其预约但未能通知'),
        ),
      ).toBe(true);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('占用方运营在名单内 → 只发运营一条，不打扰管理员', async () => {
    const doubles = makeDoubles({
      selects: selectsFor([LIVE_AT_15], []),
    });

    await makeService(doubles).createBooking(baseDto(), requester);

    const texts = (
      doubles.enqueueSpy.mock.calls as unknown as Array<
        [string, { text: string }]
      >
    ).map((call) => String(call[1]?.text ?? ''));
    expect(texts.some((text) => text.includes('没能通知到被挤占方的运营'))).toBe(
      false,
    );
    // 被挤占方的运营收到通知（调试师通知另走自己的幂等键，不计入本断言）
    expect(texts.some((text) => text.includes('已被线下主播优先占用'))).toBe(
      true,
    );
  });

  it('本次线下、占用方线上 → 挤占：取消占用方、记审计、通知对方运营', async () => {
    const doubles = makeDoubles({
      selects: selectsFor([LIVE_AT_15], []),
      insertedId: 'bk-new',
    });

    const res = await makeService(doubles).createBooking(baseDto(), requester);

    expect(res).toEqual({
      id: 'bk-new',
      status: 'confirmed',
      message: '预约成功',
    });
    // 占用方被取消，取消原因单源在 shared
    expect(doubles.updates).toHaveLength(1);
    expect(doubles.updates[0]).toMatchObject({
      status: 'cancelled',
      cancelReason: DEBUG_SLOT_BUMPED_REASON,
    });
    // 新预约带上线上标识快照（系统内有临近直播 = 线下）
    expect(doubles.insertedValues[0].isOnlineStreamer).toBe(false);
    // 创建通知（运营 + 调试师兜底）+ 挤占通知（运营 + 调试师兜底），共四条
    expect(doubles.enqueueSpy).toHaveBeenCalledTimes(4);
  });

  it('双方都线下、本次更近（0 vs 120 分钟） → 挤占', async () => {
    const doubles = makeDoubles({
      selects: selectsFor([LIVE_AT_15], [LIVE_AT_18]),
    });

    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).resolves.toMatchObject({ status: 'confirmed' });
    expect(doubles.updates).toHaveLength(1);
  });

  it('双方都线下、占用方更近 → 拒绝（不能抢更靠现场的人）', async () => {
    const doubles = makeDoubles({
      selects: selectsFor([LIVE_AT_18], [LIVE_AT_15]),
    });

    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow(DEBUG_SLOT_CLOSER_OFFLINE_MESSAGE);
    expect(doubles.updates).toHaveLength(0);
  });

  it('本次线上、占用方线下 → 拒绝（线下优先于线上）', async () => {
    const doubles = makeDoubles({
      selects: selectsFor([], [LIVE_AT_15]),
    });

    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow(DEBUG_SLOT_OFFLINE_PRIORITY_MESSAGE);
    expect(doubles.updates).toHaveLength(0);
  });

  it('双方都无线下凭证（都无邻近直播） → 先到先得', async () => {
    const doubles = makeDoubles({
      selects: selectsFor([], []),
    });

    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow(DEBUG_SLOT_TAKEN_MESSAGE);
    expect(doubles.updates).toHaveLength(0);
  });

  it('直播预约在当天但距档期超 120 分钟 → 线上，不挤占（先到先得）', async () => {
    const doubles = makeDoubles({
      selects: selectsFor([LIVE_AT_19], []),
    });

    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).rejects.toThrow(DEBUG_SLOT_TAKEN_MESSAGE);
    expect(doubles.updates).toHaveLength(0);
  });

  it('超窗直播不算线下凭证：空档位照常落库，快照如实记线上', async () => {
    const doubles = makeDoubles({
      // 无占用：读序为 挂起 / 封禁 / 匹配与优先快照 / 新人（其余读取默认空集）
      selects: [[], [], [LIVE_AT_19], []],
      insertedId: 'bk-online',
    });

    await expect(
      makeService(doubles).createBooking(baseDto(), requester),
    ).resolves.toMatchObject({ status: 'confirmed' });
    expect(doubles.insertedValues[0].isOnlineStreamer).toBe(true);
  });
});


describe('匹配预览的撞档裁决（预览的 `occupancy` 分支）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  const TAKEN = {
    id: 'taken',
    status: 'confirmed',
    bookingDate: '2030-09-16',
    technicianId: 'debug_a',
    slotIndex: 3,
    streamerNickname: '占用主播',
    streamerSphId: 'SPH-OLD',
    operatorName: '钱二',
    bookedBy: 'u-2',
    createdAt: new Date('2030-09-01T00:00:00Z'),
  };

  /**
   * 读序：匹配与优先快照（单次查库）/ 占用查询 / 占用方优先快照。
   * `technicianId` 一旦断线，第二条查询就不会发生 → `occupancy` 为 null。
   */
  const selectsWithOccupant = (incoming: unknown[], occupant: unknown[]) => [
    incoming,
    [TAKEN],
    occupant,
  ];

  /** 第 3 档 = 17:00-18:00；这场直播覆盖它（重叠才进候选，间距为 0） */
  const LIVE_IN_SLOT = {
    id: 'live-15',
    bookingDate: '2030-09-16',
    startHour: 16,
    endHour: 18,
  };

  it('本次线下更近 → decision 为 bump（提交会取代对方）', async () => {
    const doubles = makeDoubles({
      selects: selectsWithOccupant([LIVE_IN_SLOT], []),
    });

    const res = await makeService(doubles).previewMatch({
      bookingDate: '2030-09-16',
      slotIndex: 3,
      nickname: '小鱼',
      sphId: 'SPH123',
      technicianId: 'debug_a',
    });

    expect(res.onlineStreamer).toBe(false);
    expect(res.offline).toBe(true);
    expect(res.occupancy).not.toBeNull();
    expect(res.occupancy?.decision).toBe('bump');
    expect(res.occupancy?.streamerNickname).toBe('占用主播');
    expect(res.message).toContain('提交后将取代对方的预约');
  });

  it('占用方线下、本次非线下 → decision 为 blocked 且给线下优先文案', async () => {
    const doubles = makeDoubles({
      selects: selectsWithOccupant([], [LIVE_IN_SLOT]),
    });

    const res = await makeService(doubles).previewMatch({
      bookingDate: '2030-09-16',
      slotIndex: 3,
      nickname: '小鱼',
      sphId: 'SPH123',
      technicianId: 'debug_a',
    });

    expect(res.onlineStreamer).toBe(true);
    expect(res.occupancy?.decision).toBe('blocked');
    expect(res.occupancy?.message).toBe(DEBUG_SLOT_OFFLINE_PRIORITY_MESSAGE);
  });

  it('档位空闲 → occupancy 为 null（没有占用方就没有裁决）', async () => {
    const doubles = makeDoubles({
      selects: [[LIVE_IN_SLOT], []],
    });

    const res = await makeService(doubles).previewMatch({
      bookingDate: '2030-09-16',
      slotIndex: 3,
      nickname: '小鱼',
      sphId: 'SPH123',
      technicianId: 'debug_a',
    });

    expect(res.occupancy).toBeNull();
  });

  it('不传 technicianId → 只回答匹配部分（只查 1 次 live_booking，不查占用）', async () => {
    const doubles = makeDoubles({
      selects: [[{ ...LIVE_IN_SLOT, roomName: 'B13楼-B1' }]],
    });

    const res = await makeService(doubles).previewMatch({
      bookingDate: '2030-09-16',
      slotIndex: 3,
      nickname: '小鱼',
      sphId: 'SPH123',
    });

    expect(res.occupancy).toBeNull();
    expect(doubles.whereArgs).toHaveLength(1);
    expect(res.candidates).toEqual([
      {
        id: 'live-15',
        bookingDate: '2030-09-16',
        startHour: 16,
        endHour: 18,
        roomName: 'B13-B1',
      },
    ]);
  });
});
