import { Controller, Get, Render, Req } from '@nestjs/common';
import type { Request } from 'express';

/**
 * 序列化内嵌进 HTML `<script type="application/json">` 的平台上下文，
 * 转义可能闭合标签或破坏 JS 行终止符的字符，防止 Cookie/头部注入触发 XSS。
 */
export function serializePlatformData(data: unknown): string {
  return (JSON.stringify(data ?? {}) ?? '{}')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

@Controller()
export class ViewController {

  @Get(['/', '*'])
  @Render('index')
  async render(@Req() req: Request): Promise<{ __platform__: string }>  {
    // you can add custom render params here
    const platformData = req.__platform_data__ ?? {};
    return {
      // don't delete this line, it's used by client to get platform info
      __platform__: serializePlatformData(platformData),
    };
  }
}
