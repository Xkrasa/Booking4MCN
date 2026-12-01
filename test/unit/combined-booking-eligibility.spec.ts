import { canPairMakeupWithLive } from '@shared/combined-booking';
import type { BookingType } from '@shared/api.interface';

/**
 * 直播 + 妆造原子联动适用性判定测试：
 * 前后端共用同一判定（向导 Step 2 展示 / 提交路径选择）。
 */
describe('原子联动预约 - 联动妆造适用性', () => {
  const base = {
    bookingType: 'streamer' as BookingType,
    dateCount: 1,
    intervalCount: 1,
    durationHours: 3,
  };

  it('标准场景（单日期单时段 1~6h 主播直播）可联动', () => {
    expect(canPairMakeupWithLive(base)).toEqual({ ok: true });
  });

  it('边界时长：1 小时可联动', () => {
    expect(canPairMakeupWithLive({ ...base, durationHours: 1 }).ok).toBe(true);
  });

  it('边界时长：2 小时可联动', () => {
    expect(canPairMakeupWithLive({ ...base, durationHours: 2 }).ok).toBe(true);
  });

  it('边界时长：6 小时可联动', () => {
    expect(canPairMakeupWithLive({ ...base, durationHours: 6 }).ok).toBe(true);
  });

  it('超长时段（>6h 需管理员审批）不可联动', () => {
    const res = canPairMakeupWithLive({ ...base, durationHours: 7 });
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('管理员审批');
  });

  it('时长不足 1 小时不可联动', () => {
    const res = canPairMakeupWithLive({ ...base, durationHours: 0 });
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('1 小时');
  });

  it('灯光调试彩排（debug）无需联动', () => {
    const res = canPairMakeupWithLive({ ...base, bookingType: 'debug' });
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('灯光调试彩排');
  });

  it('批量多日期不可联动（档位无法唯一确定）', () => {
    const res = canPairMakeupWithLive({ ...base, dateCount: 3 });
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('多日期');
  });

  it('单日多时段不可联动', () => {
    const res = canPairMakeupWithLive({ ...base, intervalCount: 2 });
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('多时段');
  });

  it('新人试播（trial）单日期单时段可联动', () => {
    expect(canPairMakeupWithLive({ ...base, bookingType: 'trial' }).ok).toBe(true);
  });
});
