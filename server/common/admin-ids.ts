import { parseCsvEnv } from './env-parse';

/**
 * 管理员 userId 白名单统一解析。
 *
 * 单一来源：读取环境变量 `ADMIN_USER_IDS`，
 * 供 AdminGuard 与业务 Service 内联校验共用，避免两处判定不一致
 * （历史问题：service 内联判定与 guard 口径不一，且 env 缺省时 fail-open）。
 */

/** 开源版不内置管理员，必须通过 ADMIN_USER_IDS 配置；仍然 fail-closed */
const DEFAULT_ADMIN_USER_IDS: string[] = [];

/** 解析 ADMIN_USER_IDS 环境变量，去重后返回 */
export function resolveAdminUserIds(): string[] {
  const envIds = parseCsvEnv(process.env.ADMIN_USER_IDS);
  return [...new Set([...DEFAULT_ADMIN_USER_IDS, ...envIds])];
}

/** 判断 userId 是否为管理员（与 AdminGuard 判定口径一致，fail-closed） */
export function isAdminUserId(userId: string | undefined | null): boolean {
  const id = (userId ?? '').trim();
  if (!id) return false;
  return resolveAdminUserIds().includes(id);
}

/**
 * 管理员在**飞书 OpenAPI 文本通道**上的 open_id（通过 `ADMIN_NOTIFY_OPEN_IDS` 环境变量配置，逗号分隔）。
 *
 * 这是给 outbox.enqueueText 用的收件人：需要管理员知情、但不属于某个具体运营的场景
 * （错误日报、以及「挤占已执行但通知不到运营」的人工兜底）。
 *
 * 注意：这是 open_id 体系，与上方 user_id 白名单是两套 ID，不可互换
 * （插件通道只认数字 id，OpenAPI 通道只认 open_id）。
 */
export const ADMIN_NOTIFY_OPEN_IDS: string[] = parseCsvEnv(
  process.env.ADMIN_NOTIFY_OPEN_IDS,
);

/** 错误日报收件人：与管理员通知同一来源，名字保留是为了不改 error-digest 的调用点 */
export const ERROR_DIGEST_RECEIVER_OPEN_IDS: string[] = ADMIN_NOTIFY_OPEN_IDS;
