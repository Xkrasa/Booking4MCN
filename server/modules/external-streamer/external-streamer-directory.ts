import type { WarehouseDeps } from './external-streamer-rank';
import { escapeLikeKeyword } from './warehouse-gateway';

export interface ExternalStreamerItem {
  nickname: string;
  sphId: string;
}

export interface OperatorGroupCacheState {
  cache: Map<string, { value: string; expireAt: number }>;
  sweptDate: string;
}

/**
 * 从主播列表来源表（live_daily_stats 按日明细表）按 platform_code
 * 去重取主播，昵称取该主播最新一条记录的 nick_name。
 * 数据源是「日粒度明细」，同主播每天多行、跨天多行，必须 GROUP BY 去重。
 *
 * 同名多账号：数仓存在「同一昵称两个 platform_code、其中一个从不有效开播」的脏数据，
 * 绑到死号上的预约考勤恒为 0。因此同名账号里只要有
 * 近 90 天有效开播的账号，就剔除完全没开播过的那个；两号都在开播时都保留。
 */
async function queryStreamers(
  deps: WarehouseDeps,
  whereSql: string,
  params: Array<string | number>,
  limit?: number,
): Promise<Array<Record<string, unknown>>> {
  if (!deps.pool) return [];
  const c = deps.config;
  const limitSql = limit ? ` LIMIT ${limit}` : '';
  const rows = await deps.query(
    `SELECT x.sph_id AS sph_id, x.nickname AS nickname
     FROM (
       SELECT u.sph_id, u.nickname, u.last_valid_live,
              COUNT(CASE WHEN u.last_valid_live IS NOT NULL THEN 1 END)
                OVER (PARTITION BY u.nickname) AS active_cnt
       FROM (
         SELECT a.sph_id, a.nickname, a.last_day, a.last_valid_live,
                ROW_NUMBER() OVER (
                  PARTITION BY a.sph_id ORDER BY a.last_day DESC
                ) AS rn_code
         FROM (
           SELECT \`${c.streamerListSphIdField}\` AS sph_id,
                  \`${c.streamerListNicknameField}\` AS nickname,
                  MAX(\`${c.liveTimeField}\`) AS last_day,
                  MAX(CASE WHEN \`${c.liveEffectField}\` = '有效开播'
                            AND \`${c.liveDurationField}\` > 0
                            AND \`${c.liveTimeField}\` >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
                           THEN \`${c.liveTimeField}\` END) AS last_valid_live
           FROM \`${c.streamerListTable}\`
           WHERE ${whereSql}
           GROUP BY \`${c.streamerListSphIdField}\`, \`${c.streamerListNicknameField}\`
         ) a
       ) u
       WHERE u.rn_code = 1
     ) x
     WHERE x.last_valid_live IS NOT NULL OR x.active_cnt = 0
     ORDER BY x.nickname ASC${limitSql}`,
    params,
  );
  return rows as Array<Record<string, unknown>>;
}

/** 根据运营姓名查询其名下合作中的主播（支持全量白名单搜索与前缀降级） */
export async function fetchStreamersByOperator(
  deps: WarehouseDeps,
  operatorName: string,
  keyword?: string,
): Promise<{ items: ExternalStreamerItem[]; hasAllAccess: boolean }> {
  if (!deps.pool) return { items: [], hasAllAccess: false };
  const name = (operatorName ?? '').trim();
  if (!name) return { items: [], hasAllAccess: false };
  const kw = (keyword ?? '').trim();

  const c = deps.config;
  // 全量权限白名单（环境变量，逗号分隔）
  const allAccessNames = (process.env.ALL_ACCESS_STREAMER_NAMES ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);
  const hasAllAccess = allAccessNames.includes(name);

  try {
    let rows: Array<Record<string, unknown>>;
    if (hasAllAccess) {
      // 全量权限：搜索模式。无关键字 → 空；有关键字 → 昵称模糊匹配限 50 条
      if (!kw) {
        rows = [];
        deps.logger.log(`运营「${name}」为全量权限，搜索模式下等待输入关键字`);
      } else {
        const likeKw = `%${escapeLikeKeyword(kw)}%`;
        rows = await queryStreamers(
          deps,
          `\`${c.streamerListNicknameField}\` LIKE ?`,
          [likeKw],
          50,
        );
        deps.logger.log(`运营「${name}」搜索「${kw}」命中 ${rows.length} 条`);
      }
    } else {
      // 先精确匹配运营名
      rows = await queryStreamers(
        deps,
        `\`${c.streamerListOperatorField}\` = ?`,
        [name],
      );
      // 精确匹配不到 → 前缀匹配（兼容编号后缀）
      if (rows.length === 0) {
        rows = await queryStreamers(
          deps,
          `\`${c.streamerListOperatorField}\` LIKE ?`,
          [`${escapeLikeKeyword(name)}%`],
        );
      }
    }
    const list = rows
      .map((r) => ({
        nickname: r.nickname != null ? String(r.nickname).trim() : '',
        sphId: r.sph_id != null ? String(r.sph_id).trim() : '',
      }))
      .filter((s) => s.nickname && s.sphId);
    deps.logger.log(`运营「${name}」名下合作中主播 ${list.length} 人`);
    return { items: list, hasAllAccess };
  } catch (e) {
    deps.logger.error(
      `查询外部主播失败：${e instanceof Error ? e.message : String(e)}`,
    );
    return { items: [], hasAllAccess: false };
  }
}

/**
 * 按运营组拉取主播：数仓组名（`group_department_name`）形如「组长甲组」，
 * 用组长姓名做包含匹配，取该组全部主播。
 * `available=false` 表示查询不可用（未配置/连接失败/超时）；查询成功但组内无人仍为 `available=true`。
 */
export async function fetchStreamersByGroup(
  deps: WarehouseDeps,
  groupLeaderName: string,
  keyword?: string,
): Promise<{ items: ExternalStreamerItem[]; available: boolean }> {
  if (!deps.pool) return { items: [], available: false };
  const leader = (groupLeaderName ?? '').trim();
  if (!leader) return { items: [], available: false };
  const kw = (keyword ?? '').trim();
  const c = deps.config;

  try {
    const conds = [`\`${c.streamerListGroupField}\` LIKE ?`];
    const params: string[] = [`%${escapeLikeKeyword(leader)}%`];
    if (kw) {
      const likeKw = `%${escapeLikeKeyword(kw)}%`;
      conds.push(
        `(\`${c.streamerListNicknameField}\` LIKE ? OR \`${c.streamerListSphIdField}\` LIKE ?)`,
      );
      params.push(likeKw, likeKw);
    }
    // 组内主播可能较多：上限 200 与本地评分表列表同量级，超出靠关键词缩小
    const rows = await queryStreamers(deps, conds.join(' AND '), params, 200);
    const items = rows
      .map((r) => ({
        nickname: r.nickname != null ? String(r.nickname).trim() : '',
        sphId: r.sph_id != null ? String(r.sph_id).trim() : '',
      }))
      .filter((s) => s.nickname && s.sphId);
    deps.logger.log(`组长「${leader}」组内主播 ${items.length} 人`);
    return { items, available: true };
  } catch (e) {
    deps.logger.error(
      `按运营组查询主播失败：${e instanceof Error ? e.message : String(e)}`,
    );
    return { items: [], available: false };
  }
}

/**
 * 批量查询主播所属运营组（group_department_name），带 10 分钟缓存与按日过期条目清扫。
 * 按 platform_code 去重，取最新一条记录的 group_department_name。
 */
export async function fetchOperatorGroupMap(
  deps: WarehouseDeps,
  cacheState: OperatorGroupCacheState,
  sphIds: string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const now = Date.now();
  const today = deps.today();
  // 按日清扫过期条目：防止离职/停播主播永久驻留 operatorGroupCache 造成慢性内存增长
  if (today > cacheState.sweptDate) {
    cacheState.sweptDate = today;
    for (const [key, entry] of cacheState.cache) {
      if (entry.expireAt <= now) cacheState.cache.delete(key);
    }
  }

  const missedSphIds: string[] = [];
  for (const sphId of new Set(sphIds)) {
    const cached = cacheState.cache.get(sphId);
    if (cached && cached.expireAt > now) {
      result.set(sphId, cached.value);
    } else {
      cacheState.cache.delete(sphId);
      missedSphIds.push(sphId);
    }
  }
  if (missedSphIds.length === 0) return result;

  if (!deps.pool) return result;
  const c = deps.config;
  const placeholders = missedSphIds.map(() => '?').join(',');
  try {
    const rows = await deps.query(
      `SELECT t.sph_id, t.group_name
       FROM (
         SELECT \`${c.streamerListSphIdField}\` AS sph_id,
                \`${c.streamerListGroupField}\` AS group_name,
                ROW_NUMBER() OVER (
                  PARTITION BY \`${c.streamerListSphIdField}\`
                  ORDER BY \`${c.liveTimeField}\` DESC
                ) AS rn
         FROM \`${c.streamerListTable}\`
         WHERE \`${c.streamerListSphIdField}\` IN (${placeholders})
       ) t
       WHERE t.rn = 1`,
      missedSphIds,
    );
    for (const r of rows as Array<Record<string, unknown>>) {
      const id = r.sph_id != null ? String(r.sph_id).trim() : '';
      const group = r.group_name != null ? String(r.group_name).trim() : '';
      if (id && group) {
        result.set(id, group);
        cacheState.cache.set(id, {
          value: group,
          expireAt: Date.now() + 10 * 60 * 1000,
        });
      }
    }
    return result;
  } catch (e) {
    deps.logger.error(
      `查询运营组失败：${e instanceof Error ? e.message : String(e)}`,
    );
    return result;
  }
}

/**
 * 同名多账号诊断：近 90 天该昵称下每个 platform_code 的最后有效开播日（YYYY-MM-DD）。
 * 用途：预约提交时判断「选中的账号是不是同名主播里的僵尸号」。
 * 查询失败直接抛给调用方决定是否放行——预约链路不允许因数仓抖动被堵。
 */
export async function fetchAccountLiveHistory(
  deps: WarehouseDeps,
  nickname: string,
): Promise<Array<{ sphId: string; lastValidLive: string | null }>> {
  const name = (nickname ?? '').trim();
  if (!name) return [];
  const c = deps.config;
  const rows = await deps.query(
    `SELECT \`${c.streamerListSphIdField}\` AS sph_id,
            DATE_FORMAT(
              MAX(CASE WHEN \`${c.liveEffectField}\` = '有效开播'
                        AND \`${c.liveDurationField}\` > 0
                       THEN \`${c.liveTimeField}\` END),
              '%Y-%m-%d'
            ) AS last_valid_live
     FROM \`${c.streamerListTable}\`
     WHERE \`${c.streamerListNicknameField}\` = ?
       AND \`${c.liveTimeField}\` >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
     GROUP BY \`${c.streamerListSphIdField}\``,
    [name],
    // 预约提交链路上的守卫查询：数仓变慢时快速失败并放行，不拖住预约
    { retries: 0, timeoutMs: 5000 },
  );
  return (rows as Array<Record<string, unknown>>)
    .map((r) => ({
      sphId: r.sph_id != null ? String(r.sph_id).trim() : '',
      lastValidLive:
        r.last_valid_live != null ? String(r.last_valid_live) : null,
    }))
    .filter((r) => Boolean(r.sphId));
}

/** 全量模糊搜索外部主播（按昵称或 SphID） */
export async function fetchSearchStreamers(
  deps: WarehouseDeps,
  keyword: string,
  limit = 50,
): Promise<ExternalStreamerItem[]> {
  const kw = (keyword ?? '').trim();
  if (!kw || !deps.pool) return [];
  const c = deps.config;
  try {
    const likeKw = `%${escapeLikeKeyword(kw)}%`;
    const rows = await queryStreamers(
      deps,
      `\`${c.streamerListNicknameField}\` LIKE ? OR \`${c.streamerListSphIdField}\` LIKE ?`,
      [likeKw, likeKw],
      limit,
    );
    return rows
      .map((r) => ({
        nickname: r.nickname != null ? String(r.nickname).trim() : '',
        sphId: r.sph_id != null ? String(r.sph_id).trim() : '',
      }))
      .filter((s) => s.nickname && s.sphId);
  } catch (e) {
    deps.logger.error(
      `模糊搜索外部主播失败：${e instanceof Error ? e.message : String(e)}`,
    );
    return [];
  }
}
