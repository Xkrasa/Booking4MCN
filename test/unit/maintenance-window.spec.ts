import { isValidMaintenanceWindow } from '@shared/room-maintenance';
import { MAKEUP_SLOT_MINUTES } from '@shared/makeup-booking';

/**
 * 维保时段合法性。
 *
 * 回归场景（2026-11-06 线上 10 条 400）：管理员在「档位管控」点「暂停该档」时，
 * 前端直接提交妆造档位的起止分钟，而妆造五档已后移到 14:40 / 16:20 / 20:10 起，
 * 880、1000、1120、1220 都不是 15 的倍数，服务端按 15 分钟粒度一律拒绝。
 */
describe('isValidMaintenanceWindow', () => {
  it('妆造五档的起止分钟全部合法（含非 15 倍数的 14:40 / 16:20 / 20:10）', () => {
    for (const range of Object.values(MAKEUP_SLOT_MINUTES)) {
      expect(isValidMaintenanceWindow(range.start, range.end)).toBe(true);
    }
  });

  it('整日维保 0-1440 合法', () => {
    expect(isValidMaintenanceWindow(0, 1440)).toBe(true);
  });

  it('起止相等或倒置非法', () => {
    expect(isValidMaintenanceWindow(600, 600)).toBe(false);
    expect(isValidMaintenanceWindow(660, 600)).toBe(false);
  });

  it('越界或非整数非法', () => {
    expect(isValidMaintenanceWindow(-5, 60)).toBe(false);
    expect(isValidMaintenanceWindow(0, 1445)).toBe(false);
    expect(isValidMaintenanceWindow(1.5, 60)).toBe(false);
  });

  it('非 5 分钟粒度非法', () => {
    expect(isValidMaintenanceWindow(601, 660)).toBe(false);
    expect(isValidMaintenanceWindow(0, 1441)).toBe(false);
  });
});
