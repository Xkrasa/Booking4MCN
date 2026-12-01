import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { resolveUserRoles } from '@server/common/roles';
import {
  USER_PERMISSIONS,
  type UserPermission,
} from '@shared/user-profile';

/**
 * 权限守卫（声明式）。
 *
 * 为什么不在每个控制器里手写 `if (!canXxx(userId)) throw`：写一次容易，**漏一次不会有
 * 任何症状**——读接口此前就只挂了登录校验，线上调试组长（无 `schedule.read`）直接请求
 * 仍能拿到整周排班、评分与流水。声明式的好处是"漏挂"可以被一条用例守住。
 *
 * 三条约束：
 * 1. **组合装饰器**：`@RequirePermission()` 同时写元数据并挂守卫，避免"只加元数据、
 *    忘记挂守卫"这种半套实现；
 * 2. **fail-closed**：名册快照未就绪 → 无角色 → 无权限 → 403，与 `AdminGuard` 同立场；
 * 3. 权限矩阵只有一份（`USER_PERMISSIONS`），守卫不自己维护角色→权限的映射。
 */
export const PERMISSION_METADATA_KEY = 'required_permission';

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<UserPermission | undefined>(
      PERMISSION_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );
    // 没有声明则不设门槛：登录与否由 `@NeedLogin()` 负责，两者互不替代
    if (!required) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const userId = request.userContext?.userId?.trim() ?? '';
    if (!userId) {
      throw new UnauthorizedException('用户未登录或用户上下文缺失');
    }

    const permissions = resolveUserRoles(userId).flatMap(
      (role) => USER_PERMISSIONS[role] ?? [],
    );
    if (!permissions.includes(required)) {
      throw new ForbiddenException('当前角色无权访问该功能');
    }
    return true;
  }
}

/** 声明端点所需权限；同时挂上守卫，避免只写元数据 */
export function RequirePermission(permission: UserPermission) {
  return applyDecorators(
    SetMetadata(PERMISSION_METADATA_KEY, permission),
    UseGuards(PermissionGuard),
  );
}
