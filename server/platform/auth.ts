import {
  Injectable,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
  type NestMiddleware,
} from '@nestjs/common';
import { Reflector, ModuleRef } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { verifyJwt } from './jwt.util';

export const NEED_LOGIN_KEY = 'need_login';
export const AUTH_COOKIE_NAME = 'mcn_session';

/** 标记路由需要登录态（由全局 JwtAuthGuard 校验） */
export const NeedLogin = () => SetMetadata(NEED_LOGIN_KEY, true);

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

/**
 * 统一用户上下文中间件：
 * 解析 `Authorization: Bearer <jwt>` 或 Cookie `mcn_session`。
 */
@Injectable()
export class UserContextMiddleware implements NestMiddleware {
  constructor(private readonly moduleRef?: ModuleRef) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    const authHeader = req.headers.authorization;
    let token: string | undefined;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else {
      const cookies = parseCookieHeader(req.headers.cookie);
      token = cookies[AUTH_COOKIE_NAME];
    }

    if (token) {
      const payload = verifyJwt(token);
      if (payload?.sub) {
        const accept = async () => {
          try {
            if (this.moduleRef) {
              const { AccountService } = await import('@server/modules/auth/account.service');
              const accounts = this.moduleRef.get(AccountService, { strict: false });
              const account = await accounts.findActiveBySession(payload.sub, payload.sv);
              if (!account) return;
              req.userContext = { userId: account.userId, userName: account.displayName, email: account.email ?? undefined };
            } else {
              req.userContext = { userId: payload.sub, userName: payload.name ?? '', email: payload.email };
            }
          } catch {
            // 会话状态不可确认时保持未登录，避免鉴权 fail-open。
          } finally {
            next();
          }
        };
        void accept();
        return;
      }
    }

    next();
  }
}

/** 登录鉴权守卫：检查 @NeedLogin() 元数据，未登录返回 401 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const needLogin = this.reflector.getAllAndOverride<boolean>(NEED_LOGIN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!needLogin) return true;

    const req = context.switchToHttp().getRequest<Request>();
    if (!req?.userContext?.userId) {
      throw new UnauthorizedException('请先登录');
    }
    return true;
  }
}
