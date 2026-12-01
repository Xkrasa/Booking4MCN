const SENSITIVE_KEY = /(?:password|secret|token|authorization|cookie|credential|open_?id|email|phone|payload)/i;

export function redactText(value: string): string {
  return value
    .replace(/([?&](?:password|secret|token|authorization|cookie|code|key|open_?id|email)=)[^&#\s]*/gi, '$1[REDACTED]')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/((?:password|secret|token|authorization|cookie|open_?id|email)\s*[:=]\s*)[^\s,;}"']+/gi, '$1[REDACTED]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(/\bou_[A-Za-z0-9_-]+\b/g, '[REDACTED_OPEN_ID]')
    .slice(0, 4000);
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[TRUNCATED]';
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redact(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 100).map(([key, item]) => [key, SENSITIVE_KEY.test(key) ? '[REDACTED]' : redact(item, depth + 1)]));
  }
  return value;
}

/** 错误聚合只保留规范化路由，不保留查询串或动态 ID。 */
export function normalizeErrorRoute(url: string): string {
  const path = url.split('?')[0];
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id')
    .replace(/\b\d{5,}\b/g, ':id')
    .slice(0, 300);
}
