import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ModuleRef } from '@nestjs/core';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import helmet from 'helmet';
import { UserContextMiddleware } from './auth';
import { parseRuntimeConfig } from './runtime-config';

export interface ConfigureAppOptions {
  disableSwagger?: boolean;
}

/** 开源版标准 NestExpressApplication 启动配置 */
export async function configureApp(
  app: NestExpressApplication,
  _options?: ConfigureAppOptions,
): Promise<void> {
  const logger = new Logger('ConfigureApp');

  const config = parseRuntimeConfig();
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
  }));
  app.enableCors({
    origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
    credentials: true,
  });

  // 挂载统一用户上下文解析中间件
  const userContext = new UserContextMiddleware(app.get(ModuleRef));
  app.use(userContext.use.bind(userContext));

  // 业务图片通过带鉴权的 /api/files/:name 下载，不再匿名暴露目录。
  const uploadDir = resolve(process.cwd(), config.uploadDir);
  if (!existsSync(uploadDir)) {
    mkdirSync(uploadDir, { recursive: true });
  }

  const clientDistDir = resolve(process.cwd(), 'dist/client');
  if (existsSync(clientDistDir)) {
    app.useStaticAssets(clientDistDir, { index: false });
  }

  logger.log('私有上传存储与前端静态资源已就绪');
}
