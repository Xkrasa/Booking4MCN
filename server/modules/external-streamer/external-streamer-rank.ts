import type { Logger } from '@nestjs/common';
import { shiftDateStr } from '@shared/booking-window';
import { normalizeSphId } from './external-streamer-shared';
import type { WarehouseConfig } from './warehouse-gateway';

/**
 * 数仓的**排行取数**（周流水榜与任意区间周期榜）。
 *
 * 为什么外移：两块共用同一条 SQL 与同一套降级口径（`failed` 必须与「周期内没人」区分开），
 * 却原来是 1480 行服务里的两个方法，旁边挤着考勤、运营映射、评分同步十几件无关的事。
 *
 * 依赖以 `deps` 显式传入而不是把池子搬走：`ExternalStreamerService` 的连接池、
 * `queryWithRetry` 重试预算与 `config` 字段仍是唯一来源，这里只借来用。
 */
export interface WarehouseDeps {
  /** 连接池；未配置数仓时为 null（调用方据此返回「不可用」而不是空榜） */
  pool: unknown | null;
  query: <T>(
    sql: string,
    params?: unknown[],
    opts?: { retries?: number; timeoutMs?: number },
  ) => Promise<T>;
  logger: Logger;
  config: WarehouseConfig;
  /** 北京时间「今天」 */
  today: () => string;
}

export interface StreamerRangeRankingParams {
  startDate: string;
  endDate: string;
  metric: 'revenue' | 'duration';
  limit: number;
  sphIds?: string[];
  timeoutMs?: number;
}

export interface QueryPolicy {
  retries?: number;
  timeoutMs?: number;
}
/**
 * 主播周流水排名：按流水（reward）聚合降序，供数据看板「主播周流水排名」展示。
 * @param weekMonday 可选。传「本周周一 YYYY-MM-DD」时统计本周（周一到周日）的流水；
 *   不传时默认统计近 7 天（截至参考日期前一天，滑动窗口）。
 * @param sphIds 可选。指定只统计这些主播（如「本周预约过的主播」）；为空时统计全量。
 * 返回：{ sphId, nickname, weeklyRevenue, liveDays }[]，最多 limit 条。
 */
export async function fetchWeeklyRevenueRanking(
  deps: WarehouseDeps,
  limit: number = 50,
  weekMonday?: string,
  sphIds?: string[],
): Promise<
  Array<{
    sphId: string;
    nickname: string;
    weeklyRevenue: number;
    weeklyDuration: number;
  }>
> {
  let startDate: string;
  let endDate: string;
  if (weekMonday) {
    // 指定「本周」：统计周一到周日（未来日期无数据，不影响结果）
    startDate = weekMonday;
    endDate = shiftDateStr(weekMonday, 6);
  } else {
    // 默认：近 7 天（截至参考日期前一天）
    const refDate = deps.today();
    endDate = shiftDateStr(refDate, -1);
    startDate = shiftDateStr(endDate, -6);
  }
  const { items } = await queryRangeRanking(deps, {
    startDate,
    endDate,
    metric: 'revenue',
    limit,
    sphIds,
    // 旧周榜的重试预算**保持不变**（默认 3 次 × 15s）：它被仓库同步任务复用，
    // 一次超时会让整周快照不落库，进而让看板退回「月流水 ÷ 4」的估算。
    // 见 ADR-0021：短超时只属于周期榜。
    queryPolicy: { retries: 3, timeoutMs: 15000 },
  });
  return items.map((r) => ({
    sphId: r.sphId,
    nickname: r.nickname,
    weeklyRevenue: Math.round(r.revenue),
    weeklyDuration: Math.round(r.duration * 100) / 100,
  }));
}

/**
 * 任意日期区间的**全量**主播聚合，按指定指标降序（周期榜的取数口）。
 *
 * 与 `getWeeklyRevenueRanking` 共用一条 SQL，只是区间可任意、排序指标可切换——
 * 两套 SQL 就是两套口径，早晚会漂移。
 *
 * 返回值把「查得到但没人」与「查不到」分开：`failed` 为 true 时调用方必须显示
 * 「数据源不可用」，不能显示成「这个周期没人直播」。年榜区间可达 365 天，因此默认
 * 不重试、8s 超时（`queryWithRetry` 默认 3 次 × 15s 会把一次失败拖成一分钟）。
 */
export async function fetchStreamerRangeRanking(
  deps: WarehouseDeps,
  params: StreamerRangeRankingParams,
): Promise<{
  items: Array<{
    sphId: string;
    nickname: string;
    revenue: number;
    duration: number;
  }>;
  failed: boolean;
}> {
  return queryRangeRanking(deps, {
    ...params,
    queryPolicy: {
      retries: 0,
      timeoutMs: params.timeoutMs ?? 8000,
    },
  });
}

export async function queryRangeRanking(
  deps: WarehouseDeps,
  params: StreamerRangeRankingParams & { queryPolicy?: QueryPolicy },
): Promise<{
  items: Array<{
    sphId: string;
    nickname: string;
    revenue: number;
    duration: number;
  }>;
  failed: boolean;
}> {
  const pool = deps.pool;
  if (!pool) return { items: [], failed: true };
  const c = deps.config;
  const ids = params.sphIds && params.sphIds.length > 0 ? [...new Set(params.sphIds)] : [];
  try {
    // 动态拼接：有指定主播集合时用 IN 过滤，否则统计全量
    let whereSql = `\`${c.liveTimeField}\` BETWEEN ? AND ?`;
    const queryParams: Array<string | number> = [params.startDate, params.endDate];
    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(', ');
      whereSql += ` AND \`${c.livePlatformField}\` IN (${placeholders})`;
      queryParams.push(...ids);
    }
    const durationCase = c.liveEffectField
      ? `SUM(CASE WHEN \`${c.liveEffectField}\` = '有效开播' THEN \`${c.liveDurationField}\` ELSE 0 END)`
      : `SUM(\`${c.liveDurationField}\`)`;
    const revenueSum = `SUM(\`${c.liveRevenueField}\`)`;
    // 排序指标决定排名，另一个值只作次列展示
    const orderBy = params.metric === 'duration' ? 'total_duration' : 'total_reward';
    const rows = await deps.query(
      `SELECT \`${c.livePlatformField}\` AS sph_id,
              MAX(\`${c.liveNicknameField}\`) AS nick_name,
              ${revenueSum} AS total_reward,
              ${durationCase} AS total_duration
       FROM \`${c.liveDurationTable}\`
       WHERE ${whereSql}
       GROUP BY \`${c.livePlatformField}\`
       ORDER BY ${orderBy} DESC
       LIMIT ?`,
      [...queryParams, params.limit],
      params.queryPolicy,
    );
    const list = rows as Array<Record<string, unknown>>;
    return {
      failed: false,
      items: list.map((r) => ({
        sphId: normalizeSphId(r.sph_id),
        nickname: r.nick_name != null ? String(r.nick_name).trim() : '',
        revenue: r.total_reward == null ? 0 : Number(r.total_reward),
        duration: r.total_duration == null ? 0 : Number(r.total_duration),
      })),
    };
  } catch (e) {
    deps.logger.error(
      `周期榜聚合失败（区间 ${params.startDate}~${params.endDate}）：${e instanceof Error ? e.message : String(e)}`,
    );
    return { items: [], failed: true };
  }
}
