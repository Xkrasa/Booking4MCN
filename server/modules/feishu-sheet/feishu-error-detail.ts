/**
 * 把飞书 OpenAPI 的失败原因转成可读文案。
 *
 * 为什么需要：`sendTextMessagesToUsers` 原本只记录 `error.message`，axios 对 4xx
 * 只会给出「Request failed with status code 400」，飞书返回的 `code` / `msg`
 * （例如 230001 invalid receive_id、99992361 open_id cross app）全部丢掉，
 * 排障时无法判断是收件人 ID 失效还是应用权限问题（2026-11-07 妆造提醒即如此）。
 */
/**
 * 外部错误进入日志前的最后边界：即使上游未来返回未经规范化的错误，
 * 这里也只保留数字错误码或 HTTP 状态，不输出收件人、正文和远端响应。
 */
export function summarizeFeishuFailures(
  failures: Array<{ error: string }>,
): string {
  const summaries = new Set<string>();
  for (const { error } of failures) {
    const code = error.match(/(?:\[code=|\bcode=)(\d+)\]?/i)?.[1]
      ?? error.match(/\b\d{5,}\b/)?.[0];
    const status = error.match(/(?:HTTP\s*|\[|status code\s*)(\d{3})\]?/i)?.[1];
    summaries.add(code ? `code=${code}` : status ? `HTTP ${status}` : '未知错误');
  }
  return [...summaries].join(', ');
}

export function describeFeishuFailure(error: unknown): string {
  const err = error as {
    message?: string;
    response?: { status?: number; data?: unknown };
  };
  const status = err?.response?.status;
  const data = err?.response?.data;
  const message = err?.message ?? String(error);

  if (data == null) return message.slice(0, 200);

  // 只保留 HTTP 状态与可枚举错误码；远端 msg、通知正文、收件人、请求参数和堆栈不得扩散到 Outbox/日报。
  const code = typeof data === 'object' && data !== null && 'code' in data
    ? (data as { code?: unknown }).code
    : undefined;
  const safeCode = typeof code === 'number' || (typeof code === 'string' && /^\d+$/.test(code))
    ? String(code)
    : undefined;
  return `飞书请求失败${status ? ` [HTTP ${status}]` : ''}${safeCode ? ` [code=${safeCode}]` : ''}`;
}
