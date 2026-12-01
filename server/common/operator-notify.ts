import { parseJsonStringMapEnv } from './env-parse';

/**
 * 运营通知名单（唯一来源）：姓名 → 自建应用视角 open_id。
 *
 * 当前通过环境变量 `OPERATOR_OPEN_ID_MAP_JSON` 注入（JSON 对象），
 * Phase 3 将改为直接从名册 `staff.open_id` 读取。
 */
export const OPERATOR_OPEN_ID_MAP: Record<string, string> =
  parseJsonStringMapEnv(process.env.OPERATOR_OPEN_ID_MAP_JSON);

export const OPERATOR_LIST: Array<{ name: string; openId: string }> =
  Object.entries(OPERATOR_OPEN_ID_MAP).map(([name, openId]) => ({ name, openId }));

/** 数仓/预约运营名可能带编号后缀（如「运营甲0040」）：剥离尾部数字后精确比对 */
export function resolveOperatorOpenId(name: string): string | undefined {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return undefined;
  if (OPERATOR_OPEN_ID_MAP[trimmed]) return OPERATOR_OPEN_ID_MAP[trimmed];
  return OPERATOR_OPEN_ID_MAP[trimmed.replace(/\d+$/u, '')];
}
