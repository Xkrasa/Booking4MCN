import { LiveAttendanceService } from '@server/modules/live-attendance/live-attendance.service';
import { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';

import { fake } from '../helpers/test-doubles';
const recentDate = (offsetDays: number): string =>
  new Date(Date.now() - offsetDays * 86400000).toISOString().slice(0, 10);

/**
 * 直播与妆造考勤记分解耦测试：
 * 妆造封禁记分仅统计妆造考勤，直播封禁记分仅统计直播考勤，互不连坐。
 * 固定系统时间（2026-09-11）使 recentDate 夹具与 service 的月度窗口判定锚定同一基准，
 * 任意日期任意机器跑结果一致（工单 04：消跨月漂移）。
 */
describe('直播与妆造考勤记分解耦', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-11T12:00:00+08:00'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('妆造域 getMakeupBreachScore — 仅统计妆造考勤', () => {
    it('场景A：直播 2 违约 2 迟到 + 妆造 1 违约 → 妆造得分 1（<4 不触发永久封禁）', async () => {
      const execute = jest.fn().mockResolvedValue([{ verdict: 'breach' }]);
      const service = new MakeupAttendanceService(fake({ execute }));
      // 妆造侧仅 1 条 makeup_attendance 记录；直播考勤查询已剥离（仅 1 条 SQL）
      const score = await service.getMakeupBreachScore('主播戊', 'sph_demo_002');
      expect(score).toBe(1);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('迟到 2 次折算 1 分：妆造 1 违约 + 2 迟到 → 2 分', async () => {
      const execute = jest.fn().mockResolvedValue([
        { verdict: 'breach' },
        { verdict: 'late' },
        { verdict: 'late' },
      ]);
      const service = new MakeupAttendanceService(fake({ execute }));
      expect(await service.getMakeupBreachScore('主播甲', 'sphA')).toBe(2);
      expect(execute).toHaveBeenCalledTimes(1);
    });
  });

  describe('妆造域 evaluateMakeupBan — 存量低分自动纠偏（场景B）', () => {
    it('纯妆造折算分 < 4 时清除系统自动封禁行，且不再新增封禁', async () => {
      const execute = jest.fn();
      execute.mockResolvedValueOnce([{ verdict: 'breach' }]); // 折算分统计 → 1 分
      execute.mockResolvedValueOnce([{ id: 'ban-1', nickname: '主播戊' }]); // 低分 DELETE RETURNING
      const service = new MakeupAttendanceService(fake({ execute }));
      await expect(
        service.evaluateMakeupBan('主播戊', 'sph_demo_002'),
      ).resolves.toBeUndefined();
      // 仅 2 条 SQL：折算分统计 + 低分清除；无新增封禁 INSERT
      expect(execute).toHaveBeenCalledTimes(2);
    });
  });

  describe('直播域 getBannedStreamers — 仅统计直播考勤', () => {
    const buildService = (execute: jest.Mock) =>
      new LiveAttendanceService(
        fake({ execute }),
        fake({ getLiveDurationMap: jest.fn() }),
        fake({ ensureExists: jest.fn() }),
      );

    it('场景A：直播 2 违约 2 迟到 → 月折算 3 分触发 7 天阶梯封禁', async () => {
      // 固定基准日下 d1/d2 必在同一个自然月内，无需跨月退化分支
      const d2 = recentDate(2);
      const d1 = recentDate(4);
      const row = (verdict: string, date: string) => ({
        sph_id: 'sphA',
        nickname: '主播甲',
        operator_name: '运营甲',
        verdict,
        breach_date: date,
      });
      const execute = jest.fn();
      execute.mockResolvedValueOnce([
        row('breach', d1),
        row('breach', d2),
        row('late', d1),
        row('late', d2),
      ]); // liveStats
      execute.mockResolvedValueOnce([]); // exemptRows
      execute.mockResolvedValueOnce([]); // 手动封禁表
      const service = buildService(execute);

      const res = await service.getBannedStreamers();
      const item = res.items.find((i) => i.nickname === '主播甲');
      expect(item).toBeDefined();
      expect(item?.banScore).toBe(3);
      expect(item?.banDays).toBe(7);
    });

    it('妆造违约但直播履约正常 → 直播域不产生封禁，且不再查询 makeup_attendance', async () => {
      const execute = jest.fn();
      execute.mockResolvedValueOnce([]); // liveStats（直播侧无违约）
      execute.mockResolvedValueOnce([]); // exemptRows
      execute.mockResolvedValueOnce([]); // 手动封禁表
      const service = buildService(execute);

      const res = await service.getBannedStreamers();
      expect(res.items.filter((i) => i.banType === 'monthly_auto')).toHaveLength(0);
      // 解耦后 getBannedStreamers 共 3 条查询，SQL 中不再出现 makeup_attendance
      expect(execute).toHaveBeenCalledTimes(3);
      expect(JSON.stringify(execute.mock.calls)).not.toContain('makeup_attendance');
    });
  });
});
