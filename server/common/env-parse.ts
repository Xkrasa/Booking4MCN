import { Logger } from '@nestjs/common';

const logger = new Logger('EnvParse');

/** 解析逗号分隔的环境变量列表（去空白、去空项） */
export function parseCsvEnv(value?: string): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 解析 JSON 对象映射环境变量（如姓名 → open_id）；失败时告警并回退空映射 */
export function parseJsonStringMapEnv(value?: string): Record<string, string> {
  const raw = (value ?? '').trim();
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logger.warn('期望 JSON 对象，已回退为空映射');
      return {};
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') {
        result[k] = v;
      }
    }
    return result;
  } catch (err) {
    logger.warn(`JSON 解析失败，已回退为空映射: ${(err as Error).message}`);
    return {};
  }
}
