import {
  ACTIVE_DEBUG_BOOKING_STATUSES,
  isDebugActive,
} from '@shared/booking-status';
import {
  DEBUG_BAN_THRESHOLD_TIERS,
  DEBUG_FEEDBACK_WINDOW_MS,
  DEBUG_SLOTS,
  DEBUG_SLOT_MINUTES,
  DEBUG_SLOT_START_MINUTES,
  countDebugSlotsOfDay,
  countsAsNoShow,
  debugSlotOverlapsDaySegment,
  formatDebugSlotLabel,
  formatDebugSlotNumber,
  getDebugFeedbackDeadlineMs,
  getDebugSlotEndMs,
  getDebugSlotStartMs,
  getDebugSlotTimeRange,
  hasDebugFeedback,
  isDebugBanActive,
  isDebugBookingEnded,
  isDebugConfirmationOverdue,
  isDebugFeedbackOverdue,
  isDebugSlotStarted,
  isDebugServingDay,
  isDebugWorkingDay,
  isDebugged,
  isExcusedMiss,
  resolveDebugBanThreshold,
  resolveDebugBanTier,
  resolveDebugOnDuty,
  type DebugTechnician,
} from '@shared/debug-booking';

/**
 * 调试预约领域规则（共享层纯函数）。
 * 期望值是**决策本身**（见 docs/adr/0002-0005），
 * 不是实现对自身的重算。
 *
 * 在岗推导的入参是**名册**（来自数据库，见 `docs/adr/0010-people-and-resources-are-disabled-not-deleted.md`），
 * 因此这里的用例显式构造名册，而不是依赖某个代码常量。
 */

const at = (iso: string): number => new Date(iso).getTime();

/** 在编的两位调试师：都参与周六轮值，标识沿用历史值 */
const ROSTER: readonly DebugTechnician[] = [
  { id: 'debug_a', name: '调试师甲', weekendRotation: true },
  { id: 'debug_b', name: '调试师乙', weekendRotation: true },
];

describe('调试档期表', () => {
  it('恰好 9 档，且每档 60 分钟、从 15:00 连续排到 24:00', () => {
    expect(DEBUG_SLOTS.map((s) => s.index)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
    const ranges = DEBUG_SLOTS.map((s) => DEBUG_SLOT_MINUTES[s.index]);
    expect(ranges[0]).toEqual({ start: 15 * 60, end: 16 * 60 });
    expect(ranges[8]).toEqual({ start: 23 * 60, end: 24 * 60 });
    ranges.forEach((range) => expect(range.end - range.start).toBe(60));
    // 档位两两首尾相接（无空档、无重叠）
    for (let i = 1; i < ranges.length; i += 1) {
      expect(ranges[i].start).toBe(ranges[i - 1].end);
    }
  });

  it('档期开始/结束时刻按北京时间换算（第 1 档 15:00 开始）', () => {
    expect(getDebugSlotStartMs('2026-09-26', 1)).toBe(
      at('2026-09-26T15:00:00+08:00'),
    );
  });

  it('开始分钟表由档期区间表派生：9 档逐档一致', () => {
    for (let index = 1; index <= 9; index += 1) {
      expect(DEBUG_SLOT_START_MINUTES[index]).toBe(DEBUG_SLOT_MINUTES[index].start);
    }
    expect(DEBUG_SLOT_START_MINUTES[1]).toBe(15 * 60);
    expect(DEBUG_SLOT_START_MINUTES[9]).toBe(23 * 60);
  });

  it('第 9 档（23:00-24:00）的结束时刻落在次日 00:00', () => {
    expect(getDebugSlotEndMs('2026-09-26', 9)).toBe(
      at('2026-09-27T00:00:00+08:00'),
    );
  });

  it('创建侧守卫：now 恰好等于开始时刻即视为已开始', () => {
    const start = at('2026-09-26T15:00:00+08:00');
    expect(isDebugSlotStarted('2026-09-26', 1, start - 1)).toBe(false);
    expect(isDebugSlotStarted('2026-09-26', 1, start)).toBe(true);
    // 15:30 时：第 1 档已开始、第 2 档未开始
    expect(isDebugSlotStarted('2026-09-26', 1, at('2026-09-26T15:30:00+08:00'))).toBe(true);
    expect(isDebugSlotStarted('2026-09-26', 2, at('2026-09-26T15:30:00+08:00'))).toBe(false);
  });

  it('取消侧守卫：now 恰好等于结束时刻即视为已结束', () => {
    const end = at('2026-09-26T16:00:00+08:00');
    expect(isDebugBookingEnded('2026-09-26', 1, end - 1)).toBe(false);
    expect(isDebugBookingEnded('2026-09-26', 1, end)).toBe(true);
  });

  it('非法日期与非法档位 fail-open 返回 false（上游格式校验先行兜底）', () => {
    expect(isDebugSlotStarted('invalid', 1, Date.now())).toBe(false);
    expect(isDebugSlotStarted('2026-09-26', 0, Date.now())).toBe(false);
    expect(isDebugSlotStarted('2026-09-26', 10, Date.now())).toBe(false);
    expect(getDebugSlotStartMs('', 1)).toBeNull();
    expect(getDebugSlotEndMs('2026-09-26', 99)).toBeNull();
  });

  /**
   * 展示文案的单一来源。
   * 「与既有展示串逐档一致」那条是**防漂移的钉子**：分钟表与 `DEBUG_SLOTS[].name`
   * 任一单边改动都会让它变红——两处必须同时改。
   */
  it('档期展示文案 = 档号 + 时段，九档逐档写死', () => {
    // 写死而不用 `DEBUG_SLOTS[].name` 比对：下面那条一致性断言是「两侧是否漂移」，
    // 只有它时，分钟表与展示串**一起改错**不会红。本条钉的是「文案本身长什么样」。
    const expected = [
      '第1档 15:00-16:00',
      '第2档 16:00-17:00',
      '第3档 17:00-18:00',
      '第4档 18:00-19:00',
      '第5档 19:00-20:00',
      '第6档 20:00-21:00',
      '第7档 21:00-22:00',
      '第8档 22:00-23:00',
      '第9档 23:00-24:00',
    ];
    expected.forEach((label, index) => {
      expect(formatDebugSlotLabel(index + 1)).toBe(label);
    });
    // 时段单取（档期板表头窄列需要「档号 + 时段」分两行）
    expect(getDebugSlotTimeRange(5)).toBe('19:00-20:00');
  });

  it('派生文案与既有展示串逐档一致（单边改动即变红）', () => {
    for (const slot of DEBUG_SLOTS) {
      expect(formatDebugSlotLabel(slot.index)).toBe(slot.name);
    }
  });

  it('第 9 档结束写作 24:00，不是次日 00:00', () => {
    expect(formatDebugSlotLabel(9)).toBe('第9档 23:00-24:00');
    expect(getDebugSlotTimeRange(9)).toBe('23:00-24:00');
  });

  it('档号可单独取——窄列的「档号 / 时段」两行排布要用', () => {
    expect(formatDebugSlotNumber(3)).toBe('第3档');
    expect(formatDebugSlotLabel(3)).toBe(
      `${formatDebugSlotNumber(3)} ${getDebugSlotTimeRange(3)}`,
    );
  });

  it('未知档号返回空串——不把非法档号伪装成合法显示', () => {
    expect(formatDebugSlotLabel(0)).toBe('');
    expect(formatDebugSlotLabel(10)).toBe('');
    expect(getDebugSlotTimeRange(0)).toBe('');
    // 档号与完整文案对「合法档号」必须同口径
    expect(formatDebugSlotNumber(0)).toBe('');
    expect(formatDebugSlotNumber(10)).toBe('');
    // 接口缺字段时运行期可能拿到 undefined（类型层不可见）
    expect(formatDebugSlotLabel(undefined as unknown as number)).toBe('');
  });
});

describe('在岗规则（工作日全员、周末默认休息）', () => {
  it('周一至周五全部在职成员并列在岗（18 档）', () => {
    // 2026-09-14 周一 ~ 2026-09-18 周五
    for (const date of [
      '2026-09-14',
      '2026-09-15',
      '2026-09-16',
      '2026-09-17',
      '2026-09-18',
    ]) {
      expect(resolveDebugOnDuty(date, ROSTER)).toHaveLength(2);
      expect(countDebugSlotsOfDay(date, ROSTER)).toBe(18);
    }
  });

  it('周末标记不影响平日：不参与过轮值的人平日照样在岗', () => {
    const withTemporary: readonly DebugTechnician[] = [
      ...ROSTER,
      { id: 'debug_c', name: '临时增援', weekendRotation: false },
    ];
    expect(resolveDebugOnDuty('2026-09-16', withTemporary)).toHaveLength(3);
    expect(countDebugSlotsOfDay('2026-09-16', withTemporary)).toBe(27);
    expect(resolveDebugOnDuty('2026-09-26', withTemporary)).toEqual([]);
  });

  it('周日休息：既无在岗调试师也无档期', () => {
    expect(resolveDebugOnDuty('2026-09-20', ROSTER)).toEqual([]);
    expect(countDebugSlotsOfDay('2026-09-20', ROSTER)).toBe(0);
    expect(isDebugServingDay('2026-09-20')).toBe(false);
  });

  it('周六周日默认休息：无在岗调试师、无可用档位', () => {
    for (const date of ['2026-09-26', '2026-09-20']) {
      expect(resolveDebugOnDuty(date, ROSTER)).toEqual([]);
      expect(countDebugSlotsOfDay(date, ROSTER)).toBe(0);
      expect(isDebugServingDay(date)).toBe(false);
      expect(isDebugWorkingDay(date)).toBe(false);
    }
    expect(isDebugWorkingDay('2026-09-18')).toBe(true);
  });

  it('历史 weekendRotation 字段不再参与任何一天的在岗推导', () => {
    const noneRotating: readonly DebugTechnician[] = ROSTER.map((t) => ({
      ...t,
      weekendRotation: false,
    }));
    const allRotating: readonly DebugTechnician[] = ROSTER.map((t) => ({
      ...t,
      weekendRotation: true,
    }));
    expect(resolveDebugOnDuty('2026-09-16', noneRotating)).toHaveLength(2);
    expect(resolveDebugOnDuty('2026-09-26', allRotating)).toEqual([]);
  });

  it('空名册（未配置或全部停用）任何一天都无档期', () => {
    expect(resolveDebugOnDuty('2026-09-16', [])).toEqual([]);
    expect(countDebugSlotsOfDay('2026-09-16', [])).toBe(0);
  });
});

describe('履约判定与爽约认定', () => {
  it('只有「正常/迟到」才算已调试（才产生反馈义务）', () => {
    expect(isDebugged('normal')).toBe(true);
    expect(isDebugged('late')).toBe(true);
    expect(isDebugged('undebugged')).toBe(false);
    expect(isDebugged(null)).toBe(false);
  });

  it('迟到超过 15 分钟但完成了调试 → 不计爽约', () => {
    expect(countsAsNoShow('late', null)).toBe(false);
  });

  it('未调试且归属为主播未到场 → 计爽约', () => {
    expect(countsAsNoShow('undebugged', 'streamer_absent')).toBe(true);
  });

  it('未调试但归属为调试师未到场 / 不可抗力 → 不计爽约', () => {
    expect(countsAsNoShow('undebugged', 'technician_absent')).toBe(false);
    expect(countsAsNoShow('undebugged', 'force_majeure')).toBe(false);
  });

  it('“其他”归属默认不计爽约（待管理员裁定），且不算免责补约', () => {
    expect(countsAsNoShow('undebugged', 'other')).toBe(false);
    expect(isExcusedMiss('undebugged', 'other')).toBe(false);
  });

  it('调试师未到场 / 不可抗力 → 转待补约', () => {
    expect(isExcusedMiss('undebugged', 'technician_absent')).toBe(true);
    expect(isExcusedMiss('undebugged', 'force_majeure')).toBe(true);
  });

  it('待确认（verdict 为空）既不计爽约、也不产生反馈义务', () => {
    expect(countsAsNoShow(null, null)).toBe(false);
    expect(isDebugged(null)).toBe(false);
  });
});

describe('调试反馈与反馈挂起判定', () => {
  it('反馈需要「照片 + 评价」齐备，建议不影响', () => {
    expect(hasDebugFeedback({ feedbackImage: 'u1', feedbackGrade: 'good' })).toBe(true);
    expect(hasDebugFeedback({ feedbackImage: 'u1' })).toBe(false);
    expect(hasDebugFeedback({ feedbackGrade: 'good' })).toBe(false);
  });

  it('截止时刻 = 档期结束时刻 + 24 小时（基准是结束，不是确认）', () => {
    const end = at('2026-09-26T16:00:00+08:00');
    expect(getDebugFeedbackDeadlineMs('2026-09-26', 1)).toBe(
      end + DEBUG_FEEDBACK_WINDOW_MS,
    );
  });

  it('24 小时临界：恰好等于截止时刻不算超时，超过 1ms 才算', () => {
    const deadline = getDebugFeedbackDeadlineMs('2026-09-26', 1) as number;
    const base = {
      bookingDate: '2026-09-26',
      slotIndex: 1,
      verdict: 'normal' as const,
    };
    expect(isDebugFeedbackOverdue(base, deadline)).toBe(false);
    expect(isDebugFeedbackOverdue(base, deadline + 1)).toBe(true);
    expect(isDebugConfirmationOverdue({ bookingDate: '2026-09-26', slotIndex: 1, verdict: null }, deadline)).toBe(false);
    expect(isDebugConfirmationOverdue({ bookingDate: '2026-09-26', slotIndex: 1, verdict: null }, deadline + 1)).toBe(true);
  });

  it('未调试（含调试师未到场、不可抗力）不产生反馈义务，因此永不超时', () => {
    const late = getDebugFeedbackDeadlineMs('2026-09-26', 1) as number;
    const far = late + 30 * 24 * 3600000;
    expect(isDebugFeedbackOverdue({ bookingDate: '2026-09-26', slotIndex: 1, verdict: 'undebugged' }, far)).toBe(false);
    expect(isDebugFeedbackOverdue({ bookingDate: '2026-09-26', slotIndex: 1, verdict: null }, far)).toBe(false);
  });

  it('已调试且已上传反馈 → 不超时', () => {
    const far = (getDebugFeedbackDeadlineMs('2026-09-26', 1) as number) + 1000;
    expect(
      isDebugFeedbackOverdue(
        {
          bookingDate: '2026-09-26',
          slotIndex: 1,
          verdict: 'late',
          feedbackImage: 'u1',
          feedbackGrade: 'excellent',
        },
        far,
      ),
    ).toBe(false);
  });
});

describe('爽约封禁阶梯与生效判定', () => {
  it('阈值映射：2→1 周、4→2 周、6→永久', () => {
    expect(DEBUG_BAN_THRESHOLD_TIERS[2]).toBe('week_1');
    expect(DEBUG_BAN_THRESHOLD_TIERS[4]).toBe('week_2');
    expect(DEBUG_BAN_THRESHOLD_TIERS[6]).toBe('permanent');
  });

  it('累计数命中的是「最高已达标阈值」', () => {
    expect(resolveDebugBanThreshold(0)).toBeNull();
    expect(resolveDebugBanThreshold(1)).toBeNull();
    expect(resolveDebugBanThreshold(2)).toBe(2);
    expect(resolveDebugBanThreshold(3)).toBe(2);
    expect(resolveDebugBanThreshold(4)).toBe(4);
    expect(resolveDebugBanThreshold(5)).toBe(4);
    expect(resolveDebugBanThreshold(6)).toBe(6);
    expect(resolveDebugBanThreshold(9)).toBe(6);
  });

  it('累计 3 次 / 5 次不构成「新的阈值」（仍是旧档位，不应新建封禁）', () => {
    expect(resolveDebugBanTier(3)).toBe('week_1');
    expect(resolveDebugBanTier(5)).toBe('week_2');
  });

  it('定时封禁按「起始时间 + 期限」派生生效，到期自动失效（无需解封动作）', () => {
    const bannedAt = at('2026-09-26T10:00:00+08:00');
    const ban = { tier: 'week_1' as const, status: 'active' as const, bannedAt };
    expect(isDebugBanActive(ban, bannedAt)).toBe(true);
    expect(isDebugBanActive(ban, bannedAt + 7 * 86400000 - 1)).toBe(true);
    expect(isDebugBanActive(ban, bannedAt + 7 * 86400000)).toBe(false);
  });

  it('永久封禁在被人工解除前恒生效', () => {
    const bannedAt = at('2026-09-26T10:00:00+08:00');
    const far = bannedAt + 3650 * 86400000;
    expect(isDebugBanActive({ tier: 'permanent', status: 'active', bannedAt }, far)).toBe(true);
  });

  it('已人工解除的封禁不再生效（含永久档）', () => {
    const bannedAt = at('2026-09-26T10:00:00+08:00');
    expect(isDebugBanActive({ tier: 'week_2', status: 'lifted', bannedAt }, bannedAt)).toBe(false);
    expect(isDebugBanActive({ tier: 'permanent', status: 'lifted', bannedAt }, bannedAt)).toBe(false);
  });

  it('未知 tier 在 active 态下保守视为生效（不因 NaN 变成 fail-open）', () => {
    const bannedAt = at('2026-09-26T10:00:00+08:00');
    const far = bannedAt + 365 * 86400000;
    const unknownTier = 'legacy_tier' as unknown as 'week_1';
    expect(isDebugBanActive({ tier: unknownTier, status: 'active', bannedAt }, far)).toBe(true);
    expect(isDebugBanActive({ tier: unknownTier, status: 'lifted', bannedAt }, far)).toBe(false);
  });
});

describe('调试资格重叠判定（ADR-0005）', () => {
  it('同一自然日：时段相交即成立', () => {
    // 第 1 档 900-960 与 15:30-17:00（930-1020）相交
    expect(debugSlotOverlapsDaySegment(1, '2026-09-26', '2026-09-26', 930, 1020)).toBe(true);
  });

  it('端点相接不算重叠（左闭右开）', () => {
    // 第 1 档 900-960：直播 16:00-18:00 从 960 开始 → 不算重叠
    expect(debugSlotOverlapsDaySegment(1, '2026-09-26', '2026-09-26', 960, 1080)).toBe(false);
    // 直播 14:00-15:00 结束于 900 → 与第 1 档相接但不重叠
    expect(debugSlotOverlapsDaySegment(1, '2026-09-26', '2026-09-26', 840, 900)).toBe(false);
  });

  it('完整包含也成立（第 9 档被 22:00-24:00 覆盖）', () => {
    expect(debugSlotOverlapsDaySegment(9, '2026-09-26', '2026-09-26', 1320, 1440)).toBe(true);
  });

  it('不同自然日不成立（跨午夜由调用方拆段后逐日判定）', () => {
    expect(debugSlotOverlapsDaySegment(1, '2026-09-27', '2026-09-26', 900, 960)).toBe(false);
  });
});

describe('调试预约生命周期（占用 = 非终态）', () => {
  it('占用集合恰好是「已确认」', () => {
    expect([...ACTIVE_DEBUG_BOOKING_STATUSES]).toEqual(['confirmed']);
  });

  it('取消即终态、不再占用调试档期', () => {
    expect(isDebugActive('confirmed')).toBe(true);
    expect(isDebugActive('cancelled')).toBe(false);
  });
});
