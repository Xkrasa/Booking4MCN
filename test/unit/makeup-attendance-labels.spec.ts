import {
  MAKEUP_ATTENDANCE_STATUS_LABELS,
  mapAttendanceStatusToVerdict,
  mapVerdictToAttendanceStatus,
} from '@shared/makeup-booking';

/**
 * 妆造考勤标签单源（shared）守护——票 07 的两条互补断言：
 * ① 逐键写死「长什么样」（防止文案/配色被顺手改掉）；
 * ② 键集合与 attendance_status 词表完备互锁（新增/删值时此处先红）。
 */
describe('MAKEUP_ATTENDANCE_STATUS_LABELS — 妆造考勤标签单源', () => {
  it('逐键钉住标签文案与 tone 取值', () => {
    expect(MAKEUP_ATTENDANCE_STATUS_LABELS.on_time).toEqual({
      label: '准时',
      className: 'border-transparent bg-success/15 text-success',
    });
    expect(MAKEUP_ATTENDANCE_STATUS_LABELS.late).toEqual({
      label: '迟到',
      className: 'border-transparent bg-warning/15 text-warning',
    });
    expect(MAKEUP_ATTENDANCE_STATUS_LABELS.absent).toEqual({
      label: '缺席',
      className: 'border-transparent bg-destructive/15 text-destructive',
    });
    // 爽约（临期取消自动写入）：breach 家族令牌，与 MakeupAttendance verdict 徽标同族
    expect(MAKEUP_ATTENDANCE_STATUS_LABELS.breach).toEqual({
      label: '爽约',
      className:
        'bg-tone-breach-50 text-tone-breach-800 border border-tone-breach-200',
    });
  });

  it('键集合与 attendance_status 词表完备互锁（含收编的 breach）', () => {
    const wordList: Array<keyof typeof MAKEUP_ATTENDANCE_STATUS_LABELS> = [
      'on_time',
      'late',
      'absent',
      'breach',
    ];
    expect(Object.keys(MAKEUP_ATTENDANCE_STATUS_LABELS).sort()).toEqual(
      [...wordList].sort(),
    );
    // 词表 ↔ verdict 双向映射对每个键都有落点（absent/breach → breach 是既定宽容口径）
    for (const status of wordList) {
      expect(['normal', 'late', 'breach']).toContain(
        mapAttendanceStatusToVerdict(status),
      );
    }
    for (const verdict of ['normal', 'late', 'breach'] as const) {
      const status = mapVerdictToAttendanceStatus(verdict);
      expect(MAKEUP_ATTENDANCE_STATUS_LABELS[status]).toBeDefined();
    }
  });
});
