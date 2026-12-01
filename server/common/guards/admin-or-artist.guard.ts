import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';
import { isAdminUserId } from '@server/common/admin-ids';
import { resolveUserRoles } from '@server/common/roles';

/**
 * 管理员或妆造师守卫（用于妆造考勤录入与查询）
 *
 * ⚠️ 妆造师的判定必须走**角色**（`staff_role`，经名册快照），不能按登录姓名比名单：
 * 姓名可变可重名，而角色的绑定键是不可变的平台 userId。
 * 历史实现是 `isMakeupArtistName(userName)`，一次改名就会把人挡在门外（表现为无从解释的 403）。
 */
@Injectable()
export class AdminOrArtistGuard implements CanActivate {
  private readonly logger = new Logger(AdminOrArtistGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const userId = req.userContext?.userId?.trim() ?? '';
    const userName = req.userContext?.userName?.trim() ?? '';

    if (!userId) {
      throw new UnauthorizedException('用户未登录或用户上下文缺失');
    }

    const roles = resolveUserRoles(userId);
    if (isAdminUserId(userId) || roles.includes('makeup_artist')) {
      return true;
    }

    this.logger.warn(`用户 [${userName || userId}] 尝试访问考勤管理接口，已拒绝`);
    throw new ForbiddenException('仅管理员或妆造师可访问考勤管理接口');
  }
}
