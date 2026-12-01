/**
 * 集成用例的安全闸门（纯函数，可在普通单测里验证）。
 *
 * 背景：这些用例会 DELETE / TRUNCATE 真实表。连错库的代价不是"测试失败"，
 * 而是**真实数据被清空**。所以判定必须是 fail-closed：
 *
 * 1. 没有 `TEST_DATABASE_URL` → 跳过；
 * 2. 没有 `TEST_DB_ALLOW=true` → 跳过（显式许可，避免 CI 上"顺手"连到业务库）；
 * 3. 库名命中共享/生产库名单 → **拒绝执行并说明原因**（不是跳过，要让人看见）。
 */

export type IntegrationGate =
  | { enabled: true; url: string }
  | { enabled: false; reason: string; refused?: boolean };

export interface IntegrationEnv {
  TEST_DATABASE_URL?: string;
  TEST_DB_ALLOW?: string;
}

/** 共享库/生产库名单：库名完全相等即拒绝（大小写不敏感） */
const FORBIDDEN_DB_NAMES = new Set([
  'dev',
  'development',
  'online',
  'prod',
  'production',
  'main',
  'master',
]);

/**
 * 从 postgres URL 里取库名；无法解析时返回空串（由调用方按"未知库"拒绝）。
 *
 * 用 URL 解析而不是 `lastIndexOf('/')`：后者会把 `postgres://u:p@host:5432`
 * 里的 `//` 当成路径分隔符，返回 `u:p@host:5432` 这种"看起来有库名"的垃圾，
 * 于是未知库被当成合法测试库放行——闸门形同虚设。
 */
export function extractDatabaseName(url: string): string {
  try {
    const parsed = new URL(url);
    return decodeURIComponent(parsed.pathname.replace(/^\//, '')).trim();
  } catch {
    return '';
  }
}

export function evaluateIntegrationGate(env: IntegrationEnv): IntegrationGate {
  const url = (env.TEST_DATABASE_URL ?? '').trim();
  if (!url) {
    return { enabled: false, reason: '未设置 TEST_DATABASE_URL，跳过集成用例' };
  }

  if ((env.TEST_DB_ALLOW ?? '').trim().toLowerCase() !== 'true') {
    return {
      enabled: false,
      reason: '未设置 TEST_DB_ALLOW=true：集成用例会清表，必须显式许可才执行',
    };
  }

  const dbName = extractDatabaseName(url).toLowerCase();
  if (FORBIDDEN_DB_NAMES.has(dbName)) {
    return {
      enabled: false,
      refused: true,
      reason: `TEST_DATABASE_URL 指向共享/生产库（${dbName}），拒绝执行`,
    };
  }

  if (!dbName) {
    return {
      enabled: false,
      refused: true,
      reason: 'TEST_DATABASE_URL 无法解析出库名，按未知库拒绝执行',
    };
  }

  return { enabled: true, url };
}
