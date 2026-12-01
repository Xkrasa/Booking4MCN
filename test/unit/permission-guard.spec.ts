import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PERMISSION_METADATA_KEY,
  PermissionGuard,
  RequirePermission,
} from '@server/common/guards/permission.guard';
import { seedDefaultStaffRoster, seedStaffRoster } from './support/staff-roster';

/**
 * 声明式权限守卫。
 *
 * 场景来源：排班读接口此前只挂 `@NeedLogin()`，线上调试组长（权限矩阵里明确没有
 * `schedule.read`）直调即可读到整周占用、评分与流水。这里钉住三件事：
 * 拒绝/放行由权限矩阵决定、缺上下文是 401、名册未就绪一律拒绝（fail-closed）。
 *
 * 端点真实接线由 `admin-schedule-http-permission.spec.ts` 通过 Nest HTTP 验收；
 * 本文件只测守卫本体与组合装饰器，不再承担控制器接线的替代锚。
 */

function makeContext(userContext?: { userId?: string; userName?: string }): ExecutionContext {
  return {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({
      getRequest: () => ({ userContext }),
    }),
  } as unknown as ExecutionContext;
}

function makeGuard(required?: 'schedule.read'): PermissionGuard {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(required),
  } as unknown as Reflector;
  return new PermissionGuard(reflector);
}

describe('PermissionGuard', () => {
  afterEach(() => {
    seedDefaultStaffRoster();
    delete process.env.ADMIN_USER_IDS;
  });

  it('端点没有声明权限时不设门槛', () => {
    expect(makeGuard(undefined).canActivate(makeContext({ userId: 'u-any' }))).toBe(true);
  });

  it('缺少登录上下文 → 401', () => {
    expect(() => makeGuard('schedule.read').canActivate(makeContext(undefined))).toThrow(
      UnauthorizedException,
    );
  });

  it('线上调试组长（无 schedule.read）→ 403', () => {
    seedStaffRoster([
      { userId: 'u-leader', name: '组长', roles: [{ role: 'debug_leader' }] },
    ]);
    expect(() =>
      makeGuard('schedule.read').canActivate(makeContext({ userId: 'u-leader' })),
    ).toThrow(ForbiddenException);
  });

  it('运营/负责人/妆造师/调试师/管理员 → 放行', () => {
    seedStaffRoster([
      { userId: 'u-op', name: '运营甲', roles: [{ role: 'operator' }] },
      { userId: 'u-viewer', name: '负责人', roles: [{ role: 'branch_viewer' }] },
      { userId: 'u-team', name: '组长', roles: [{ role: 'team_leader' }] },
      { userId: 'u-artist', name: '妆造师', roles: [{ role: 'makeup_artist' }] },
      { userId: 'u-tech', name: '调试师', roles: [{ role: 'debug_technician' }] },
    ]);
    process.env.ADMIN_USER_IDS = 'u-admin';

    for (const userId of ['u-op', 'u-viewer', 'u-team', 'u-artist', 'u-tech', 'u-admin']) {
      expect(
        makeGuard('schedule.read').canActivate(makeContext({ userId })),
      ).toBe(true);
    }
  });

  it('名册快照未就绪 → 拒绝（fail-closed）', () => {
    seedStaffRoster([]);
    expect(() =>
      makeGuard('schedule.read').canActivate(makeContext({ userId: 'u-stranger' })),
    ).toThrow(ForbiddenException);
  });
});

describe('RequirePermission — 组合装饰器', () => {
  it('同时写入权限元数据并挂上守卫（避免只加元数据、忘记挂守卫）', () => {
    class ProbeController {
      @RequirePermission('schedule.read')
      handler() {
        return null;
      }
    }

    const handler = ProbeController.prototype.handler;
    expect(Reflect.getMetadata(PERMISSION_METADATA_KEY, handler)).toBe('schedule.read');
    expect(Reflect.getMetadata('__guards__', handler)).toContain(PermissionGuard);
  });
});
