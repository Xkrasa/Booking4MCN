import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const {
  getBookingWeekLabel,
  getBookingWeekMondays,
} = require('@/pages/streamer-booking/components/DateRangePicker');
import { getDebugBookingWindowRuleMessage } from '@shared/debug-booking';
import type { SystemSettings } from '@shared/system-settings';

const readSource = (relativePath: string) =>
  readFileSync(join(__dirname, '../..', relativePath), 'utf8');

const rolling = (rollingWindowDays: number): Pick<
  SystemSettings,
  'bookingWindowMode' | 'rollingWindowDays'
> => ({ bookingWindowMode: 'rolling_days', rollingWindowDays });

describe('Issue 11 · 系统设置运行时前端行为', () => {
  it('公开设置保持运行中轮询，后台标签页停止刷新', () => {
    const source = readSource('client/src/hooks/use-system-settings.ts');
    expect(source).toContain('refetchInterval: SYSTEM_SETTINGS_REFRESH_MS');
    expect(source).toContain('refetchIntervalInBackground: false');
    expect(source).toMatch(/SYSTEM_SETTINGS_REFRESH_MS\s*=\s*30\s*\*\s*1000/);
  });

  it('直播墙停用时主动移除房间与榜单缓存，避免停用后旧内容残留', () => {
    const source = readSource('client/src/pages/live-wall/LiveWallPage.tsx');
    const effectStart = source.indexOf('if (liveWallEnabled) return;');
    const effectEnd = source.indexOf('const weekStart', effectStart);
    const effect = source.slice(effectStart, effectEnd);
    expect(effect).toContain("queryClient.removeQueries({ queryKey: liveWallKeys.all })");
    expect(effect).toContain('setSelectedRoomId(null)');
    expect(effect).toContain('setQrOpen(false)');
    expect(effect).toContain('setLockDialogMode(null)');
    expect(source.indexOf('if (!liveWallEnabled)')).toBeLessThan(
      source.indexOf('<WallHeader'),
    );
  });
});

describe('Issue 11 · rolling 候选周与文案', () => {
  // 北京时间 2026-12-01 周二；25 天窗口覆盖本周及之后三个自然周。
  const now = new Date('2026-11-30T16:00:00.000Z');

  it('管理员 rolling 候选周保留所有未来周，再追加历史补录周', () => {
    const weeks = getBookingWeekMondays(rolling(25), true, now);
    expect(weeks?.slice(0, 4)).toEqual([
      '2026-11-30',
      '2026-12-07',
      '2026-12-14',
      '2026-12-21',
    ]);
    expect(weeks).toHaveLength(16);
    expect(weeks?.[4]).toBe('2026-11-23');
    expect(weeks?.at(-1)).toBe('2026-09-07');
  });

  it('普通运营与管理员使用同一套 rolling 未来周边界', () => {
    expect(getBookingWeekMondays(rolling(25), false, now)).toEqual(
      getBookingWeekMondays(rolling(25), true, now)?.slice(0, 4),
    );
    expect(getBookingWeekMondays(rolling(1), false, now)).toEqual(['2026-11-30']);
  });

  it('周滚动普通运营维持默认候选，管理员保留本周、下周和历史周', () => {
    const weekly = {
      bookingWindowMode: 'weekly_friday_16',
      rollingWindowDays: 14,
    } as const;
    expect(getBookingWeekMondays(weekly, false, now)).toBeUndefined();
    const adminWeeks = getBookingWeekMondays(weekly, true, now);
    expect(adminWeeks?.slice(0, 3)).toEqual([
      '2026-11-30',
      '2026-12-07',
      '2026-11-23',
    ]);
    expect(adminWeeks).toHaveLength(14);
  });

  it('历史周和更远未来周都有准确标签', () => {
    expect(getBookingWeekLabel('2026-11-30', 0, now)).toBe('本周');
    expect(getBookingWeekLabel('2026-12-07', 1, now)).toBe('下一周');
    expect(getBookingWeekLabel('2026-12-14', 2, now)).toBe('未来周 3');
    expect(getBookingWeekLabel('2026-11-23', 4, now)).toBe('历史周');
  });

  it('rolling 下不再展示周五开放下周的旧规则', () => {
    expect(getDebugBookingWindowRuleMessage(rolling(14))).toBe(
      '可预约今天起未来 14 天内的日期',
    );
    expect(
      getDebugBookingWindowRuleMessage({
        bookingWindowMode: 'weekly_friday_16',
        rollingWindowDays: 14,
      }),
    ).toContain('周五 16:00');
    const debugPage = readSource(
      'client/src/pages/debug-booking/CreateDebugBookingTab.tsx',
    );
    expect(debugPage).toContain('getDebugBookingWindowRuleMessage(bookingSettings)');
    expect(debugPage).not.toContain('{DEBUG_BOOKING_WINDOW_RULE_MESSAGE}');
    expect(debugPage).not.toContain('{DEBUG_BOOKING_OUT_OF_WINDOW_MESSAGE}');
  });

  it('直播与妆造日期选择器在 rolling 下不显示周五开放提示', () => {
    const livePicker = readSource(
      'client/src/pages/streamer-booking/components/DateRangePicker.tsx',
    );
    const makeupPage = readSource(
      'client/src/pages/makeup-booking/CreateMakeupBookingTab.tsx',
    );
    expect(livePicker).toContain('disabled && !isRollingWindow');
    expect(makeupPage).toContain('disabled && !isRollingWindow');
  });
});
