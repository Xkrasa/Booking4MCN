import {
  DEFAULT_SYSTEM_SETTINGS,
  isDateBookableBySettings,
  mergeSystemSettings,
} from '@shared/system-settings';
import { SystemSettingsService } from '@server/modules/system-settings/system-settings.service';
import { fake } from '../helpers/test-doubles';

describe('system-settings 共享规则与服务', () => {
  it('mergeSystemSettings 对越界数字与非法字段回退/裁剪', () => {
    const merged = mergeSystemSettings({
      organizationName: '  星光MCN  ',
      enableMakeupBooking: false,
      rollingWindowDays: 999,
      replacementMaxDurationHours: 0,
      bookingWindowMode: 'rolling_days',
    });

    expect(merged.organizationName).toBe('星光MCN');
    expect(merged.enableMakeupBooking).toBe(false);
    expect(merged.enableDebugBooking).toBe(true);
    expect(merged.rollingWindowDays).toBe(90);
    expect(merged.replacementMaxDurationHours).toBe(1);
    expect(merged.bookingWindowMode).toBe('rolling_days');

    expect(mergeSystemSettings({ organizationName: '   ' }).organizationName).toBe(
      DEFAULT_SYSTEM_SETTINGS.organizationName,
    );
  });

  it('isDateBookableBySettings 支持 rolling_days 与 weekly_friday_16 双模式', () => {
    // 北京时间 2026-11-30 周一 10:00 (UTC 02:00)
    const mondayMorning = new Date('2026-11-30T02:00:00.000Z');

    const weekly = mergeSystemSettings({ bookingWindowMode: 'weekly_friday_16' });
    expect(isDateBookableBySettings('2026-12-02', weekly, mondayMorning)).toBe(true);
    expect(isDateBookableBySettings('2026-12-08', weekly, mondayMorning)).toBe(false);

    const rolling = mergeSystemSettings({
      bookingWindowMode: 'rolling_days',
      rollingWindowDays: 10,
    });
    expect(isDateBookableBySettings('2026-11-29', rolling, mondayMorning)).toBe(false);
    expect(isDateBookableBySettings('2026-11-30', rolling, mondayMorning)).toBe(true);
    expect(isDateBookableBySettings('2026-12-09', rolling, mondayMorning)).toBe(true);
    expect(isDateBookableBySettings('2026-12-10', rolling, mondayMorning)).toBe(false);
    expect(isDateBookableBySettings('2026-02-30', rolling, mondayMorning)).toBe(false);
  });

  it('受保护业务实时读库失败 fail-closed；独立实例能读到另一实例更新', async () => {
    let storedValue: Record<string, unknown> = { enableLiveWall: true, organizationName: '初始机构' };
    const makeDb = () => ({
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ value: { ...storedValue } }],
          }),
        }),
      }),
      insert: () => ({
        values: (input: { value: Record<string, unknown> }) => ({
          onConflictDoUpdate: async () => {
            storedValue = { ...input.value };
            return [];
          },
        }),
      }),
    });
    const first = new SystemSettingsService(fake(makeDb()));
    const second = new SystemSettingsService(fake(makeDb()));

    expect((await first.getCurrentSettings()).enableLiveWall).toBe(true);
    await first.updateSettings({ enableLiveWall: false }, 'u-admin');
    expect((await second.getCurrentSettings()).enableLiveWall).toBe(false);

    const failing = new SystemSettingsService(fake({
      select: () => ({ from: () => ({ where: () => ({ limit: async () => { throw new Error('database offline'); } }) }) }),
    }));
    await expect(failing.getCurrentSettings()).rejects.toThrow('database offline');
  });

  it('SystemSettingsService 加载失败时静默降级默认值，更新后刷新缓存', async () => {
    const failingDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockRejectedValue(new Error('table not migrated')),
    };
    const svc = new SystemSettingsService(fake(failingDb));
    await svc.onModuleInit();
    expect(svc.getSettings()).toEqual(DEFAULT_SYSTEM_SETTINGS);

    const onConflictDoUpdate = jest.fn().mockResolvedValue([]);
    const values = jest.fn().mockReturnValue({ onConflictDoUpdate });
    const insert = jest.fn().mockReturnValue({ values });
    const writeSvc = new SystemSettingsService(fake({ insert, select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) }));

    const updated = await writeSvc.updateSettings(
      { organizationName: '测试公会', enableLiveWall: false },
      'u-admin',
    );
    expect(updated.organizationName).toBe('测试公会');
    expect(updated.enableLiveWall).toBe(false);
    expect(writeSvc.getSettings().enableLiveWall).toBe(false);
    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
  });
});
