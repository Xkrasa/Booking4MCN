import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';
import { resolveAdminUserIds } from '@server/common/admin-ids';

/**
 * 管理员守卫（严格 Fail-Closed 安全模式）：
 * 1. 从 req.userContext 获取飞书全局唯一不可篡改的 userId；
 * 2. 校验 userId 是否属于 ADMIN_USER_IDS 环境变量或内置白名单；
 * 3. 严禁 Fail-Open 旁路，任何未授权或配置异常均直接抛出 ForbiddenException。
 */
@Injectable()
export class AdminGuard implements CanActivate {
  private readonly logger = new Logger(AdminGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const userId = req.userContext?.userId?.trim() ?? '';
    const userName = req.userContext?.userName?.trim() ?? '';

    if (!userId) {
      throw new UnauthorizedException('用户未登录或用户上下文缺失');
    }

    const allowIds = resolveAdminUserIds();

    if (allowIds.length === 0) {
      this.logger.error('CRITICAL: 管理员白名单配置为空，管理端已严格锁定');
      throw new ForbiddenException('系统管理员白名单未配置，禁止访问');
    }

    if (allowIds.includes(userId)) {
      return true;
    }

    this.logger.warn(`用户 [${userName || userId}] 尝试访问管理员受限接口，已拒绝`);
    throw new ForbiddenException('无管理员权限');
  }
}

