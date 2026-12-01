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
import { seedDefaultStaffRoster } from './support/staff-roster';
import type {
  CreateDebugBookingDto,
  FeedbackDebugBookingDto,
} from '@server/dto/debug-booking.dto';

/**
 * 调试反馈与反馈挂起（工单 06）。
 *
 * 假时钟固定在 **2026-09-18（周五）17:00 北京时间**。
 * 挂起的判定基准是**档期结束时刻 + 24 小时**，所以 `2026-09-15` 第 1 档（结束于 09-15 16:00）
 * 在此时已远超期，而 `2026-09-18` 第 1 档（结束于 16:00）恰好刚过期——两者都属挂起区间。
 */

const NOW_ISO = '2026-09-18T17:00:00+08:00';
const ADMIN_USER_ID = resolveAdminUserIds()[0];
const ADMIN = { userId: ADMIN_USER_ID, userName: '管理员乙' };
const OPERATOR = { userId: 'u-operator', userName: '赵一' };
const OTHER_OPERATOR = { userId: 'u-other', userName: '李四' };

const feedbackDto = (
  overrides: Partial<FeedbackDebugBookingDto> = {},
): FeedbackDebugBookingDto =>
  ({
    feedbackImage: 'https://cdn/after.jpg',
    feedbackGrade: 'good',
    ...overrides,
  }) as FeedbackDebugBookingDto;

/** 一条「已调试」的预约（可上传反馈） */
function targetRow(overrides: Record<string, unknown> = {}) {
  return {
    bookingDate: '2026-09-18',
    slotIndex: 1,
    streamerNickname: '小鱼',
    streamerSphId: 'SPH123',
    bookedBy: 'u-operator',
    operatorName: '赵一',
    status: 'confirmed',
    verdict: 'normal',
    ...overrides,
  };
}

interface Doubles {
  db: PostgresJsDatabase;
  maintenance: RoomMaintenanceService;
  audit: AuditService;
  setSpy: jest.Mock;
  updateSpy: jest.Mock;
  selectSpy: jest.Mock;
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
      orderBy: passthrough,
      leftJoin: passthrough,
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
  const selectSpy = jest.fn(() => {
    const rows = input.selects?.[selectIndex] ?? [];
    selectIndex += 1;
    return node(rows);
  });

  const db = fake<PostgresJsDatabase>({
    select: selectSpy,
    update: updateSpy,
  });

  return {
    db,
    maintenance: fake<RoomMaintenanceService>({
      assertDebugSlotOpen: async () => undefined,
      listPausedDebugSlots: async () => [],
    }),
    audit: fake<AuditService>({ record: async () => ({}) }),
    setSpy,
    updateSpy,
    selectSpy,
  };
}

function makeService(doubles: Doubles): DebugBookingService {
  return new DebugBookingService(
    doubles.db,
    doubles.maintenance,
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

/** 一条尚未上传反馈的调试记录 */
const OVERDUE_ROW = {
  bookingDate: '2026-09-15',
  slotIndex: 1,
  status: 'confirmed',
  verdict: 'normal',
  feedbackImage: null,
  feedbackGrade: null,
};

describe('反馈挂起判定（运营维度、读取时派生）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterEach(() => jest.useRealTimers());

  it('名下存在未上传反馈的在册调试预约 → 挂起，并给出条数', async () => {
    const doubles = makeDoubles({ selects: [[OVERDUE_ROW, OVERDUE_ROW]] });
    const res = await makeService(doubles).getFeedbackHold('赵一');

    expect(res.held).toBe(true);
    expect(res.gapCount).toBe(2);
    expect(res.message).toContain('请先上传反馈后再预约下一条');
  });

  it('补传后判定自然为假 → 立即解除，无需任何解封动作', async () => {
    const doubles = makeDoubles({
      selects: [
        [{ ...OVERDUE_ROW, feedbackImage: 'u1', feedbackGrade: 'good' }],
      ],
    });
    const res = await makeService(doubles).getFeedbackHold('赵一');

    expect(res.held).toBe(false);
    expect(res.gapCount).toBe(0);
    expect(res.message).toContain('正常');
  });

  it('待确认（verdict 为 null）且未传反馈 → 同样触发挂起；未调试／已取消不触发挂起', async () => {
    const pendingVerdict = makeDoubles({
      selects: [[{ ...OVERDUE_ROW, bookingDate: '2026-09-20', verdict: null }]],
    });
    const pendingRes = await makeService(pendingVerdict).getFeedbackHold('赵一');
    expect(pendingRes.held).toBe(true);
    expect(pendingRes.gapCount).toBe(1);

    const exempt = makeDoubles({
      selects: [
        [
          { ...OVERDUE_ROW, verdict: 'undebugged' },
          { ...OVERDUE_ROW, status: 'cancelled', verdict: null },
        ],
      ],
    });
    const exemptRes = await makeService(exempt).getFeedbackHold('赵一');
    expect(exemptRes.held).toBe(false);
    expect(exemptRes.gapCount).toBe(0);
  });

  it('不论档期是否已结束或是否满 24 小时，只要未传反馈即阻塞下一条', async () => {
    // 09-18 第 1 档结束于 16:00，现在 09-18 17:00，未满 24 小时也立即阻塞
    const justEnded = makeDoubles({
      selects: [[{ ...OVERDUE_ROW, bookingDate: '2026-09-18', verdict: null }]],
    });
    expect((await makeService(justEnded).getFeedbackHold('赵一')).held).toBe(true);

    // 未来档期（09-25）未传反馈同样阻塞（一次仅允许一条待反馈调试预约）
    const future = makeDoubles({
      selects: [[{ ...OVERDUE_ROW, bookingDate: '2026-09-25', verdict: null }]],
    });
    expect((await makeService(future).getFeedbackHold('赵一')).held).toBe(true);
  });

  it('空运营名不做误判', async () => {
    const doubles = makeDoubles({ selects: [[]] });
    const res = await makeService(doubles).getFeedbackHold('   ');
    expect(res.held).toBe(false);
    // 短路返回：连查询都不发
    expect(doubles.selectSpy).not.toHaveBeenCalled();
  });

  it('挂起只拦新建：被拦下的创建路径不调用任何 update（不追溯取消已有预约）', async () => {
    const doubles = makeDoubles({ selects: [[OVERDUE_ROW]] });
    await expect(
      makeService(doubles).createBooking(
        {
          bookingDate: '2026-09-21',
          technicianId: 'debug_a',
          slotIndex: 1,
          streamerNickname: '小鱼',
          streamerSphId: 'SPH123',
          streamerCategory: 'dance',
          debugTypes: ['beauty'],
          beforeImage: 'https://cdn/before.jpg',
        } as CreateDebugBookingDto,
        OPERATOR,
      ),
    ).rejects.toThrow('请先上传反馈后再约下一条');

    expect(doubles.updateSpy).not.toHaveBeenCalled();
  });
});

describe('上传调试反馈', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterEach(() => jest.useRealTimers());

  it('成功上传：写入照片与评价，建议选填；补传后资格恢复', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()], []] });
    const res = await makeService(doubles).submitFeedback(
      'bk-1',
      feedbackDto({ feedbackComment: '灯光偏暗' }),
      OPERATOR,
    );

    expect(res).toMatchObject({ id: 'bk-1', stillHeld: false });
    expect(res.message).toContain('已恢复');
    expect(doubles.setSpy.mock.calls[0][0]).toMatchObject({
      feedbackImage: 'https://cdn/after.jpg',
      feedbackGrade: 'good',
      feedbackComment: '灯光偏暗',
    });
  });

  it('提交的字段恰好是挂起判定所依赖的两个字段 + 建议，因此补传必然解除', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()], []] });
    await makeService(doubles).submitFeedback('bk-1', feedbackDto(), OPERATOR);

    const payload = doubles.setSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toHaveProperty('feedbackImage');
    expect(payload).toHaveProperty('feedbackGrade');
    // 反馈上传只动反馈字段，不碰履约判定与状态
    expect(payload).not.toHaveProperty('verdict');
    expect(payload).not.toHaveProperty('status');
  });

  it('名下仍有别的缺口时，本次补传不解除挂起（挂起按运营整体判定、不叠加）', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow()], [OVERDUE_ROW]],
    });
    const res = await makeService(doubles).submitFeedback(
      'bk-1',
      feedbackDto(),
      OPERATOR,
    );

    expect(res.stillHeld).toBe(true);
    expect(res.message).toContain('全部补传后');
  });

  it('超 24 小时后仍可补传（补传即解除，不存在逾期不可补）', async () => {
    jest.setSystemTime(new Date('2026-10-20T12:00:00+08:00'));
    const doubles = makeDoubles({ selects: [[targetRow()], []] });
    const res = await makeService(doubles).submitFeedback(
      'bk-1',
      feedbackDto(),
      OPERATOR,
    );
    expect(res.stillHeld).toBe(false);
  });

  it('可重复提交：补传即修改，不限制修改次数', async () => {
    const doubles = makeDoubles({
      selects: [
        [targetRow({ feedbackAt: 'x' })],
        [],
      ],
    });
    const res = await makeService(doubles).submitFeedback(
      'bk-1',
      feedbackDto({ feedbackGrade: 'needs_improvement' }),
      OPERATOR,
    );
    expect(res.id).toBe('bk-1');
    expect(doubles.setSpy.mock.calls[0][0]).toMatchObject({
      feedbackGrade: 'needs_improvement',
    });
  });

  it('未调试的档期没有反馈义务 → 拒绝', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ verdict: 'undebugged' })], []],
    });
    await expect(
      makeService(doubles).submitFeedback('bk-1', feedbackDto(), OPERATOR),
    ).rejects.toThrow('该档期已确认未调试，无需上传反馈');
  });

  it('待确认（verdict 为空）的档期 → 允许运营直接上传反馈并解除挂起', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ verdict: null })], []],
    });
    const res = await makeService(doubles).submitFeedback('bk-1', feedbackDto(), OPERATOR);
    expect(res).toMatchObject({ id: 'bk-1', stillHeld: false });
  });

  it('已取消的档期 → 拒绝', async () => {
    const doubles = makeDoubles({
      selects: [[targetRow({ status: 'cancelled' })], []],
    });
    await expect(
      makeService(doubles).submitFeedback('bk-1', feedbackDto(), OPERATOR),
    ).rejects.toThrow('该档期已取消，无需上传反馈');
  });

  it('照片为空（或纯空白）→ 拒绝', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()], []] });
    await expect(
      makeService(doubles).submitFeedback(
        'bk-1',
        feedbackDto({ feedbackImage: '   ' }),
        OPERATOR,
      ),
    ).rejects.toThrow('请上传调试后照片');
  });

  it('非归属运营上传他人档期的反馈 → 403', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()], []] });
    await expect(
      makeService(doubles).submitFeedback(
        'bk-1',
        feedbackDto(),
        OTHER_OPERATOR,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('管理员可代传以解除挂起，审计理由与运营上传可区分', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()], []] });
    const recordSpy = jest.spyOn(doubles.audit, 'record');
    await makeService(doubles).submitFeedback('bk-1', feedbackDto(), ADMIN);

    expect(recordSpy.mock.calls[0][0]).toMatchObject({
      action: 'booking.update',
      reason: '管理员代传调试反馈',
    });
  });

  it('预约不存在 → 404', async () => {
    const doubles = makeDoubles({ selects: [[], []] });
    await expect(
      makeService(doubles).submitFeedback('bk-x', feedbackDto(), OPERATOR),
    ).rejects.toThrow(NotFoundException);
  });

  it('并发下状态已变化 → 409 而非 500', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()], []], updatedRows: [] });
    await expect(
      makeService(doubles).submitFeedback('bk-1', feedbackDto(), OPERATOR),
    ).rejects.toThrow(ConflictException);
  });

  it('建议留空时写入 null（选填不应产生空串脏数据）', async () => {
    const doubles = makeDoubles({ selects: [[targetRow()], []] });
    await makeService(doubles).submitFeedback(
      'bk-1',
      feedbackDto({ feedbackComment: '   ' }),
      OPERATOR,
    );
    expect(doubles.setSpy.mock.calls[0][0]).toMatchObject({
      feedbackComment: null,
    });
  });
});

/**
 * 反馈缺失清单（管理端）—— 此前**零覆盖**，这正是它能悄悄长出 30 天回看窗口的原因。
 *
 * ⚠️ 替身局限（必须知道，否则会误以为覆盖了窗口）：本文件的 `where: passthrough` **不执行过滤**，
 * 喂进去什么行就返回什么行。因此下面用例钉住的是**清单自身的映射与派生**（逾期才列、补传即消失、
 * operatorCount 去重），**不能**证明"清单没有时间窗口"——那一点由实现本身保证（`listFeedbackGaps`
 * 的 where 只有「非终态 + 已调试」两个条件，没有日期项），属"改坏即变红"无法自动化的部分，
 * 已在工单评论中明确记录，不在此处假称已覆盖。
 */
describe('反馈缺失清单（管理端视角）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(NOW_ISO));
  });
  afterEach(() => jest.useRealTimers());

  /** 一条 108 天前的旧缺口：远超任何短期回看窗口，用于表达"旧缺口也必须可见" */
  const OLD_GAP = {
    id: 'bk-old',
    bookingDate: '2026-06-01',
    slotIndex: 1,
    slotName: '第1档 15:00-16:00',
    streamerNickname: '小鱼',
    technicianName: '调试师A',
    operatorName: '赵一',
    verdict: 'normal',
    feedbackImage: null,
    feedbackGrade: null,
  };

  it('旧缺口照样列出，字段映射完整', async () => {
    const res = await makeService(
      makeDoubles({ selects: [[OLD_GAP]] }),
    ).listFeedbackGaps();

    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      bookingDate: '2026-06-01',
      streamerNickname: '小鱼',
      technicianName: '调试师A',
      operatorName: '赵一',
    });
    expect(res.operatorCount).toBe(1);
  });

  it('已补传的旧缺口不再列出（与挂起判定同时消失，两边口径一致）', async () => {
    const filled = { ...OLD_GAP, feedbackImage: 'u1', feedbackGrade: 'good' };
    const res = await makeService(
      makeDoubles({ selects: [[filled]] }),
    ).listFeedbackGaps();

    expect(res.items).toHaveLength(0);
    expect(res.operatorCount).toBe(0);
  });

  it('operatorCount 按运营去重（用于回答"他为什么约不了"时看受影响面）', async () => {
    const res = await makeService(
      makeDoubles({ selects: [[OLD_GAP, { ...OLD_GAP, id: 'bk-2', slotIndex: 2 }]] }),
    ).listFeedbackGaps();

    expect(res.items).toHaveLength(2);
    expect(res.operatorCount).toBe(1);
  });
});
