import { isMakeupSlotStarted } from '@shared/makeup-booking';
import { isLiveSlotStarted } from '@shared/live-booking';

describe('创建侧"时段已开始"守卫（进行中/已过不可约）', () => {
  describe('isMakeupSlotStarted', () => {
    // 档位后移后（2026-10-28）：第2档 14:40 / 第3档 16:20 / 第4档 18:30
    const now = new Date('2026-09-11T16:20:00+08:00').getTime();

    it('开始时刻前 1ms 应判定为未开始', () => {
      // 第3档 16:20-17:50，开始前 1ms
      const before = new Date('2026-09-11T16:19:59.999+08:00').getTime();
      expect(isMakeupSlotStarted('2026-09-11', 3, before)).toBe(false);
    });

    it('now 等于档位开始时刻即视为已开始（含边界）', () => {
      const slotStart = new Date('2026-09-11T16:20:00+08:00').getTime();
      expect(isMakeupSlotStarted('2026-09-11', 3, slotStart)).toBe(true);
      // 16:20 查看第2档（14:40 开始）-> 已开始；第4档（18:30 开始）-> 未开始
      expect(isMakeupSlotStarted('2026-09-11', 2, now)).toBe(true);
      expect(isMakeupSlotStarted('2026-09-11', 4, now)).toBe(false);
    });

    it('过去日期任一档位均判定为已开始', () => {
      expect(isMakeupSlotStarted('2026-09-10', 1, now)).toBe(true);
      expect(isMakeupSlotStarted('2026-09-10', 5, now)).toBe(true);
    });

    it('未来日期任一档位均判定为未开始', () => {
      expect(isMakeupSlotStarted('2026-09-12', 1, now)).toBe(false);
      expect(isMakeupSlotStarted('2026-09-18', 5, now)).toBe(false);
    });

    it('非法入参 fail-open 返回 false（上游格式校验先行兜底）', () => {
      expect(isMakeupSlotStarted('invalid', 3, now)).toBe(false);
      expect(isMakeupSlotStarted('', 3, now)).toBe(false);
      expect(isMakeupSlotStarted('2026-09-11', 99, now)).toBe(false);
      expect(isMakeupSlotStarted('2026-09-11', 0, now)).toBe(false);
    });
  });

  describe('isLiveSlotStarted', () => {
    const now = new Date('2026-09-11T14:30:00+08:00').getTime();

    it('开始时刻前 1ms 应判定为未开始', () => {
      const before = new Date('2026-09-11T13:59:59.999+08:00').getTime();
      expect(isLiveSlotStarted('2026-09-11', 14, before)).toBe(false);
    });

    it('now 等于开始小时即视为已开始（含边界）', () => {
      const hourStart = new Date('2026-09-11T14:00:00+08:00').getTime();
      expect(isLiveSlotStarted('2026-09-11', 14, hourStart)).toBe(true);
      expect(isLiveSlotStarted('2026-09-11', 14, now)).toBe(true);
      expect(isLiveSlotStarted('2026-09-11', 15, now)).toBe(false);
      // 跨午夜以开始小时计（23 点开始，14:30 时未开始）
      expect(isLiveSlotStarted('2026-09-11', 23, now)).toBe(false);
    });

    it('过去日期任一小时均判定为已开始', () => {
      expect(isLiveSlotStarted('2026-09-10', 0, now)).toBe(true);
      expect(isLiveSlotStarted('2026-09-10', 23, now)).toBe(true);
    });

    it('未来日期任一小时均判定为未开始', () => {
      expect(isLiveSlotStarted('2026-09-12', 0, now)).toBe(false);
      expect(isLiveSlotStarted('2026-09-18', 23, now)).toBe(false);
    });

    it('非法入参 fail-open 返回 false', () => {
      expect(isLiveSlotStarted('invalid', 14, now)).toBe(false);
      expect(isLiveSlotStarted('2026-09-11', -1, now)).toBe(false);
      expect(isLiveSlotStarted('2026-09-11', 24, now)).toBe(false);
      expect(isLiveSlotStarted('2026-09-11', 14.5, now)).toBe(false);
    });
  });

  it('nowMs 注入固定时间跨月运行结果一致', () => {
    const now = new Date('2026-09-11T10:00:00+08:00').getTime();
    expect(isMakeupSlotStarted('2026-09-11', 1, now)).toBe(false);
    expect(isLiveSlotStarted('2026-09-11', 10, now)).toBe(true);
    expect(isMakeupSlotStarted('2026-08-31', 1, now)).toBe(true);
    expect(isLiveSlotStarted('2026-10-01', 10, now)).toBe(false);
  });
});
