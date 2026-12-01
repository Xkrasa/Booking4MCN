import { sql, type SQL } from 'drizzle-orm';

/**
 * 主播匹配条件（封禁校验/违约聚合共用）：
 * sphId 精确匹配，同时兼容历史存量中 sph_id 为 NULL、仅存 nickname 的记录。
 * 列名由调用方传入（可含表别名前缀，如 'mb.associated_sph_id'），均为代码内字面量。
 */
export function streamerMatchCondition(
  sphColumn: string,
  nicknameColumn: string,
  sphId: string,
  nickname: string,
): SQL {
  if (sphId && nickname) {
    return sql`(${sql.raw(sphColumn)} = ${sphId} OR ((${sql.raw(
      sphColumn,
    )} IS NULL OR ${sql.raw(sphColumn)} = '') AND ${sql.raw(nicknameColumn)} = ${nickname}))`;
  }
  if (sphId) {
    return sql`${sql.raw(sphColumn)} = ${sphId}`;
  }
  return sql`${sql.raw(nicknameColumn)} = ${nickname}`;
}
