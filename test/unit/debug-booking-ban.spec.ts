import type { PostgresJsDatabase } from '@server/platform';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { fake } from '../helpers/test-doubles';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import { resolveAdminUserIds } from '@server/common/admin-ids';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedDefaultStaffRoster } from './support/staff-roster';
import type {
  AppealDebugBanDto,
  LiftDebugBanDto,
  ResolveDebugBanAppealDto,
} from '@server/dto/debug-booking.dto';

/**
 * 爽约封禁阶梯与申诉（工单 07）。
 *
 * 假时钟固定在 **2026-09-18（周五）17:00 北京时间**，用于定时档的到期派生判定。
 */

const NOW_ISO = '2026-09-18T17:00:00+08:00';
const ADMIN_USER_ID = resolveAdminUserIds()[0];
const ADMIN = { userId: ADMIN_USER_ID, userName: '管理员乙' };
const OPERATOR = { userId: 'u-operator', userName: '赵一' };
const OTHER_OPERATOR = { userId: 'u-other', userName: '李四' };

const appealDto = (reason = '当天设备故障'): AppealDebugBanDto =>
  ({ reason }) as AppealDebugBanDto;
const liftDto = (reason = '核实无误'): LiftDebugBanDto =>
  ({ reason }) as LiftDebugBanDto;
const resolveDto = (
  overrides: Partial<ResolveDebugBanAppealDto> = {},
): ResolveDebugBanAppealDto =>
  ({ approved: true, ...overrides }) as ResolveDebugBanAppealDto;

/** 一条爽约记录（`countNoShows` 只看行数，字段本身无关） */
const NO_SHOW_ROW = { id: 'bk-x' };

/** 一条 1 周封禁记录（`bannedAt` 可覆盖以测试到期派生） */
function banRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ban-1',
    operatorName: '赵一',
    tier: 'week_1',
    threshold: 2,
    noShowCount: 2,
    status: 'active',
    bannedAt: new Date('2026-09-16T10:00:00+08:00'),
    liftedAt: null,
    liftedBy: null,
    liftReason: null,
    appealStatus: 'none',
    appealReason: null,
    appealedAt: null,
    triggerBookingId: 'bk-1',
    triggerBookingDate: '2026-09-15',
    triggerSlotIndex: 1,
    triggerSlotName: '第1档 15:00-16:00',
    triggerStreamerNickname: '小鱼',
    ...overrides,
  };
}

interface Doubles {
  db: PostgresJsDatabase;
  audit: AuditService;
  insertValuesSpy: jest.Mock;
  updateSetSpy: jest.Mock;
}

function makeDoubles(input: {
  selects?: unknown[][];
  insertedRows?: unknown[];
  updatedRows?: unknown[];
}): Doubles {
  let selectIndex = 0;
  const node = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {};
    const passthrough = () => chain;
    Object.assign(chain, {
      from: passthrough,
      where: passthrough,
      orderBy: passthrough,
      leftJoin: passthrough,
      limit: passthrough,
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(rows).then(resolve),
    });
    return chain;
  };

  const insertValuesSpy = jest.fn();
  const insertedRows = input.insertedRows ?? [{ id: 'ban-new' }];
  const insertSpy = jest.fn(() => ({
    values: (values: unknown) => {
      insertValuesSpy(values);
      return {
        onConflictDoNothing: () => ({
          returning: async () => insertedRows,
        }),
      };
    },
  }));

  const updateSetSpy = jest.fn();
  const updatedRows = input.updatedRows ?? [{ id: 'ban-1' }];
  const updateSpy = jest.fn(() => ({
    set: (values: unknown) => {
      updateSetSpy(values);
      return { where: () => ({ returning: async () => updatedRows }) };
    },
  }));

  const db = fake<PostgresJsDatabase>({
    select: () => {
      const rows = input.selects?.[selectIndex] ?? [];
      selectIndex += 1;
      return node(rows);
    },
    insert: insertSpy,
    update: updateSpy,
  });

  return {
    db,
    audit: fake<AuditService>({ record: async () => ({}) }),
    insertValuesSpy,
    updateSetSpy,
  };
}

function makeBanService(doubles: Doubles): DebugBanService {
  return new DebugBanService(doubles.db, doubles.audit);
}

/**
 * 接线用例用：把预约服务与封禁服务接到**同一批替身**上，
 * 这样「创建时被封禁拦住」「确认即触发阶梯」两条跨服务链路能被真实驱动。
 */
function makeBookingService(doubles: Doubles): DebugBookingService {
  return new DebugBookingService(
    doubles.db,
    fake<RoomMaintenanceService>({
      assertDebugSlotOpen: async () => undefined,
      listPausedDebugSlots: async () => [],
    }),
    doubles.audit,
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
    makeBanService(doubles),
  );
}

/** 造 n 条爽约记录（`countNoShows` 按行数计） */
const noShows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ ...NO_SHOW_ROW, id: `bk-${i}` }));

// 名册是调试师合法性与在岗判定的唯一来源：创建路径与确认路径都会读它
beforeEach(() => {
  resetStaffSnapshotForTests();
  seedDefaultStaffRoster();
});

afterAll(() => {
  resetStaffSnapshotForTests();
});

describe('封禁阶梯触发', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  it('累计 2 次（首次命中）→ 触发 1 周封禁', async () => {
    const doubles = makeDoubles({
      selects: [noShows(2), []],
    });
    const res = await makeBanService(doubles).evaluateNoShowBan('赵一', 'bk-1');

    expect(res).toMatchObject({ tier: 'week_1', threshold: 2, noShowCount: 2 });
    expect(doubles.insertValuesSpy.mock.calls[0][0]).toMatchObject({
      operatorName: '赵一',
      tier: 'week_1',
      threshold: 2,
      noShowCount: 2,
      triggerBookingId: 'bk-1',
      status: 'active',
    });
  });

  it('累计 1 次 → 未达阈值，不触发也不写库', async () => {
    const doubles = makeDoubles({ selects: [noShows(1)] });
    const res = await makeBanService(doubles).evaluateNoShowBan('赵一', 'bk-1');

    expect(res).toBeNull();
    expect(doubles.insertValuesSpy).not.toHaveBeenCalled();
  });

  it('第 3 次爽约：命中同一档（2 已触发过）→ 不重复封禁', async () => {
    const doubles = makeDoubles({
      selects: [noShows(3), [{ id: 'ban-existing' }]],
    });
    const res = await makeBanService(doubles).evaluateNoShowBan('赵一', 'bk-3');

    expect(res).toBeNull();
    expect(doubles.insertValuesSpy).not.toHaveBeenCalled();
  });

  it('累计 4 次（首次命中）→ 触发 2 周封禁', async () => {
    const doubles = makeDoubles({ selects: [noShows(4), []] });
    const res = await makeBanService(doubles).evaluateNoShowBan('赵一', 'bk-4');
    expect(res).toMatchObject({ tier: 'week_2', threshold: 4 });
  });

  it('第 5 次爽约：4 已触发过 → 不重复封禁', async () => {
    const doubles = makeDoubles({
      selects: [noShows(5), [{ id: 'ban-existing' }]],
    });
    expect(await makeBanService(doubles).evaluateNoShowBan('赵一')).toBeNull();
    expect(doubles.insertValuesSpy).not.toHaveBeenCalled();
  });

  it('累计 6 次（首次命中）→ 触发永久封禁', async () => {
    const doubles = makeDoubles({ selects: [noShows(6), []] });
    const res = await makeBanService(doubles).evaluateNoShowBan('赵一', 'bk-6');
    expect(res).toMatchObject({ tier: 'permanent', threshold: 6 });
  });

  it('6 已触发过后再评估 → 不重复触发', async () => {
    const doubles = makeDoubles({
      selects: [noShows(6), [{ id: 'ban-existing' }]],
    });
    expect(await makeBanService(doubles).evaluateNoShowBan('赵一')).toBeNull();
  });

  it('触发时写审计（ban.create）并带上触发场次', async () => {
    const doubles = makeDoubles({ selects: [noShows(2), []] });
    const recordSpy = jest.spyOn(doubles.audit, 'record');
    await makeBanService(doubles).evaluateNoShowBan('赵一', 'bk-1', OPERATOR);

    expect(recordSpy.mock.calls[0][0]).toMatchObject({
      bookingId: 'bk-1',
      action: 'ban.create',
      afterState: { operatorName: '赵一', tier: 'week_1', threshold: 2 },
    });
  });

  it('并发下被唯一约束拦下（写入 0 行）→ 不重复触发、不写审计', async () => {
    const doubles = makeDoubles({ selects: [noShows(2), []], insertedRows: [] });
    const recordSpy = jest.spyOn(doubles.audit, 'record');
    const res = await makeBanService(doubles).evaluateNoShowBan('赵一', 'bk-1');

    expect(res).toBeNull();
    expect(recordSpy).not.toHaveBeenCalled();
  });

  it('空运营名短路，不发查询', async () => {
    const doubles = makeDoubles({ selects: [] });
    expect(await makeBanService(doubles).evaluateNoShowBan('  ')).toBeNull();
    expect(doubles.insertValuesSpy).not.toHaveBeenCalled();
  });
});

describe('封禁生效判定（纯派生，无解封动作）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  it('1 周封禁：未满 7 天生效，满 7 天后自动失效', async () => {
    // 09-16 10:00 起封 7 天 → 09-23 10:00 到期；现在 09-18 未到期
    const active = makeDoubles({
      selects: [[banRow()], noShows(2)],
    });
    const res = await makeBanService(active).getMyBans('赵一');
    expect(res.activeBan?.id).toBe('ban-1');

    // 08-31 起封 → 09-07 就已到期，无需任何解封动作
    const expired = makeDoubles({
      selects: [[banRow({ bannedAt: new Date('2026-08-31T10:00:00+08:00') })], noShows(2)],
    });
    const expiredRes = await makeBanService(expired).getMyBans('赵一');
    expect(expiredRes.items[0].active).toBe(false);
    expect(expiredRes.activeBan).toBeNull();
  });

  it('恰好到期时刻不生效（>= 与 > 的边界）', async () => {
    jest.setSystemTime(new Date('2026-09-23T10:00:00+08:00'));
    const doubles = makeDoubles({ selects: [[banRow()], noShows(2)] });
    const res = await makeBanService(doubles).getMyBans('赵一');
    expect(res.items[0].active).toBe(false);
  });

  it('永久档未被解除时恒生效', async () => {
    const far = makeDoubles({
      selects: [
        [banRow({ tier: 'permanent', threshold: 6, noShowCount: 6 })],
        noShows(6),
      ],
    });
    jest.setSystemTime(new Date('2030-01-01T00:00:00+08:00'));
    const res = await makeBanService(far).getMyBans('赵一');
    expect(res.items[0].active).toBe(true);
    expect(res.items[0].until).toBeNull();
  });

  it('生效中的封禁里，永久档优先于定时档', async () => {
    const doubles = makeDoubles({
      selects: [
        [
          banRow({ id: 'ban-week', tier: 'week_2', threshold: 4 }),
          banRow({ id: 'ban-perm', tier: 'permanent', threshold: 6 }),
        ],
        noShows(6),
      ],
    });
    const res = await makeBanService(doubles).getMyBans('赵一');
    expect(res.activeBan?.id).toBe('ban-perm');
  });
});

describe('累计爽约进度（长期累计、不清零）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  it('累计 3 次 → 下一档为 4，还差 1 次', async () => {
    const doubles = makeDoubles({ selects: [[], noShows(3)] });
    const res = await makeBanService(doubles).getMyBans('赵一');

    expect(res.strikeCount).toBe(3);
    expect(res.nextThreshold).toBe(4);
    expect(res.remainingToNext).toBe(1);
  });

  it('已达最高档 → 无下一档', async () => {
    const doubles = makeDoubles({ selects: [[], noShows(7)] });
    const res = await makeBanService(doubles).getMyBans('赵一');
    expect(res.nextThreshold).toBeNull();
    expect(res.remainingToNext).toBeNull();
  });

  it('管理端列表带出触发场次与生效条数', async () => {
    const doubles = makeDoubles({
      selects: [
        [
          banRow(),
          banRow({
            id: 'ban-old',
            bannedAt: new Date('2026-08-01T10:00:00+08:00'),
          }),
        ],
      ],
    });
    const res = await makeBanService(doubles).listBans();

    expect(res.activeCount).toBe(1);
    expect(res.items[0].triggerBooking).toEqual({
      id: 'bk-1',
      bookingDate: '2026-09-15',
      slotIndex: 1,
      slotName: '第1档 15:00-16:00',
      streamerNickname: '小鱼',
    });
  });
});

describe('封禁申诉', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  it('运营可申诉本人生效中的封禁', async () => {
    const doubles = makeDoubles({ selects: [[banRow()]] });
    const res = await makeBanService(doubles).submitAppeal(
      'ban-1',
      appealDto(),
      OPERATOR,
    );

    expect(res).toMatchObject({ appealStatus: 'pending', status: 'active' });
    expect(doubles.updateSetSpy.mock.calls[0][0]).toMatchObject({
      appealStatus: 'pending',
      appealReason: '当天设备故障',
    });
  });

  it('非本人申诉他人封禁 → 403', async () => {
    const doubles = makeDoubles({ selects: [[banRow()]] });
    await expect(
      makeBanService(doubles).submitAppeal('ban-1', appealDto(), OTHER_OPERATOR),
    ).rejects.toThrow(ForbiddenException);
  });

  it('封禁已到期自动失效 → 无需申诉', async () => {
    const doubles = makeDoubles({
      selects: [[banRow({ bannedAt: new Date('2026-08-01T10:00:00+08:00') })]],
    });
    await expect(
      makeBanService(doubles).submitAppeal('ban-1', appealDto(), OPERATOR),
    ).rejects.toThrow('该封禁已解除或已到期，无需申诉');
  });

  it('已解除的封禁 → 无需申诉', async () => {
    const doubles = makeDoubles({ selects: [[banRow({ status: 'lifted' })]] });
    await expect(
      makeBanService(doubles).submitAppeal('ban-1', appealDto(), OPERATOR),
    ).rejects.toThrow(BadRequestException);
  });

  it('已有待处理申诉 → 不重复提交', async () => {
    const doubles = makeDoubles({
      selects: [[banRow({ appealStatus: 'pending' })]],
    });
    await expect(
      makeBanService(doubles).submitAppeal('ban-1', appealDto(), OPERATOR),
    ).rejects.toThrow('申诉已提交，请等待管理员处理');
  });

  it('申诉说明必填', async () => {
    const doubles = makeDoubles({ selects: [[banRow()]] });
    await expect(
      makeBanService(doubles).submitAppeal('ban-1', appealDto('   '), OPERATOR),
    ).rejects.toThrow('请填写申诉说明');
  });

  it('封禁记录不存在 → 404', async () => {
    const doubles = makeDoubles({ selects: [[]] });
    await expect(
      makeBanService(doubles).submitAppeal('ban-x', appealDto(), OPERATOR),
    ).rejects.toThrow(NotFoundException);
  });

  it('管理员裁定通过 → 解除该条封禁，且累计爽约次数不变', async () => {
    const doubles = makeDoubles({
      selects: [[banRow({ appealStatus: 'pending' })]],
    });
    const recordSpy = jest.spyOn(doubles.audit, 'record');
    const res = await makeBanService(doubles).resolveAppeal(
      'ban-1',
      resolveDto({ approved: true, reason: '确属设备故障' }),
      ADMIN,
    );

    expect(res).toMatchObject({ status: 'lifted', appealStatus: 'approved' });
    expect(doubles.updateSetSpy.mock.calls[0][0]).toMatchObject({
      status: 'lifted',
      appealStatus: 'approved',
      liftReason: '确属设备故障',
    });
    expect(recordSpy.mock.calls[0][0]).toMatchObject({ action: 'ban.revoke' });

    // 累计数由数据派生：解除封禁不触碰 debug_booking，因此爽约次数纹丝不动
    const after = makeDoubles({ selects: [[banRow({ status: 'lifted' })], noShows(2)] });
    expect((await makeBanService(after).getMyBans('赵一')).strikeCount).toBe(2);
  });

  it('解除后累计不变 → 再次命中新阈值仍会触发（不因申诉而清零）', async () => {
    // 4 次爽约、2 与 4 都已各自触发过 → 本次不新开
    const same = makeDoubles({ selects: [noShows(4), [{ id: 'ban-4' }]] });
    expect(await makeBanService(same).evaluateNoShowBan('赵一')).toBeNull();

    // 累计升到 6 → 仍会触发永久档
    const next = makeDoubles({ selects: [noShows(6), []] });
    expect(await makeBanService(next).evaluateNoShowBan('赵一')).toMatchObject({
      tier: 'permanent',
    });
  });

  it('管理员驳回 → 申诉置为已驳回，封禁维持', async () => {
    const doubles = makeDoubles({
      selects: [[banRow({ appealStatus: 'pending' })]],
    });
    const res = await makeBanService(doubles).resolveAppeal(
      'ban-1',
      resolveDto({ approved: false, reason: '证据不足' }),
      ADMIN,
    );

    expect(res).toMatchObject({ appealStatus: 'rejected', status: 'active' });
    expect(doubles.updateSetSpy.mock.calls[0][0]).toMatchObject({
      appealStatus: 'rejected',
    });
  });

  it('没有待处理申诉时裁定 → 拒绝', async () => {
    const doubles = makeDoubles({ selects: [[banRow({ appealStatus: 'none' })]] });
    await expect(
      makeBanService(doubles).resolveAppeal('ban-1', resolveDto(), ADMIN),
    ).rejects.toThrow('该封禁没有待处理的申诉');
  });
});

describe('管理员解除封禁', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  it('永久档可通过解除接口人工解除', async () => {
    const doubles = makeDoubles({
      selects: [[banRow({ tier: 'permanent', threshold: 6 })]],
    });
    const recordSpy = jest.spyOn(doubles.audit, 'record');
    const res = await makeBanService(doubles).liftBan('ban-1', liftDto(), ADMIN);

    expect(res).toMatchObject({ id: 'ban-1', status: 'lifted' });
    expect(recordSpy.mock.calls[0][0]).toMatchObject({ action: 'ban.revoke' });
  });

  it('重复解除 → 拒绝（不产生第二条解除记录）', async () => {
    const doubles = makeDoubles({ selects: [[banRow({ status: 'lifted' })]] });
    await expect(
      makeBanService(doubles).liftBan('ban-1', liftDto(), ADMIN),
    ).rejects.toThrow('该封禁已解除，无需重复操作');
  });

  it('解除原因必填', async () => {
    const doubles = makeDoubles({ selects: [[banRow()]] });
    await expect(
      makeBanService(doubles).liftBan('ban-1', liftDto('  '), ADMIN),
    ).rejects.toThrow('请填写解除原因');
  });
});

describe('封禁与反馈挂起是两套机制（文案必须区分）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  it('被封禁期间无法新建预约，且提示指向爽约封禁而非反馈挂起', async () => {
    const doubles = makeDoubles({
      selects: [[], [banRow()]],
    });
    // 读序：挂起检查 → 封禁检查
    const error = (await makeBookingService(doubles)
      .createBooking(
        fake({
          bookingDate: '2026-09-21',
          technicianId: 'debug_a',
          slotIndex: 1,
          streamerNickname: '小鱼',
          streamerSphId: 'SPH123',
          streamerCategory: 'dance',
          debugTypes: ['beauty'],
          beforeImage: 'https://cdn/before.jpg',
        }),
        OPERATOR,
      )
      .catch((e: Error) => e)) as Error;

    expect(error.message).toContain('爽约');
    expect(error.message).toContain('封禁');
    // 与反馈挂起的文案必须可区分，否则运营不知道该补传还是该申诉
    expect(error.message).not.toContain('反馈');
  });
});

describe('调试确认与封禁阶梯的接线', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  /** 已结束、尚未确认的档期（含运营名，供封禁触发用） */
  const pendingRow = () => ({
    bookingDate: '2026-09-18',
    slotIndex: 1,
    technicianId: 'debug_a',
    technicianName: '调试师A',
    streamerNickname: '小鱼',
    operatorName: '赵一',
    status: 'confirmed',
    verdict: null,
    attribution: null,
  });
  /** 名册里的 debug_a（调试师甲）；绑定走 userId，姓名只作展示 */
  const TECH_A = { userId: 'u-tech-a', userName: '调试师甲' };

  it('未调试且归属主播未到场，累计达到阈值 → 确认即触发封禁并回传', async () => {
    // 读序：目标预约 → 兜底资格重查（资格仍成立）→ 爽约计数 → 阈值是否已触发 → 写入
    const doubles = makeDoubles({
      selects: [
        [{ ...pendingRow(), linkedLiveBookingId: 'live-1' }],
        [{ id: 'live-1', bookingDate: '2026-09-18', startHour: 15, endHour: 16 }],
        noShows(2),
        [],
      ],
    });
    const res = await makeBookingService(doubles).confirmBooking(
      'bk-1',
      fake({
        verdict: 'undebugged',
        attribution: 'streamer_absent',
      }),
      TECH_A,
    );

    expect(res.banTriggered).toMatchObject({
      tier: 'week_1',
      threshold: 2,
      noShowCount: 2,
    });
    expect(doubles.insertValuesSpy).toHaveBeenCalledTimes(1);
  });

  it('归属为不可抗力 → 不计爽约，也不评估封禁', async () => {
    const doubles = makeDoubles({ selects: [[pendingRow()]] });
    const res = await makeBookingService(doubles).confirmBooking(
      'bk-1',
      fake({ verdict: 'undebugged', attribution: 'force_majeure' }),
      TECH_A,
    );

    expect(res.banTriggered).toBeNull();
    expect(doubles.insertValuesSpy).not.toHaveBeenCalled();
  });

  it('已调试（迟到）→ 不计爽约，也不评估封禁', async () => {
    const doubles = makeDoubles({ selects: [[pendingRow()]] });
    const res = await makeBookingService(doubles).confirmBooking(
      'bk-1',
      fake({ verdict: 'late', lateMinutes: 40 }),
      TECH_A,
    );

    expect(res.banTriggered).toBeNull();
    expect(doubles.insertValuesSpy).not.toHaveBeenCalled();
  });
});
