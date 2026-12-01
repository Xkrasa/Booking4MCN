import { ExceptionFilter, Catch, ArgumentsHost, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { BusinessException } from '../interfaces/exception.interface';
import { HTTP_STATUS_TO_RESPONSE_CODE_MAP, ResponseCode } from '../constants/api_response_code';
import { ApiErrorResponse } from '../interfaces/api_response.interface';
import { ErrorDigestService } from '@server/modules/error-digest/error-digest.service';
import { extractPostgresErrorCode } from '../utils/postgres-error';
import { normalizeErrorRoute, redactText } from '../redaction';

/**
 * 页面兜底渲染失败是否属于「预览/构建期噪声」。
 *
 * `ViewController` 的 `@Get(['/', '*'])` + `@Render('index')` 会在前端产物未落盘时
 * 抛 `Failed to lookup view "index"`；这是构建窗口内的主页请求，不是业务接口异常，
 * 写进 runtime_error_log 只会让每日错误日报被噪声占满（2026-11-06 大屏页 4 次即此）。
 * `/api` 路径仍照常上报，避免把真实接口问题一并吞掉。
 */
function isTemplateViewFallbackNoise(exception: unknown, url: string): boolean {
  if (!(exception instanceof Error)) return false;
  if (!exception.message.includes('Failed to lookup view')) return false;
  return !url.startsWith('/api');
}

// 全局异常过滤器，用于捕获所有未处理的异常
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('GlobalExceptionFilter');

  constructor(private readonly errorDigestService: ErrorDigestService) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
     
    // 如果响应头已发送，则不处理
    if (response.headersSent) {
      return;
    }

    let errorResponse: Omit<ApiErrorResponse, 'httpStatus'>;
    let httpStatus: HttpStatus;
    const request = ctx.getRequest<Request>();
    const safeMethod = request.method.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8);
    const safePath = normalizeErrorRoute(request.url);

    if (exception instanceof BusinessException) {
      // 业务异常
      httpStatus = exception.httpStatus;
      errorResponse = {
        error: {
          code: exception.code,
          message: exception.message,
          details: exception.details,
          fieldErrors: exception.fieldErrors,
          timestamp: Date.now(),
        },
      };
    } else if (exception instanceof HttpException) {
      // HTTP异常
      httpStatus = exception.getStatus() as HttpStatus;
      const exceptionResponse = exception.getResponse();

      errorResponse = {
        error: {
          code: HTTP_STATUS_TO_RESPONSE_CODE_MAP[httpStatus],
          message: typeof exceptionResponse === 'string' ? exceptionResponse : exception.message,
          details: typeof exceptionResponse === 'object' ? JSON.stringify(exceptionResponse) : undefined,
          timestamp: Date.now(),
        },
      };
    } else if (extractPostgresErrorCode(exception) === '22P02') {
      // Postgres invalid_text_representation：路径/查询参数与列类型不匹配（最常见是非法 UUID）
      // 与「合法 UUID 但记录不存在」走同一条 not-found 语义，避免 500 噪声。
      // 经 cause 链提取：Drizzle 把 PG 原始错误包在 error.cause 里，顶层只有 "Failed query"
      httpStatus = HttpStatus.NOT_FOUND;
      errorResponse = {
        error: {
          code: ResponseCode.NOT_FOUND,
          message: '资源不存在',
          timestamp: Date.now(),
        },
      };
    } else if (extractPostgresErrorCode(exception) === '23505') {
      // Postgres unique_violation：条件唯一索引兜底（同档位重复活跃预约）等。
      // 各接缝已有应用层占位拒绝文案，本分支只兜绕过应用层判定直达数据库的极端路径，
      // 用通用冲突文案，不复述接缝文案。
      httpStatus = HttpStatus.CONFLICT;
      errorResponse = {
        error: {
          code: ResponseCode.CONFLICT,
          message: '操作冲突，请刷新后重试',
          timestamp: Date.now(),
        },
      };
    } else {
      // 未知异常：详细信息仅记录服务端日志，不返回给客户端
      httpStatus = HttpStatus.INTERNAL_SERVER_ERROR;
      errorResponse = {
        error: {
          code: ResponseCode.INTERNAL_ERROR,
          message: '服务器内部错误',
          timestamp: Date.now(),
        },
      };
      const stack = exception instanceof Error ? exception.stack ?? String(exception) : String(exception);
      this.logger.error(redactText(stack));
      const request = ctx.getRequest<Request>();
      if (isTemplateViewFallbackNoise(exception, request.url)) {
        this.logger.warn(
          `页面模板兜底渲染失败，跳过错误上报：${request.method} ${normalizeErrorRoute(request.url)}`,
        );
      } else {
        // 落库供每日错误日报聚合（fire-and-forget，失败不影响响应）
        void this.errorDigestService
          .recordHttpError({
            method: safeMethod,
            path: safePath,
            message: redactText(exception instanceof Error ? exception.message : String(exception)),
            stack: redactText(stack),
          })
          .catch(() => undefined);
      }
    }

    response.status(httpStatus).json(errorResponse);
  }
}
