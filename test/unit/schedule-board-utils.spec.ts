import type { ScheduleCell } from '@shared/admin-schedule';
import type { MaintenanceBlock } from '@shared/room-maintenance';
import {
  SCHEDULE_WEEKDAYS,
  buildDayBoardSummary,
  describeBookingTimeRange,
  describeMaintenanceBlock,
  describeMakeupAssociatedLabel,
  describeStreamerAttendance,
  extractPositiveMetrics,
  formatCleanOperatorGroup,
  formatScheduleHour,
} from '@shared/schedule-board';

const HOUR_LABELS = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`);

function makeCell(overrides: Partial<ScheduleCell>): ScheduleCell {
  return {
    roomId: 'room-1',
    bookingId: null,
    streamerNickname: null,
    operatorName: null,
    compositeScore: null,
    monthlyRevenue: null,
    status: null,
    ...overrides,
  };
}

function makeMaintenance(overrides: Partial<MaintenanceBlock> = {}): MaintenanceBlock {
  return {
    id: 'mnt-1',
    roomId: 'room-1',
    roomType: 'live',
    roomName: '1号直播间',
    startMinute: 10 * 60,
    endMinute: 12 * 60,
    maintenanceType: 'repair',
    reason: '灯光检修',
    ...overrides,
  };
}

describe('buildDayBoardSummary', () => {
  it('merges contiguous bookings, maintenance, closed hours and inserts daytime idle gaps', () => {
    const cellsByHour: Record<number, ScheduleCell> = {};
    for (let h = 14; h < 20; h++) {
      cellsByHour[h] = makeCell({
        bookingId: 'b-long',
        streamerNickname: '苏晚晴',
        startHour: 14,
        endHour: 20,
        status: 'confirmed',
      });
    }
    cellsByHour[22] = makeCell({ closed: true });
    cellsByHour[23] = makeCell({ closed: true });

    const mnt = makeMaintenance();
    const summary = buildDayBoardSummary({
      timeSlotLabels: HOUR_LABELS,
      type: 'streamer',
      getCellAtSlot: (label) => cellsByHour[Number(label.slice(0, 2))],
      getMaintenanceAtSlot: (slotIdx) => (slotIdx >= 10 && slotIdx < 12 ? mnt : undefined),
    });

    expect(summary.bookingCount).toBe(1);
    expect(summary.totalHours).toBe(6);
    expect(summary.items.map((item) => item.kind)).toEqual([
      'idle',
      'maintenance',
      'idle',
      'booking',
      'idle',
      'closed',
    ]);
    expect(summary.items[0]).toMatchObject({ kind: 'idle', startHour: 9, endHour: 10, hours: 1 });
    expect(summary.items[1]).toMatchObject({ kind: 'maintenance', startSlotIdx: 10, endSlotIdx: 12, span: 2 });
    expect(summary.items[2]).toMatchObject({ kind: 'idle', startHour: 12, endHour: 14, hours: 2 });
    expect(summary.items[3]).toMatchObject({ kind: 'booking', startSlotIdx: 14, endSlotIdx: 20, span: 6 });
    expect(summary.items[4]).toMatchObject({ kind: 'idle', startHour: 20, endHour: 22, hours: 2 });
    expect(summary.items[5]).toMatchObject({ kind: 'closed', startSlotIdx: 22, endSlotIdx: 24, span: 2 });
  });

  it('returns empty items on completely free day without rendering empty placeholders', () => {
    const summary = buildDayBoardSummary({
      timeSlotLabels: HOUR_LABELS,
      type: 'streamer',
      getCellAtSlot: () => undefined,
      getMaintenanceAtSlot: () => undefined,
    });

    expect(summary).toEqual({ items: [], bookingCount: 0, totalHours: 0 });
  });

  it('starts idle calculation before 09:00 when an overnight or early-morning booking exists', () => {
    const cellsByHour: Record<number, ScheduleCell> = {
      0: makeCell({ bookingId: 'b-cross', streamerNickname: '夜播主播', startHour: 22, endHour: 2 }),
      1: makeCell({ bookingId: 'b-cross', streamerNickname: '夜播主播', startHour: 22, endHour: 2 }),
      18: makeCell({ bookingId: 'b-eve', streamerNickname: '晚班主播', startHour: 18, endHour: 20 }),
      19: makeCell({ bookingId: 'b-eve', streamerNickname: '晚班主播', startHour: 18, endHour: 20 }),
    };

    const summary = buildDayBoardSummary({
      timeSlotLabels: HOUR_LABELS,
      type: 'streamer',
      getCellAtSlot: (label) => cellsByHour[Number(label.slice(0, 2))],
      getMaintenanceAtSlot: () => undefined,
    });

    expect(summary.bookingCount).toBe(2);
    expect(summary.totalHours).toBe(4);
    expect(summary.items.map((item) => item.kind)).toEqual(['booking', 'idle', 'booking', 'idle']);
    expect(summary.items[0]).toMatchObject({ startSlotIdx: 0, endSlotIdx: 2, span: 2 });
    expect(summary.items[1]).toMatchObject({ startHour: 2, endHour: 18, hours: 16 });
    expect(summary.items[3]).toMatchObject({ startHour: 20, endHour: 24, hours: 4 });
  });

  it('does not insert idle gaps in makeup mode', () => {
    const labels = ['第1档 13:00-14:30', '第2档 14:40-16:10', '第3档 16:20-17:50'];
    const summary = buildDayBoardSummary({
      timeSlotLabels: labels,
      type: 'makeup',
      getCellAtSlot: (label) =>
        label === labels[1]
          ? makeCell({ bookingId: 'm-1', streamerNickname: '化妆主播' })
          : undefined,
      getMaintenanceAtSlot: () => undefined,
    });

    expect(summary.bookingCount).toBe(1);
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({ kind: 'booking', startSlotIdx: 1, span: 1 });
  });
});

describe('schedule-board projection helpers', () => {
  it('exposes Monday-to-Sunday weekday labels and formats hours including 24:00', () => {
    expect(SCHEDULE_WEEKDAYS).toEqual(['周一', '周二', '周三', '周四', '周五', '周六', '周日']);
    expect(formatScheduleHour(0)).toBe('00:00');
    expect(formatScheduleHour(9)).toBe('09:00');
    expect(formatScheduleHour(24)).toBe('24:00');
    expect(formatScheduleHour(26)).toBe('02:00');
  });

  it('cleans operator group names and drops placeholders', () => {
    expect(formatCleanOperatorGroup('直播一部-服饰二组')).toBe('服饰二组');
    expect(formatCleanOperatorGroup('华东_女装/3组')).toBe('3组');
    expect(formatCleanOperatorGroup('-')).toBe('');
    expect(formatCleanOperatorGroup('未分组')).toBe('');
    expect(formatCleanOperatorGroup(null)).toBe('');
  });

  it('describes streamer attendance with manual reason taking precedence', () => {
    expect(describeStreamerAttendance(makeCell({ streamerStatus: undefined }))).toBeNull();
    expect(
      describeStreamerAttendance(
        makeCell({
          streamerStatus: 'breach',
          attendanceReason: '管理员改判：设备故障',
          streamerStatusReason: '系统判定未播',
        }),
      ),
    ).toEqual({
      status: 'breach',
      label: '违约',
      detail: '管理员改判：设备故障',
      tooltip: '履约状态：违约（管理员改判：设备故障）',
      badgeTooltip: '履约状态：管理员改判：设备故障',
    });
    expect(
      describeStreamerAttendance(makeCell({ streamerStatus: 'normal' })),
    ).toEqual({
      status: 'normal',
      label: '正常',
      detail: '',
      tooltip: '履约状态：正常',
      badgeTooltip: '',
    });
  });

  it('formats makeup associated labels for desktop vs mobile consistently', () => {
    expect(
      describeMakeupAssociatedLabel(
        makeCell({ associatedStreamer: '小鹿', bookingType: 'streamer' }),
        { prefixRegular: true },
      ),
    ).toBe('主播：小鹿');
    expect(
      describeMakeupAssociatedLabel(
        makeCell({ associatedStreamer: '小鹿', bookingType: 'trial' }),
        { prefixRegular: true },
      ),
    ).toBe('小鹿 (新人预约)');
    expect(
      describeMakeupAssociatedLabel(
        makeCell({ associatedStreamer: '小鹿', bookingType: 'trial' }),
        { prefixRegular: false },
      ),
    ).toBe('小鹿');
    expect(
      describeMakeupAssociatedLabel(
        makeCell({ associatedStreamer: '', bookingType: 'short_video' }),
        { prefixRegular: false },
      ),
    ).toBe('待定 (短视频预约)');
    expect(describeMakeupAssociatedLabel(makeCell({}))).toBe('待关联主播');
  });

  it('describes regular and cross-midnight booking time ranges for grid and board', () => {
    expect(
      describeBookingTimeRange(makeCell({ startHour: 14, endHour: 18 }), 14, {
        separator: ' - ',
        nextDayPrefix: '次日 · 全长',
      }),
    ).toMatchObject({
      hasHours: true,
      isCross: false,
      isNextDaySegment: false,
      totalDuration: 4,
      timeText: '14:00 - 18:00',
      durationTag: '4h',
    });

    expect(
      describeBookingTimeRange(makeCell({ startHour: 22, endHour: 2 }), 22, {
        separator: ' - ',
        nextDayPrefix: '次日 · 全长',
      }),
    ).toMatchObject({
      isCross: true,
      isNextDaySegment: false,
      totalDuration: 4,
      timeText: '22:00 - 次日 02:00',
      durationTag: '4h',
    });

    expect(
      describeBookingTimeRange(makeCell({ startHour: 22, endHour: 2 }), 0, {
        separator: ' – ',
        nextDayPrefix: '次日 · ',
      }),
    ).toMatchObject({
      isCross: true,
      isNextDaySegment: true,
      totalDuration: 4,
      timeText: '00:00 – 02:00',
      durationTag: '次日 · 4h',
    });

    expect(
      describeBookingTimeRange(makeCell({}), 1, {
        fallbackLabel: '第2档 14:40-16:10',
        fallbackSpan: 1,
      }),
    ).toMatchObject({
      hasHours: false,
      timeText: '第2档 14:40-16:10',
      durationTag: '1h',
    });
  });

  it('describes maintenance vs artist leave blocks and filters positive metrics', () => {
    const repair = describeMaintenanceBlock(
      makeMaintenance({ contactPerson: '老王' }),
    );
    expect(repair.isLeave).toBe(false);
    expect(repair.displayLabel).toBe('设备检修');
    expect(repair.tooltip).toContain('1号直播间 10:00-12:00');
    expect(repair.tooltip).toContain('（负责人：老王）');

    const leave = describeMaintenanceBlock(
      makeMaintenance({
        roomType: 'artist',
        maintenanceType: 'leave',
        roomName: '小美',
        reason: '事假',
      }),
    );
    expect(leave.isLeave).toBe(true);
    expect(leave.displayLabel).toBe('事假');

    expect(
      extractPositiveMetrics(makeCell({ actualRevenue: 1200, actualDuration: 3.5 })),
    ).toEqual({ revenue: 1200, duration: 3.5, hasAny: true });
    expect(
      extractPositiveMetrics(makeCell({ actualRevenue: 0, actualDuration: Number.NaN })),
    ).toEqual({ revenue: null, duration: null, hasAny: false });
    expect(
      extractPositiveMetrics(makeCell({ actualRevenue: -5, actualDuration: 2 })),
    ).toEqual({ revenue: null, duration: 2, hasAny: true });
  });
});
