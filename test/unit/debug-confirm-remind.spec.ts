import {
  DEBUG_CONFIRM_REMIND_LEGACY_TRIGGER,
  DEBUG_CONFIRM_REMIND_TRIGGER,
  resolveReminderSlot,
} from '@server/modules/debug-confirm-remind/debug-confirm-remind.automation';

/**
 * 确认提醒的档位推算：v2 触发器每小时第 15 分执行，
 * 目标 = 当前时刻 − 15 分钟，距哪一档开始 ≤ ±2 分钟就催办哪一档
 * （档期开始后 15 分钟催确认）。收窄到精确命中是为了让退役的
 * 旧触发器（每小时第 45 分，控制台不支持改 cron）打点全部落空。
 */
describe('调试确认提醒的档位推算', () => {
  const at = (time: string) => new Date(`2026-11-16T${time}+08:00`);

  it('15:15 → 第 1 档（15:00 开始）', () => {
    expect(resolveReminderSlot(at('15:15:00'))?.index).toBe(1);
  });

  it('16:15 → 第 2 档（16:00 开始）', () => {
    expect(resolveReminderSlot(at('16:15:00'))?.index).toBe(2);
  });

  it('23:15 → 第 9 档（23:00 开始，当天完成无需跨日回退）', () => {
    expect(resolveReminderSlot(at('23:15:00'))?.index).toBe(9);
  });

  it('触发器晚到几秒~2 分钟内仍命中同一档', () => {
    expect(resolveReminderSlot(at('15:15:40'))?.index).toBe(1);
    expect(resolveReminderSlot(at('15:17:00'))?.index).toBe(1);
    expect(resolveReminderSlot(at('23:17:00'))?.index).toBe(9);
  });

  it('超过 ±2 分钟容差不再催办，避免错档提醒', () => {
    expect(resolveReminderSlot(at('15:18:00'))).toBeNull();
    expect(resolveReminderSlot(at('16:20:00'))).toBeNull();
  });

  it('退役触发器的每小时第 45 分打点全部落空（目标距档位开始差 30 分钟）', () => {
    expect(resolveReminderSlot(at('14:45:00'))).toBeNull();
    expect(resolveReminderSlot(at('16:45:00'))).toBeNull();
    expect(resolveReminderSlot(at('22:45:00'))).toBeNull();
  });

  it('非提醒点位返回 null', () => {
    expect(resolveReminderSlot(at('12:00:00'))).toBeNull();
  });

  it('触发器绑定名：v2 现役、旧名保留（平台侧新建 v2 时名字必须逐字一致）', () => {
    expect(DEBUG_CONFIRM_REMIND_TRIGGER).toBe('debug_confirm_remind_v2');
    expect(DEBUG_CONFIRM_REMIND_LEGACY_TRIGGER).toBe('debug_confirm_remind');
  });
});
