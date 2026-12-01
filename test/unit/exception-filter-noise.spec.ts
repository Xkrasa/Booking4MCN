import type { ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { GlobalExceptionFilter } from '@server/common/filters/exception.filter';
import { fake } from '../helpers/test-doubles';

/**
 * 页面兜底渲染失败的日报去噪。
 *
 * `ViewController` 的 `@Get(['/', '*'])` + `@Render('index')` 在前端产物未落盘时
 * 抛 `Failed to lookup view "index"`，这是预览/构建窗口的主页请求而非业务异常
 * （2026-11-06 大屏页 4 次即此）。噪声不得写 runtime_error_log，但 `/api` 路径的
 * 同类异常与其它未知异常必须照常上报。
 */

interface Captured {
  status: number;
  body: unknown;
}

function makeHost(url: string, method = 'GET') {
  const captured: Captured = { status: 0, body: undefined };
  const response = {
    headersSent: false,
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
      return this;
    },
  } as unknown as Response;
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method, url }),
    }),
  } as unknown as ArgumentsHost;
  return { host, captured };
}

function makeFilter() {
  const errorDigest = { recordHttpError: jest.fn(async () => undefined) };
  const filter = new GlobalExceptionFilter(
    fake<ConstructorParameters<typeof GlobalExceptionFilter>[0]>(errorDigest),
  );
  return { filter, errorDigest };
}

const VIEW_MISSING = new Error(
  'Failed to lookup view "index" in views directory "/home/gem/workspace/code/dist/client"',
);

describe('GlobalExceptionFilter 模板兜底噪声过滤', () => {
  it('页面路径的模板缺失 → 500 但不写 runtime_error_log', () => {
    const { filter, errorDigest } = makeFilter();
    const { host, captured } = makeHost('/app/<your-app-id>/live-wall');

    filter.catch(VIEW_MISSING, host);

    expect(captured.status).toBe(500);
    expect(errorDigest.recordHttpError).not.toHaveBeenCalled();
  });

  it('/api 路径的同类异常 → 仍照常上报（不吞真实接口问题）', () => {
    const { filter, errorDigest } = makeFilter();
    const { host } = makeHost('/api/live-wall');

    filter.catch(VIEW_MISSING, host);

    expect(errorDigest.recordHttpError).toHaveBeenCalledTimes(1);
  });

  it('页面路径的其它未知异常 → 仍照常上报', () => {
    const { filter, errorDigest } = makeFilter();
    const { host } = makeHost('/app/<your-app-id>/live-wall');

    filter.catch(new Error('boom'), host);

    expect(errorDigest.recordHttpError).toHaveBeenCalledTimes(1);
  });
});
