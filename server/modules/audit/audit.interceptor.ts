import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { AuditService } from './audit.service';
import { AuditAction } from './audit.types';
import { redact } from '@server/common/redaction';

/**
 * 审计拦截器：自动记录写操作（PATCH/DELETE）的变更。
 * 从请求 URL 提取 bookingId（直播 `/api/admin/schedule/:id`、妆造
 * `/api/admin/makeup-bookings/:id`——票 06：原正则只匹配直播域 URL，
 * 妆造强删的审计行 booking_id 落空串，按预约回查审计的链路断掉），
 * 从请求体提取 afterState（票 18-2：DELETE 无请求体，强删的 reason 走
 * query 参数，一并并入），调用 AuditService.record。
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly auditService: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    const method: string = req?.method ?? '';
    const url: string = req?.url ?? '';

    // 仅记录写操作
    if (method !== 'PATCH' && method !== 'DELETE') {
      return next.handle();
    }

    // 从 URL 提取 bookingId（两个强删/强改入口的 URL 形态都认）
    const match =
      url.match(/\/api\/admin\/schedule\/([^/?]+)/) ??
      url.match(/\/api\/admin\/makeup-bookings\/([^/?]+)/);
    const bookingId = match?.[1] ?? '';

    const action: AuditAction = method === 'DELETE' ? 'booking.delete' : 'booking.update';
    // body 与 query 一并并入 afterState：DELETE 无请求体（强删 reason 走 query）；
    // PATCH 的 query 同样留痕——审计强度对两种写操作一致（code review 披露点）
    const body = (req?.body ?? {}) as Record<string, unknown>;
    const query = (req?.query ?? {}) as Record<string, unknown>;
    const afterState =
      Object.keys(body).length + Object.keys(query).length > 0
        ? redact({ ...body, ...query })
        : undefined;
    const actorId = req?.userContext?.userId ?? 'unknown';
    const actorName = req?.userContext?.userName ?? undefined;

    return next.handle().pipe(
      tap(() => {
        // 与 GlobalExceptionFilter 的 fire-and-forget 口径一致：审计失败绝不影响响应
        void this.auditService.record({
          bookingId,
          actorId: String(actorId),
          actorName: actorName ? String(actorName) : undefined,
          action,
          afterState,
        }).catch(() => undefined);
      }),
    );
  }
}
