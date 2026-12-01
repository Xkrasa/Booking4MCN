import {
  DEBUG_PRIORITY_WINDOW_MINUTES,
  debugSlotDistanceMinutes,
  resolveDebugOfflineEvidence,
  resolveDebugSlotPriority,
  type DebugOfflineEvidence,
  type DebugSlotPriorityDecision,
} from '@shared/debug-booking';

/**
 * 调试档期的「线下凭证」与撞档裁决（线下凭证 ADR-0024 / 裁决表 ADR-0022 决策 3）。
 *
 * 这组用例故意只测**外部可见的判定结果**：裁决表五格、同距、阈值边界、距离几何。
 * 距离几何用真实形状（跨午夜拆段、落在时段内）驱动，不去断言内部实现怎么算。
 */

function evidence(offline: boolean, distanceMinutes: number | null): DebugOfflineEvidence {
  return { offline, distanceMinutes };
}

describe('resolveDebugSlotPriority —— 撞档裁决表（ADR-0022 决策 3）', () => {
  const cases: Array<{
    name: string;
    incoming: DebugOfflineEvidence;
    occupant: DebugOfflineEvidence | null;
    expected: DebugSlotPriorityDecision;
  }> = [
    {
      name: '档位空闲 → 直接占住',
      incoming: evidence(false, null),
      occupant: null,
      expected: 'take',
    },
    {
      name: '新线下 vs 占用非线下 → 挤占',
      incoming: evidence(true, 30),
      occupant: evidence(false, null),
      expected: 'bump',
    },
    {
      name: '新非线下 vs 占用线下 → 拒绝（线下优先）',
      incoming: evidence(false, null),
      occupant: evidence(true, 30),
      expected: 'reject_offline_priority',
    },
    {
      name: '双线下、新方更近 → 挤占',
      incoming: evidence(true, 15),
      occupant: evidence(true, 60),
      expected: 'bump',
    },
    {
      name: '双线下、占用方更近 → 拒绝（否则先来者被无故踢走）',
      incoming: evidence(true, 60),
      occupant: evidence(true, 15),
      expected: 'reject_closer_offline',
    },
    {
      name: '双线下、同距 → 拒绝（同距按先到先得）',
      incoming: evidence(true, 30),
      occupant: evidence(true, 30),
      expected: 'reject_closer_offline',
    },
    {
      name: '双非线下 → 拒绝（先到先得）',
      incoming: evidence(false, 200),
      occupant: evidence(false, null),
      expected: 'reject_occupied',
    },
    {
      name: '新方距离为 0（档位落在直播时段内）也算线下',
      incoming: evidence(true, 0),
      occupant: evidence(false, null),
      expected: 'bump',
    },
  ];

  it.each(cases)('$name', ({ incoming, occupant, expected }) => {
    expect(resolveDebugSlotPriority({ incoming, occupant })).toBe(expected);
  });
});

describe('resolveDebugOfflineEvidence —— 系统内邻近直播单条件（ADR-0024）', () => {
  it('距离在阈值内 → 线下', () => {
    expect(
      resolveDebugOfflineEvidence({ distanceMinutes: 0 }).offline,
    ).toBe(true);
  });

  it('阈值边界 120 分钟含等值，121 分钟即不算', () => {
    const atLimit = resolveDebugOfflineEvidence({
      distanceMinutes: DEBUG_PRIORITY_WINDOW_MINUTES,
    });
    const beyond = resolveDebugOfflineEvidence({
      distanceMinutes: DEBUG_PRIORITY_WINDOW_MINUTES + 1,
    });
    expect(atLimit.offline).toBe(true);
    expect(beyond.offline).toBe(false);
  });

  it('超阈值但当日确有直播 → 不算线下，distanceMinutes 如实保留（供预览展示与比距离）', () => {
    const result = resolveDebugOfflineEvidence({
      distanceMinutes: DEBUG_PRIORITY_WINDOW_MINUTES + 30,
    });
    expect(result.offline).toBe(false);
    expect(result.distanceMinutes).toBe(DEBUG_PRIORITY_WINDOW_MINUTES + 30);
  });

  it('无在册直播（距离 null）→ 不算线下，且 distanceMinutes 如实保留 null', () => {
    const result = resolveDebugOfflineEvidence({
      distanceMinutes: null,
    });
    expect(result.offline).toBe(false);
    expect(result.distanceMinutes).toBeNull();
  });
});

describe('debugSlotDistanceMinutes —— 档位与直播时段的间隔', () => {
  it('无在册直播 → null（空集不是「就在现场」）', () => {
    expect(
      debugSlotDistanceMinutes({
        slotIndex: 3, // 17:00-18:00
        slotDate: '2026-11-10',
        liveBookings: [],
      }),
    ).toBeNull();
  });

  it('档位落在直播时段内 → 0', () => {
    expect(
      debugSlotDistanceMinutes({
        slotIndex: 3, // 17:00-18:00
        slotDate: '2026-11-10',
        liveBookings: [
          { bookingDate: '2026-11-10', startHour: 16, endHour: 20 },
        ],
      }),
    ).toBe(0);
  });

  it('直播收播后 120 分钟（阈值边界）→ 120', () => {
    expect(
      debugSlotDistanceMinutes({
        slotIndex: 3, // 17:00-18:00
        slotDate: '2026-11-10',
        liveBookings: [
          { bookingDate: '2026-11-10', startHour: 14, endHour: 15 },
        ],
      }),
    ).toBe(120);
  });

  it('多场直播取最小距离（远的场次不拉长距离）', () => {
    expect(
      debugSlotDistanceMinutes({
        slotIndex: 4, // 18:00-19:00
        slotDate: '2026-11-10',
        liveBookings: [
          { bookingDate: '2026-11-10', startHour: 10, endHour: 12 },
          { bookingDate: '2026-11-10', startHour: 19, endHour: 23 },
        ],
      }),
    ).toBe(0);
  });

  it('前一日 22:00 起的跨午夜场次：跨入当日 02:00 收播，距 15:00 档位 780 分钟', () => {
    expect(
      debugSlotDistanceMinutes({
        slotIndex: 1, // 15:00-16:00
        slotDate: '2026-11-10',
        liveBookings: [
          { bookingDate: '2026-11-09', startHour: 22, endHour: 2 },
        ],
      }),
    ).toBe(13 * 60);
  });

  it('当日 22:00 起、次日收播的场次不会命中次日更早的档位', () => {
    // 次日 15:00 档位与「前一日 22:00-02:00」隔 13 小时；这里以次日为档期日验证
    expect(
      debugSlotDistanceMinutes({
        slotIndex: 1, // 15:00-16:00
        slotDate: '2026-11-11',
        liveBookings: [
          { bookingDate: '2026-11-10', startHour: 22, endHour: 2 },
        ],
      }),
    ).toBe(13 * 60);
  });

  it('无效档期号 → null（不抛错，调用方按无凭证处理）', () => {
    expect(
      debugSlotDistanceMinutes({
        slotIndex: 0,
        slotDate: '2026-11-10',
        liveBookings: [
          { bookingDate: '2026-11-10', startHour: 15, endHour: 16 },
        ],
      }),
    ).toBeNull();
  });
});
