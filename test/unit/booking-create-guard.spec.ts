import { readFileSync } from 'fs';
import * as path from 'path';
import { ForbiddenException } from '@nestjs/common';
import {
  canCreateBooking,
  canCreateDebugBooking,
  isDebugLeaderUser,
} from '@server/common/roles';
import {
  seedDefaultStaffRoster,
  seedStaffRoster,
} from './support/staff-roster';

/**
 * 预约创建白名单（验收票 03 + 22①）：仅运营/管理员可发起预约。
 * 白名单 fail-closed——名册快照未就绪/未登记 → 无角色 → 403，与 AdminGuard 同一立场。
 *
 * 断言边界（两层）：
 * 1. 判定函数行为（本文件）；
 * 2. 创建端点接线仍用源文本锚（尚未纳入 Nest HTTP 套件）。排班读接口已有真实 HTTP 套件，
 *    证明控制器可以实例化；本组创建端点待后续迁移，不再声称「控制器无法实例化」。
 *    当前锚点仍钉住「五个创建端点都调用了 canCreateBooking」（直播单约/批量/联动 + 调试 + 妆造）。
 */

const serverRoot = path.resolve(__dirname, '../../server/modules');

describe('canCreateBooking — 预约创建白名单（票 03）', () => {
  afterEach(() => {
    // 快照是模块级单例：恢复默认名册，避免污染同进程的其他套件
    seedDefaultStaffRoster();
    delete process.env.ADMIN_USER_IDS;
  });

  it('名册 operator → 放行', () => {
    seedStaffRoster([
      { userId: 'u-op', name: '运营甲', roles: [{ role: 'operator' }] },
    ]);
    expect(canCreateBooking('u-op')).toBe(true);
  });

  it('admin（env 白名单）→ 放行', () => {
    process.env.ADMIN_USER_IDS = 'u-admin';
    expect(canCreateBooking('u-admin')).toBe(true);
  });

  it('名册中的妆造师/调试师 → 拒绝', () => {
    seedStaffRoster([
      { userId: 'u-artist', name: '妆造师', roles: [{ role: 'makeup_artist' }] },
      { userId: 'u-tech', name: '调试师', roles: [{ role: 'debug_technician' }] },
    ]);
    expect(canCreateBooking('u-artist')).toBe(false);
    expect(canCreateBooking('u-tech')).toBe(false);
  });

  it('未登记名册（快照无此人）→ fail-closed 拒绝', () => {
    seedStaffRoster([
      { userId: 'u-op', name: '运营甲', roles: [{ role: 'operator' }] },
    ]);
    expect(canCreateBooking('u-stranger')).toBe(false);
    expect(canCreateBooking(undefined)).toBe(false);
  });
});

describe('控制器接线锚点（票 03：删接线行此用例必须红）', () => {
  const read = (rel: string) =>
    readFileSync(path.join(serverRoot, rel), 'utf-8');

  it('live-booking.controller 三个创建端点都调用 canCreateBooking', () => {
    const source = read('live-booking/live-booking.controller.ts');
    const guardCalls = source.match(/canCreateBooking\(userId\)/g) ?? [];
    expect(guardCalls.length).toBeGreaterThanOrEqual(3);
    // 403 文案单源
    expect(source).toContain('当前角色不可发起预约');
  });

  it('debug-booking.controller 创建端点调用 canCreateDebugBooking（含线上组长，与直播/妆造拆分）', () => {
    const source = read('debug-booking/debug-booking.controller.ts');
    expect(source.match(/canCreateDebugBooking\(userId\)/g) ?? []).toHaveLength(1);
    // 共用白名单不得回流到调试端点（线上组长只能做调试预约）
    expect(source.match(/canCreateBooking\(userId\)/g) ?? []).toHaveLength(0);
    expect(source).toContain('当前角色不可发起预约');
  });

  it('makeup-booking.controller 创建端点调用 canCreateBooking（与另四端点同形）', () => {
    const source = read('makeup-booking/makeup-booking.controller.ts');
    expect(source.match(/canCreateBooking\(userId\)/g) ?? []).toHaveLength(1);
    expect(source).toContain('当前角色不可发起预约');
  });

  it('Guard 行为冒烟：非白名单用户在判定层即被拒（类型与异常形态）', () => {
    seedStaffRoster([]);
    expect(() => {
      if (canCreateBooking('u-stranger')) return;
      throw new ForbiddenException('当前角色不可发起预约（仅运营/管理员可创建预约）');
    }).toThrow(ForbiddenException);
  });
});

describe('canCreateDebugBooking — 调试域白名单（线上调试组长，2026-10-13）', () => {
  afterEach(() => {
    // 快照是模块级单例：恢复默认名册，避免污染同进程的其他套件
    seedDefaultStaffRoster();
    delete process.env.ADMIN_USER_IDS;
  });

  it('线上调试组长 → 调试创建放行，但直播/妆造口径（canCreateBooking）仍拒绝', () => {
    seedStaffRoster([
      { userId: 'u-leader', name: '组长甲', roles: [{ role: 'debug_leader' }] },
    ]);
    expect(isDebugLeaderUser('u-leader')).toBe(true);
    expect(canCreateDebugBooking('u-leader')).toBe(true);
    // 关键拆分：不得回流共用白名单，否则直播/妆造也对他们放行
    expect(canCreateBooking('u-leader')).toBe(false);
  });

  it('运营/管理员 → 两个口径都放行（不回归）', () => {
    seedStaffRoster([
      { userId: 'u-op', name: '运营甲', roles: [{ role: 'operator' }] },
    ]);
    expect(canCreateDebugBooking('u-op')).toBe(true);
    process.env.ADMIN_USER_IDS = 'u-admin';
    expect(canCreateDebugBooking('u-admin')).toBe(true);
  });

  it('妆造师/调试师/未登记 → 两个口径都拒绝（fail-closed）', () => {
    seedStaffRoster([
      { userId: 'u-artist', name: '妆造师', roles: [{ role: 'makeup_artist' }] },
      { userId: 'u-tech', name: '调试师', roles: [{ role: 'debug_technician' }] },
    ]);
    expect(canCreateDebugBooking('u-artist')).toBe(false);
    expect(canCreateDebugBooking('u-tech')).toBe(false);
    expect(canCreateDebugBooking('u-stranger')).toBe(false);
    expect(canCreateDebugBooking(undefined)).toBe(false);
  });
});
