import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import {
  configureApp,
  DRIZZLE_DATABASE,
  parseRuntimeConfig,
} from '@server/platform';
import { sql } from 'drizzle-orm';
import { join } from 'path';
import { readFile } from 'node:fs/promises';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';

async function bootstrap() {
  const config = parseRuntimeConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    abortOnError: process.env.NODE_ENV !== 'development',
  });
  await configureApp(app, {
    disableSwagger: true,
  });
  const logger = new Logger('Bootstrap');
  if (process.env.NODE_ENV === 'production' && !config.cookieSecure) {
    logger.warn(
      '当前已启用 ALLOW_INSECURE_HTTP_COOKIE=true：会话 Cookie 未设置 Secure 标记，仅限受信任局域网/本机纯 HTTP 试用，切勿用于公网生产环境。',
    );
  }
  const host = process.env.SERVER_HOST || '0.0.0.0';
  const port = config.port;

  // 开启优雅停机：收到 SIGTERM/SIGINT 后停止接收新请求，
  // 等待进行中的请求/事务完成后再关闭（默认 30s 超时）
  app.enableShutdownHooks();

  // 健康检查探针（K8s / 容器编排标准约定）
  // 使用原生 HTTP adapter 注册，不走全局路由前缀，保证探针路径固定
  const httpAdapter = app.getHttpAdapter();
  // /healthz 存活探针：进程存活即返回 200（不依赖任何外部资源）
  httpAdapter.get('/healthz', (_req: unknown, res: { status: (c: number) => { json: (b: object) => void } }) => {
    res.status(200).json({ status: 'ok' });
  });
  // /ready 就绪探针：数据库可达才返回 200，否则 503 触发流量摘除
  httpAdapter.get('/ready', async (_req: unknown, res: { status: (c: number) => { json: (b: object) => void } }) => {
    try {
      const db = app.get(DRIZZLE_DATABASE) as {
        execute: (q: ReturnType<typeof sql>) => Promise<unknown>;
      };
      await db.execute(sql`SELECT 1`);
      res.status(200).json({ status: 'ready' });
    } catch (e) {
      logger.error(
        `就绪探针检查数据库失败`,
        e instanceof Error ? e.message : e,
      );
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // 注册视图引擎, 渲染 client 目录下的 html 文件
  app.setBaseViewsDir(join(process.cwd(), 'dist/client'));
  app.setViewEngine('html');
  // 客户端入口是静态 HTML，不需要运行时模板依赖。
  app.engine('html', async (path, _options, callback) => {
    try {
      callback(null, await readFile(path, 'utf8'));
    } catch (error) {
      callback(error as Error, '');
    }
  });

  await app.listen(port, host);
  logger.log(`Server running on ${host}:${port}`);
  logger.log(`API endpoints ready at http://${host}:${port}/api`);
}

bootstrap().catch((err) => {
  // 启动失败显式退出并留下可读原因：未处理 rejection 只有噪声栈，编排层无法感知失败
  new Logger('Bootstrap').error(
    '应用启动失败，进程退出',
    err instanceof Error ? err.stack : err,
  );
  process.exit(1);
});
