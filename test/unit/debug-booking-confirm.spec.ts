import type { PostgresJsDatabase } from '@server/platform';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { fake } from '../helpers/test-doubles';
import { DebugBookingService } from '@server/modules/debug-booking/debug-booking.service';
import { DebugBanService } from '@server/modules/debug-booking/debug-ban.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import { resolveAdminUserIds } from '@server/common/admin-ids';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedDefaultStaffRoster, seedStaffRoster } from './support/staff-roster';
import type { ConfirmDebugBookingDto } from '@server/dto/debug-booking.dto';

/**
 * 调试确认与责任归属（ADR-0003 / ADR-0004）。
 *
 * 假时钟固定在 **2026-09-18（周五）17:00 北京时间**：
 * - `2026-09-18` 第 1 档（15:00-16:00）→ 已结束，可确认；
 * - `2026-09-18` 第 2 档（16:00-17:00）→ 刚开始，也可确认（确认时机已提前到开始）；
 * - `2026-09-26` 第 1 档 → 尚未开始，不可确认。
 *
 * 「谁是这个档期的调试师」由**名册**决定（`staff_role.domain_code` 对 `debug_booking.technician_id`），
 * 绑定键是不可变的 `userId`；姓名只作展示。因此用例装配名册，不再改环境变量名单。
 */

const NOW_ISO = '2026-09-18T17:00:00+08:00';
const ADMIN_USER_ID = resolveAdminUserIds()[0];
const ADMIN = { userId: ADMIN_USER_ID, userName: '管理员乙' };
const OPERATOR = { userId: 'u-operator', userName: '赵一' };
/** 名册里的 `debug_a`（调试师甲） */
const TECH_A = { userId: 'u-tech-a', userName: '调试师甲' };

const ENDED_DATE = '2026-09-18';
const FUTURE_DATE = '2026-09-26';

/** 一条与第 1 档（15:00-16:00）重叠的在册直播预约（兜底判定要用时段字段） */
const ELIGIBLE_LIVE = {
  id: 'live-1',
  bookingDate: ENDED_DATE,
  startHour: 15,
  endHour: 16,
};

const confirmDto = (
  overrides: Partial<ConfirmDebugBookingDto> = {},
): ConfirmDebugBookingDto =>
  ({ verdict: 'normal', onsiteImage: 'https://cdn/x.jpg', ...overrides }) as ConfirmDebugBookingDto;

function targetRow(overrides: Record<string, unknown> = {}) {
  return {
    bookingDate: ENDED_DATE,
    slotIndex: 1,
    technicianId: 'debug_a',
    technicianName: '调试师A',
    streamerNickname: '小鱼',
    status: 'confirmed',
    verdict: null,
    attribution: null,
    ...overrides,
  };
}

interface Doubles {
  db: PostgresJsDatabase;
  audit: AuditService;
  setSpy: jest.Mock;
  updateSpy: jest.Mock;
}

function makeDoubles(input: {
  selects?: unknown[][];
  updatedRows?: unknown[];
}): Doubles {
  let selectIndex = 0;
  const node = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {};
    const passthrough = () => chain;
    Object.assign(chain, {
      from: passthrough,
      where: passthrough,
      leftJoin: passthrough,
      orderBy: passthrough,
      limit: passthrough,
      then: (resolve: (value: unknown[]) => unknown) =>
        Promise.resolve(rows).then(resolve),
    });
    return chain;
  };

  const setSpy = jest.fn();
  const updatedRows = input.updatedRows ?? [{ id: 'bk-1' }];
  const updateSpy = jest.fn(() => ({
    set: (values: unknown) => {
      setSpy(values);
      return { where: () => ({ returning: async () => updatedRows }) };
    },
  }));

  const db = fake<PostgresJsDatabase>({
    select: () => {
      const rows = input.selects?.[selectIndex] ?? [];
      selectIndex += 1;
      return node(rows);
    },
    update: updateSpy,
  });

  return {
    db,
    audit: fake<AuditService>({ record: async () => ({}) }),
    setSpy,
    updateSpy,
  };
}

function makeService(doubles: Doubles): DebugBookingService {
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
    new DebugBanService(doubles.db, doubles.audit),
  );
}

function payloadOf(doubles: Doubles): Record<string, unknown> {
  return doubles.setSpy.mock.calls[0][0] as Record<string, unknown>;
}

// 每个用例前装配同一份默认名册：确认路径的「谁是本人」与「是不是调试师」都读它
beforeEach(() => {
  resetStaffSnapshotForTests();
  seedDefaultStaffRoster();
});

afterAll(() => {
  resetStaffSnapshotForTests();
});

describe('调试确认 - 归属三分支', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('已调试：写入 verdict=normal，产生反馈义务，不计爽约', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto(),
      TECH_A,
    );

    expect(res).toMatchObject({
      id: 'bk-1',
      verdict: 'normal',
      attribution: null,
      feedbackRequired: true,
      message: '调试确认完成：已调试',
    });
    const payload = payloadOf(doubles);
    expect(payload.verdict).toBe('normal');
    // 与 status 正交：确认不碰 status
    expect(payload).not.toHaveProperty('status');
    expect(payload.attribution).toBeNull();
  });

  it('迟到 8 分钟：留痕于宽限区间，不计爽约', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'late', onsiteImage: undefined, lateMinutes: 8 }),
      TECH_A,
    );

    expect(res.verdict).toBe('late');
    expect(res.feedbackRequired).toBe(true);
    expect(res.message).toContain('迟到 8 分钟');
    expect(res.message).toContain('宽限区间');
    expect(res.message).toContain('不计爽约');
  });

  it('迟到 25 分钟但最终完成调试：仅留痕，不计爽约（ADR-0003）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'late', onsiteImage: undefined, lateMinutes: 25 }),
      TECH_A,
    );

    expect(res.verdict).toBe('late');
    expect(res.message).toContain('迟到 25 分钟');
    expect(res.message).toContain('已完成调试');
    expect(res.message).toContain('不计爽约');
    expect(payloadOf(doubles).lateMinutes).toBe(25);
  });

  it('未调试 + 主播未到场 → 计 1 次爽约', async () => {
    // 第 2 次读：兜底判定（ADR-0005）重查资格，资格仍成立才是"主播真的没来"
    const doubles = makeDoubles({ selects: [[targetRow()], [ELIGIBLE_LIVE]] });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'undebugged', attribution: 'streamer_absent', onsiteImage: undefined }),
      TECH_A,
    );

    expect(res).toMatchObject({
      verdict: 'undebugged',
      attribution: 'streamer_absent',
      feedbackRequired: false,
    });
    expect(res.message).toContain('主播未到场');
    expect(res.message).toContain('计 1 次爽约');
  });

  it('未调试 + 主播未到场，关联的直播预约已失效 → 归入不可抗力（ADR-0022 决策 6）', async () => {
    // 第 2 次读：兜底判定重查资格，已无在册直播预约
    const doubles = makeDoubles({
      selects: [[targetRow({ linkedLiveBookingId: 'live-1' })], []],
    });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'undebugged', attribution: 'streamer_absent', onsiteImage: undefined }),
      TECH_A,
    );

    // 主动层会漏网（档期已开始后才失效、历史数据、竞态），此时不该由运营承担
    expect(res).toMatchObject({
      verdict: 'undebugged',
      attribution: 'force_majeure',
      feedbackRequired: false,
    });
    expect(res.message).toContain('不计爽约');
    const payload = payloadOf(doubles);
    expect(payload.attribution).toBe('force_majeure');
    expect(String(payload.attributionNote)).toContain('系统判定');
  });

  it('未调试 + 主播未到场，但这条预约从未关联直播 → 不豁免，照记爽约', async () => {
    // ADR-0022 决策 6：无关联的单（线上主播、或没关联直播的线下主播）不享受豁免，
    // 否则「不关联直播」就是把爽约洗成不可抗力的通用后门。
    const doubles = makeDoubles({ selects: [[targetRow({ linkedLiveBookingId: null })], []] });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'undebugged', attribution: 'streamer_absent', onsiteImage: undefined }),
      TECH_A,
    );

    expect(res.attribution).toBe('streamer_absent');
    expect(res.message).toContain('爽约');
  });

  it('未调试 + 调试师未到场 → 不计爽约，转待补约', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'undebugged', attribution: 'technician_absent', onsiteImage: undefined }),
      TECH_A,
    );

    expect(res.message).toContain('不计爽约，转待补约');
    expect(res.feedbackRequired).toBe(false);
  });

  it('未调试 + 不可抗力 → 不计爽约，转待补约', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'undebugged', attribution: 'force_majeure', onsiteImage: undefined }),
      TECH_A,
    );

    expect(res.message).toContain('不可抗力');
    expect(res.message).toContain('不计爽约，转待补约');
  });

  it('未调试 + 其他（带说明）→ 默认不计爽约，待管理员裁定', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({
        verdict: 'undebugged',
        attribution: 'other',
        attributionNote: '直播间临时限流',
        onsiteImage: undefined,
      }),
      TECH_A,
    );

    expect(res.message).toContain('待管理员裁定');
    expect(payloadOf(doubles).attributionNote).toBe('直播间临时限流');
  });
});

describe('调试确认 - 载荷校验', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  it('已调试缺现场图片 → 拒绝', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await expect(
      makeService(doubles).confirmBooking(
        'bk-1',
        confirmDto({ onsiteImage: '   ' }),
        TECH_A,
      ),
    ).rejects.toThrow('已调试必须上传现场图片');
  });

  it('未调试缺责任归属 → 拒绝（ADR-0004）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await expect(
      makeService(doubles).confirmBooking(
        'bk-1',
        confirmDto({ verdict: 'undebugged', onsiteImage: undefined }),
        TECH_A,
      ),
    ).rejects.toThrow('未调试必须选择责任归属');
  });

  it('归属「其他」缺文字说明 → 拒绝', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await expect(
      makeService(doubles).confirmBooking(
        'bk-1',
        confirmDto({
          verdict: 'undebugged',
          attribution: 'other',
          onsiteImage: undefined,
        }),
        TECH_A,
      ),
    ).rejects.toThrow('责任归属选择「其他」时必须填写说明');
  });

  it('与结果无关的字段被清空，不在「已调试」行上残留责任归属', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'late', lateMinutes: 3, attribution: 'other' }),
      TECH_A,
    );
    const payload = payloadOf(doubles);
    expect(payload.attribution).toBeNull();
    expect(payload.attributionNote).toBeNull();
  });
});

describe('调试确认 - 权限与时机', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('非调试师角色（运营）调用 → 403', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await expect(
      makeService(doubles).confirmBooking('bk-1', confirmDto(), OPERATOR),
    ).rejects.toThrow(ForbiddenException);
  });

  it('调试师B 确认调试师A 的档期 → 403（本人校验按域内标识比对）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await expect(
      makeService(doubles).confirmBooking(
        'bk-1',
        confirmDto(),
        { userId: 'u-tech-b', userName: '调试师乙' },
      ),
    ).rejects.toThrow('仅该档期的调试师本人可确认');
  });

  it('调试师A 确认本人档期 → 放行（绑定走 userId，改名不影响）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const res = await makeService(doubles).confirmBooking('bk-1', confirmDto(), {
      userId: 'u-tech-a',
      userName: '改名后也不影响判定',
    });
    expect(res.verdict).toBe('normal');
  });

  it('**同名但不是同一个人** → 403（姓名不参与判定）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await expect(
      makeService(doubles).confirmBooking('bk-1', confirmDto(), {
        userId: 'u-impostor',
        userName: '调试师甲',
      }),
    ).rejects.toThrow('仅调试师可进行调试确认');
  });

  it('名册里没有的域内标识（旧常量遗留）不再被当作调试师', async () => {
    // 换一份名册：新成员的标识是 uuid，旧的 debug_a / debug_b 已不在册
    resetStaffSnapshotForTests();
    seedStaffRoster([
      {
        userId: 'u-tech-new',
        name: '新来的调试师',
        roles: [
          {
            role: 'debug_technician',
            domainCode: '9f1c0e2a-0000-4000-8000-000000000001',
            weekendRotation: false,
          },
        ],
      },
    ]);

    const doubles = makeDoubles({ selects: [[targetRow()]] });
    await expect(
      makeService(doubles).confirmBooking('bk-1', confirmDto(), TECH_A),
    ).rejects.toThrow('仅调试师可进行调试确认');
  });

  it('档期尚未开始 → 拒绝（确认以"档期开始"为前提）', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ bookingDate: FUTURE_DATE })]],
    });
    await expect(
      makeService(doubles).confirmBooking('bk-1', confirmDto(), TECH_A),
    ).rejects.toThrow('档期尚未开始，暂不能确认');
  });

  it('档期刚开始、尚未结束 → 可以确认', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ bookingDate: ENDED_DATE, slotIndex: 2 })]],
    });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto(),
      TECH_A,
    );
    expect(res.verdict).toBe('normal');
    expect(res.feedbackRequired).toBe(true);
  });

  it('已取消的档期 → 拒绝', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ status: 'cancelled' })]],
    });
    await expect(
      makeService(doubles).confirmBooking('bk-1', confirmDto(), TECH_A),
    ).rejects.toThrow('该档期已取消，无法确认');
  });

  it('调试师重复确认 → 拒绝（阻断事后改口洗掉爽约）', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ verdict: 'undebugged', attribution: 'streamer_absent' })]],
    });
    await expect(
      makeService(doubles).confirmBooking('bk-1', confirmDto(), TECH_A),
    ).rejects.toThrow('该档期已完成调试确认，如需更正请联系管理员');
  });

  it('管理员可补录／更正：覆盖已确认的档期', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ verdict: 'undebugged', attribution: 'streamer_absent' })]],
    });
    const res = await makeService(doubles).confirmBooking(
      'bk-1',
      confirmDto({ verdict: 'undebugged', attribution: 'force_majeure', onsiteImage: undefined }),
      ADMIN,
    );
    expect(res.attribution).toBe('force_majeure');
  });

  it('管理员补录同样要求档期已开始', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ bookingDate: FUTURE_DATE })]],
    });
    await expect(
      makeService(doubles).confirmBooking('bk-1', confirmDto(), ADMIN),
    ).rejects.toThrow('档期尚未开始，暂不能确认');
  });

  it('预约不存在 → 404', async () => {
    const doubles = makeDoubles({ selects: [[]] });
    await expect(
      makeService(doubles).confirmBooking('bk-x', confirmDto(), TECH_A),
    ).rejects.toThrow(NotFoundException);
  });

  it('并发下已被抢先确认 → 409 而非 500', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]], updatedRows: [] });
    await expect(
      makeService(doubles).confirmBooking('bk-1', confirmDto(), TECH_A),
    ).rejects.toThrow(ConflictException);
  });

  it('确认成功后写审计（booking.update，含前后履约状态）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const recordSpy = jest.spyOn(doubles.audit, 'record');
    await makeService(doubles).confirmBooking('bk-1', confirmDto(), TECH_A);

    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(recordSpy.mock.calls[0][0]).toMatchObject({
      bookingId: 'bk-1',
      action: 'booking.update',
      reason: '调试师调试确认',
      afterState: { verdict: 'normal' },
    });
  });

  it('管理员补录的审计理由与调试师确认可区分', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()]] });
    const recordSpy = jest.spyOn(doubles.audit, 'record');
    await makeService(doubles).confirmBooking('bk-1', confirmDto(), ADMIN);
    expect(recordSpy.mock.calls[0][0]).toMatchObject({
      reason: '管理员补录调试确认',
    });
  });
});

describe('待确认列表（管理端）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  it('只列已结束且未确认的档期；结束超 24 小时的标记 overdue', async () => {
    const doubles = makeDoubles({
      selects: [
        [
          {
            id: 'bk-overdue',
            bookingDate: '2026-09-16',
            technicianId: 'debug_a',
            technicianName: '调试师A',
            slotIndex: 1,
            slotName: '第1档 15:00-16:00',
            streamerNickname: '小鱼',
            operatorName: '赵一',
          },
          {
            id: 'bk-recent',
            bookingDate: ENDED_DATE,
            technicianId: 'debug_a',
            technicianName: '调试师A',
            slotIndex: 1,
            slotName: '第1档 15:00-16:00',
            streamerNickname: '小美',
            operatorName: '赵一',
          },
          {
            id: 'bk-future',
            bookingDate: FUTURE_DATE,
            technicianId: 'debug_a',
            technicianName: '调试师A',
            slotIndex: 1,
            slotName: '第1档 15:00-16:00',
            streamerNickname: '小壮',
            operatorName: '赵一',
          },
        ],
      ],
    });

    const res = await makeService(doubles).listAwaitingConfirmation();

    // 未结束的档期只是"还没到确认时点"，不算遗漏
    expect(res.items.map((item) => item.id)).toEqual(['bk-overdue', 'bk-recent']);
    expect(res.items[0].overdue).toBe(true);
    expect(res.items[1].overdue).toBe(false);
    expect(res.overdueCount).toBe(1);
  });

  it('列表是只读的：不写任何判罚，也不触碰 status', async () => {
    const doubles = makeDoubles({ selects: [[{ id: 'bk-1', bookingDate: '2026-09-16', technicianId: 'debug_a', technicianName: '调试师A', slotIndex: 1, slotName: '第1档 15:00-16:00', streamerNickname: '小鱼', operatorName: '赵一' }]] });
    await makeService(doubles).listAwaitingConfirmation();
    expect(doubles.updateSpy).not.toHaveBeenCalled();
    expect(doubles.setSpy).not.toHaveBeenCalled();
  });
});
