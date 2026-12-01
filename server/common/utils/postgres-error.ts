/**
 * 沿 cause 链提取 PostgreSQL SQLSTATE（最多 4 层）。
 *
 * Drizzle 把 PG 原始错误包在 `error.cause` 里，顶层 message 只有
 * "Failed query: ..."——直接读顶层 `code` 或 `message.includes('duplicate key')`
 * 都会漏（仓库先例：insertAttendanceLogIfAbsent 曾踩过后者）。
 * 提取 SQLSTATE 一律走本函数，禁止 message 匹配。
 */
export function extractPostgresErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string') return code;
    current = cause;
  }
  return undefined;
}
