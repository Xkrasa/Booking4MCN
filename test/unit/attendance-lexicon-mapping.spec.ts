import {
  mapAttendanceStatusToVerdict,
  mapVerdictToAttendanceStatus,
} from '@shared/makeup-booking';
import { normalizeLiveAttendanceVerdict } from '@shared/live-attendance';

/**
 * 考勤词表收敛测试（verdict ↔ attendance_status 唯一权威映射）：
 *  - 正向：normal→on_time / late→late / breach→absent
 *  - 反向：on_time→normal / late→late / absent→breach
 *  - 反向宽容：breach（历史脏数据）→ breach；未知值兜底 normal
 *  - live 词表入参归一：absent→breach（live verdict 词表不存 'absent'，与妆造映射对是两套词表）
 * 词表规则来源：makeup-attendance.service 既有注释与三处调用方现状。
 */
describe('考勤词表映射 — verdict ↔ attendance_status', () => {
  describe('mapVerdictToAttendanceStatus（verdict → attendance_status）', () => {
    it('normal → on_time', () => {
      expect(mapVerdictToAttendanceStatus('normal')).toBe('on_time');
    });

    it('late → late', () => {
      expect(mapVerdictToAttendanceStatus('late')).toBe('late');
    });

    it('breach → absent', () => {
      expect(mapVerdictToAttendanceStatus('breach')).toBe('absent');
    });
  });

  describe('mapAttendanceStatusToVerdict（attendance_status → verdict）', () => {
    it('on_time → normal', () => {
      expect(mapAttendanceStatusToVerdict('on_time')).toBe('normal');
    });

    it('late → late', () => {
      expect(mapAttendanceStatusToVerdict('late')).toBe('late');
    });

    it('absent → breach', () => {
      expect(mapAttendanceStatusToVerdict('absent')).toBe('breach');
    });

    it('breach（历史脏数据）→ breach', () => {
      expect(mapAttendanceStatusToVerdict('breach')).toBe('breach');
    });

    it('未知值兜底 → normal（与 admin-schedule 兜底分支一致）', () => {
      expect(mapAttendanceStatusToVerdict('unknown')).toBe('normal');
      expect(mapAttendanceStatusToVerdict('')).toBe('normal');
    });
  });

  describe('双向一致性（roundtrip）', () => {
    it('三个 canonical verdict 值往返映射还原自身', () => {
      const verdicts = ['normal', 'late', 'breach'] as const;
      for (const v of verdicts) {
        expect(mapAttendanceStatusToVerdict(mapVerdictToAttendanceStatus(v))).toBe(v);
      }
    });
  });
});

describe('直播考勤入参归一 — normalizeLiveAttendanceVerdict', () => {
  it('absent（attendance_status 词表值）→ breach（live verdict 词表）', () => {
    expect(normalizeLiveAttendanceVerdict('absent')).toBe('breach');
  });

  it('live 词表原生值原样返回', () => {
    expect(normalizeLiveAttendanceVerdict('on_time')).toBe('on_time');
    expect(normalizeLiveAttendanceVerdict('late')).toBe('late');
    expect(normalizeLiveAttendanceVerdict('breach')).toBe('breach');
    expect(normalizeLiveAttendanceVerdict('no_show')).toBe('no_show');
  });
});
