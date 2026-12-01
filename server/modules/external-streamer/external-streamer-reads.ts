import {
  getLastNaturalMonthRange,
  shiftDateStr,
} from '@shared/booking-window';
import { computeStreamerCompositeScore } from '@shared/streamer-score';
import { normalizeSphId } from './external-streamer-shared';

/** 与排行取数层共用同一份依赖视图（连接池/重试预算/config 仍由 service 持有） */
import type { WarehouseDeps } from './external-streamer-rank';
export type { WarehouseDeps };

/**
 * 数仓的**其余读路径**：全量评分、运营映射、快照新鲜度、日流水。
 *
 * 为什么外移：它们与排行、考勤、同步混在同一个 1400 行文件里，彼此没有共享状态，
 * 只有「用同一个连接池查同一张表」这一条共同点。deps 显式传入，池子与配置的唯一来源不变。
 */
/**
 * 全量聚合所有主播近 30 天数据，计算综合分（数据看板排名用）。
 * 与 getLiveScoreMap 同一套《主播分级评分表》公式，但不限主播集合。
 * 返回：Map<sphId, { score, grade, level, signStatus, liveDays, lateCount, nickname, monthlyRevenue }>
 */
export async function fetchAllLiveScores(
deps: WarehouseDeps,
  lateCountMap?: Map<string, number>,
  referenceDate?: string,
): Promise<
  Map<
    string,
    {
      score: number;
      grade: string;
      level: string;
      signStatus: string;
      liveDays: number;
      lateCount: number;
      nickname: string;
      monthlyRevenue: number;
    }
  >
> {
  const result = new Map<
    string,
    { score: number; grade: string; level: string; signStatus: string; liveDays: number; lateCount: number; nickname: string; monthlyRevenue: number }
  >();
  const pool = deps.pool;
  if (!pool) return result;
  const c = deps.config;
  try {
    // 聚合窗口：参考日期（默认今天）往前推 30 天；截至前一天
    const refDate = referenceDate ?? deps.today();
    const endDate = shiftDateStr(refDate, -1); // 截至前一天
    const startDate = shiftDateStr(endDate, -29); // 往前 29 天，共 30 天
    // 月流水口径：上一个自然月整月（如 11 月同步 10/01-10/31），
    // 与评分维度（近 30 天 liveDays）分开取数，避免改口径带偏评分
    const revenueMonth = getLastNaturalMonthRange(refDate);
    const monthRows = await deps.query(
      `SELECT \`${c.livePlatformField}\` AS sph_id,
              SUM(\`${c.liveRevenueField}\`) AS month_reward
       FROM \`${c.liveDurationTable}\`
       WHERE \`${c.liveTimeField}\` BETWEEN ? AND ?
       GROUP BY \`${c.livePlatformField}\``,
      [revenueMonth.start, revenueMonth.end],
    );
    const monthRevenueMap = new Map<string, number>();
    for (const row of monthRows as Array<Record<string, unknown>>) {
      const id = normalizeSphId(row.sph_id);
      if (id) {
        monthRevenueMap.set(
          id,
          row.month_reward == null ? 0 : Number(row.month_reward),
        );
      }
    }
    const rows = await deps.query(
      `SELECT \`${c.livePlatformField}\` AS sph_id,
              MAX(\`${c.liveLevelField}\`) AS anchor_level,
              MAX(\`${c.liveSignField}\`) AS sign_status,
              MAX(\`${c.liveNicknameField}\`) AS nick_name,
              COUNT(DISTINCT CASE WHEN \`${c.liveEffectField}\` = '有效开播' THEN \`${c.liveTimeField}\` END) AS live_days
       FROM \`${c.liveDurationTable}\`
       WHERE \`${c.liveTimeField}\` BETWEEN ? AND ?
       GROUP BY \`${c.livePlatformField}\``,
      [startDate, endDate],
    );
    const list = rows as Array<Record<string, unknown>>;
    for (const row of list) {
      const sphId = normalizeSphId(row.sph_id);
      if (!sphId) continue;
      const level = row.anchor_level != null ? String(row.anchor_level).trim() : '';
      const signStatus = row.sign_status != null ? String(row.sign_status).trim() : '';
      const nickname = row.nick_name != null ? String(row.nick_name).trim() : '';
      const monthlyRevenue = monthRevenueMap.get(sphId) ?? 0;
      const liveDays = row.live_days == null ? 0 : Number(row.live_days);
      const lateCount = lateCountMap?.get(sphId) ?? 0;
      const { score, grade } = computeStreamerCompositeScore({
        level,
        signStatus,
        liveDays,
        lateCount,
      });
      result.set(sphId, {
        score,
        grade,
        level,
        signStatus,
        liveDays,
        lateCount,
        nickname,
        monthlyRevenue: Math.round(monthlyRevenue),
      });
    }
  } catch (e) {
    deps.logger.error(
      `全量实时评分失败：${e instanceof Error ? e.message : String(e)}`,
    );
    // 上游失败时不返回半成品：空 Map 会让调用方跳过同步，避免用 0 覆盖存量流水
    result.clear();
  }
  return result;
}

/**
 * 查询运营→组映射：以主播列表表（日粒度明细）近 90 天最新一条记录为主，
 * 联合员工部门维表（在职运营）兜底尚未绑定正式主播的新运营/管培生/组长。
 * @returns Map<operatorName, groupName>；数仓不可用时返回空 Map
 */
export async function fetchOperatorGroupMembers(
  deps: WarehouseDeps,
): Promise<Map<string, string>> {
  return (await fetchOperatorGroupMembersWithStatus(deps)).map;
}

/**
 * 带可用性信号的运营→组映射查询：显式区分「查询成功（含空映射）」与「查询不可用」。
 *
 * 为什么多此一举：空映射本身是有效结论（近 90 天确实没有运营带组记录），按成功处理；
 * 未配置连接 / 查询异常才是不可用。房间范围判定的 fail-closed（不可用时隐藏/拒绝）
 * 必须能分辨这两者，而既有消费方（周期榜按组聚合）只需要 map——薄封装各取所需。
 * 为什么联合员工部门维表：dwd 主播日表只记录名下已有正式主播的运营，管培生/新入职运营
 * 在仅约新人试播、未挂正式主播或尚未等到次日 T+1 重刷前，在该表内查无记录；
 * 员工维表按在职运营兜底其组织架构组别（dwd 主播表优先级更高，不影响既有组别覆盖）。
 * 短缓存（成功 10 分钟 / 失败 60 秒）在 service 的 getOperatorGroupMembersCached 里。
 */
export async function fetchOperatorGroupMembersWithStatus(
  deps: WarehouseDeps,
): Promise<{ map: Map<string, string>; available: boolean }> {
  const pool = deps.pool;
  if (!pool) return { map: new Map(), available: false };
  const c = deps.config;
  try {
    const sinceDate = shiftDateStr(deps.today(), -90);
    const empTable = c.employeeDeptTable;
    const deptTypes = c.employeeDeptTypeValues;
    const companyNames = c.employeeCompanyNames;
    const excludedGroups = c.employeeExcludedGroupNames;
    const deptTypePlaceholders = deptTypes.map(() => '?').join(',');
    const companyPlaceholders = companyNames.map(() => '?').join(',');
    const excludedGroupPlaceholders = excludedGroups.map(() => '?').join(',');
    const prioritySql = deptTypes.length
      ? `CASE WHEN \`belong_dept_type\` IN (${deptTypePlaceholders}) THEN 1 ELSE 2 END`
      : '1';
    const organizationConditions: string[] = [];
    const organizationParams: string[] = [];
    if (deptTypes.length && companyNames.length) {
      organizationConditions.push(
        `AND (\`belong_dept_type\` IN (${deptTypePlaceholders}) OR (\`company_department_name\` IN (${companyPlaceholders}) AND \`belong_dept_type\` IS NULL))`,
      );
      organizationParams.push(...deptTypes, ...companyNames);
    } else if (deptTypes.length) {
      organizationConditions.push(
        `AND \`belong_dept_type\` IN (${deptTypePlaceholders})`,
      );
      organizationParams.push(...deptTypes);
    } else if (companyNames.length) {
      organizationConditions.push(
        `AND \`company_department_name\` IN (${companyPlaceholders})`,
      );
      organizationParams.push(...companyNames);
    }
    const excludedGroupSql = excludedGroups.length
      ? `AND \`group_department_name\` NOT IN (${excludedGroupPlaceholders})`
      : '';
    const rows = await deps.query(
      `SELECT t.operator_name, t.group_name
       FROM (
         SELECT s.operator_name,
                s.group_name,
                ROW_NUMBER() OVER (
                  PARTITION BY s.operator_name
                  ORDER BY s.src_priority ASC, s.sort_ts DESC
                ) AS rn
         FROM (
           SELECT \`${c.streamerListOperatorField}\` AS operator_name,
                  \`${c.streamerListGroupField}\` AS group_name,
                  0 AS src_priority,
                  toUnixTimestamp(\`${c.liveTimeField}\`) AS sort_ts
           FROM \`${c.streamerListTable}\`
           WHERE \`${c.liveTimeField}\` >= ?
             AND \`${c.streamerListOperatorField}\` != ''
             AND \`${c.streamerListGroupField}\` != ''
           UNION ALL
           SELECT \`name\` AS operator_name,
                  \`group_department_name\` AS group_name,
                  ${prioritySql} AS src_priority,
                  \`employee_id\` AS sort_ts
           FROM \`${empTable}\`
           WHERE \`enabled\` = 1
             AND \`state\` IN (1, 2)
             AND \`duty_type_name\` = '运营'
             ${organizationConditions.join('\n             ')}
             AND \`name\` IS NOT NULL AND \`name\` != ''
             AND \`group_department_name\` IS NOT NULL
             AND \`group_department_name\` != ''
             ${excludedGroupSql}
         ) s
       ) t
       WHERE t.rn = 1 AND t.operator_name != '' AND t.group_name != ''`,
      [
        sinceDate,
        ...(deptTypes.length ? deptTypes : []),
        ...organizationParams,
        ...excludedGroups,
      ],
    );
    const result = new Map<string, string>();
    for (const r of rows as Array<Record<string, unknown>>) {
      const operator = r.operator_name != null ? String(r.operator_name).trim() : '';
      const group = r.group_name != null ? String(r.group_name).trim() : '';
      if (operator && group) result.set(operator, group);
    }
    return { map: result, available: true };
  } catch (e) {
    deps.logger.error(
      `查询运营组映射失败：${e instanceof Error ? e.message : String(e)}`,
    );
    return { map: new Map(), available: false };
  }
}

/**
 * 批量查询主播的责任运营（operator_employee_name）。
 * 取近 90 天内每个 sph_id 最新一条记录的运营名；单批失败仅记日志不影响其余批次。
 * @returns Map<sphId, operatorName>；数仓不可用时返回空 Map
 */
export async function fetchStreamerOperatorMap(
deps: WarehouseDeps,
  sphIds: string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const pool = deps.pool;
  if (!pool) return result;
  const ids = [...new Set(sphIds.map((v) => (v ?? '').trim()).filter(Boolean))];
  if (ids.length === 0) return result;
  const c = deps.config;
  const sinceDate = shiftDateStr(deps.today(), -90);
  const CHUNK = 500;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    try {
      const rows = await deps.query(
        `SELECT t.sph_id, t.operator_name
         FROM (
           SELECT \`${c.streamerListSphIdField}\` AS sph_id,
                  \`${c.streamerListOperatorField}\` AS operator_name,
                  ROW_NUMBER() OVER (
                    PARTITION BY \`${c.streamerListSphIdField}\`
                    ORDER BY \`${c.liveTimeField}\` DESC
                  ) AS rn
           FROM \`${c.streamerListTable}\`
           WHERE \`${c.liveTimeField}\` >= ?
             AND \`${c.streamerListSphIdField}\` IN (${placeholders})
         ) t
         WHERE t.rn = 1 AND t.operator_name != ''`,
        [sinceDate, ...chunk],
      );
      for (const r of rows as Array<Record<string, unknown>>) {
        const sphId = r.sph_id != null ? String(r.sph_id).trim() : '';
        const operator =
          r.operator_name != null ? String(r.operator_name).trim() : '';
        if (sphId && operator) result.set(sphId, operator);
      }
    } catch (e) {
      deps.logger.error(
        `查询主播责任运营失败（批次 ${Math.floor(i / CHUNK) + 1}/${Math.ceil(ids.length / CHUNK)}）：${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return result;
}

export async function fetchOperatorNameBySphId(
  deps: WarehouseDeps,
  sphId: string,
): Promise<string | null> {
  const key = (sphId ?? '').trim();
  if (!key) return null;
  const map = await fetchStreamerOperatorMap(deps, [key]);
  return map.get(key) ?? null;
}

/**
 * 数仓新鲜度探查：返回近 40 天窗口内最大直播日期与总行数，
 * 两者拼接作为更新签名，供定时探查任务判断数仓是否有新数据。
 * 数仓不可用时返回 null。
 */
export async function fetchWarehouseFreshness(
  deps: WarehouseDeps,
): Promise<{
  maxDate: string;
  rowCount: number;
} | null> {
  const pool = deps.pool;
  if (!pool) return null;
  const c = deps.config;
  try {
    const startDate = shiftDateStr(deps.today(), -40);
    const rows = await deps.query(
      `SELECT DATE_FORMAT(MAX(\`${c.liveTimeField}\`), '%Y-%m-%d') AS max_date, COUNT(*) AS row_count
       FROM \`${c.liveDurationTable}\`
       WHERE \`${c.liveTimeField}\` >= ?`,
      [startDate],
    );
    const row = (rows as Array<Record<string, unknown>>)[0];
    if (!row) return null;
    return {
      maxDate: row.max_date == null ? '' : String(row.max_date).slice(0, 10),
      rowCount: Number(row.row_count ?? 0),
    };
  } catch (e) {
    deps.logger.error(
      `数仓新鲜度探查失败：${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
}

/**
 * 批量查询多个主播在指定日期（YYYY-MM-DD）的日流水（reward）。
 * 供排班总览卡片展示"上一天日流水"。
 * 返回：Map<sphId, 日流水金额>（无记录返回 0）
 */
export async function fetchDailyRevenueMap(
  deps: WarehouseDeps,
  sphIds: string[],
  date: string,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const pool = deps.pool;
  if (!pool || sphIds.length === 0) return result;
  const c = deps.config;
  const ids = [...new Set(sphIds)];
  try {
    const placeholders = ids.map(() => '?').join(', ');
    const rows = await deps.query(
      `SELECT \`${c.livePlatformField}\` AS sph_id,
              SUM(\`${c.liveRevenueField}\`) AS revenue
       FROM \`${c.liveDurationTable}\`
       WHERE \`${c.livePlatformField}\` IN (${placeholders})
         AND \`${c.liveTimeField}\` = ?
       GROUP BY \`${c.livePlatformField}\``,
      [...ids, date],
    );
    const list = rows as Array<Record<string, unknown>>;
    for (const row of list) {
      const sphId = normalizeSphId(row.sph_id);
      const val = row.revenue;
      if (sphId) result.set(sphId, val == null ? 0 : Number(val));
    }
  } catch (e) {
    deps.logger.error(
      `批量查询日流水失败：${e instanceof Error ? e.message : String(e)}`,
    );
  }
  return result;
}
