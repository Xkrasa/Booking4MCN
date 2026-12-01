import { ServiceUnavailableException } from '@nestjs/common';
import { computeStreamerCompositeScore } from '@shared/streamer-score';
import { shiftDateStr } from '@shared/booking-window';
import type { WarehouseDeps } from './external-streamer-rank';
import { normalizeSphId } from './external-streamer-shared';

export interface LiveScoreItem {
  score: number;
  grade: string;
  level: string;
  signStatus: string;
  liveDays: number;
  lateCount: number;
  nickname: string;
}

export interface LiveScoreCacheState {
  cache: Map<string, { value: LiveScoreItem; expireAt: number }>;
  sweptDate: string;
}

export interface ScheduleMetricValue {
  revenue: number;
  duration: number;
}

export interface ScheduleMetricCacheState {
  cache: Map<string, { value: ScheduleMetricValue; expireAt: number }>;
  sweptDate: string;
}

/**
 * 批量实时计算主播综合分（冲突抢占判定用）。
 *
 * 降级口径（决策 1A）：
 * - 未配置外部数仓（`!deps.pool`）：静默返回空 Map（兼容无外部数仓的开发/测试环境）；
 * - 已配置但查询失败：抛出 503 Fail-Fast，防止抢占算分误把真实高分主播当成 0 分误杀。
 */
export async function fetchLiveScoreMap(
  deps: WarehouseDeps,
  cacheState: LiveScoreCacheState,
  sphIds: string[],
  lateCountMap?: Map<string, number>,
  referenceDate?: string,
  opts?: { timeoutMs?: number; retries?: number },
): Promise<Map<string, LiveScoreItem>> {
  const result = new Map<string, LiveScoreItem>();
  if (sphIds.length === 0) return result;

  const refDate = referenceDate ?? deps.today();
  // 按日整体失效：缓存键含日期，旧日期键永不再命中；不清扫则每个被查过的
  // (sphId, lateCount, 日期) 三元组在进程生命周期内永久驻留（慢性内存增长）
  if (refDate > cacheState.sweptDate) {
    cacheState.sweptDate = refDate;
    for (const key of cacheState.cache.keys()) {
      if (!key.endsWith(`_${refDate}`)) cacheState.cache.delete(key);
    }
  }
  const missedSphIds: string[] = [];

  // 1. 优先读取 15 分钟内存缓存
  for (const sphId of new Set(sphIds)) {
    const lateCount = lateCountMap?.get(sphId) ?? 0;
    const cacheKey = `${sphId}_${lateCount}_${refDate}`;
    const cached = cacheState.cache.get(cacheKey);
    if (cached && cached.expireAt > Date.now()) {
      result.set(sphId, cached.value);
    } else {
      missedSphIds.push(sphId);
    }
  }

  if (missedSphIds.length === 0) {
    return result;
  }

  if (!deps.pool) return result;
  const c = deps.config;

  try {
    const placeholders = missedSphIds.map(() => '?').join(', ');
    // 聚合窗口：参考日期（默认今天）往前推 30 天；截至前一天
    const endDate = shiftDateStr(refDate, -1);
    const startDate = shiftDateStr(endDate, -29);
    const rows = await deps.query(
      `SELECT \`${c.livePlatformField}\` AS sph_id,
              MAX(\`${c.liveLevelField}\`) AS anchor_level,
              MAX(\`${c.liveSignField}\`) AS sign_status,
              MAX(\`${c.liveNicknameField}\`) AS nick_name,
              COUNT(DISTINCT CASE WHEN \`${c.liveEffectField}\` = '有效开播' THEN \`${c.liveTimeField}\` END) AS live_days
       FROM \`${c.liveDurationTable}\`
       WHERE \`${c.livePlatformField}\` IN (${placeholders})
         AND \`${c.liveTimeField}\` BETWEEN ? AND ?
       GROUP BY \`${c.livePlatformField}\``,
      [...missedSphIds, startDate, endDate],
      opts,
    );
    const list = rows as Array<Record<string, unknown>>;
    for (const row of list) {
      const sphId = normalizeSphId(row.sph_id);
      if (!sphId) continue;
      const level = row.anchor_level != null ? String(row.anchor_level).trim() : '';
      const signStatus = row.sign_status != null ? String(row.sign_status).trim() : '';
      const nickname = row.nick_name != null ? String(row.nick_name).trim() : '';
      const liveDays = row.live_days == null ? 0 : Number(row.live_days);
      const lateCount = lateCountMap?.get(sphId) ?? 0;
      const { score, grade } = computeStreamerCompositeScore({
        level,
        signStatus,
        liveDays,
        lateCount,
      });
      const scoreItem: LiveScoreItem = {
        score,
        grade,
        level,
        signStatus,
        liveDays,
        lateCount,
        nickname,
      };
      result.set(sphId, scoreItem);

      const cacheKey = `${sphId}_${lateCount}_${refDate}`;
      cacheState.cache.set(cacheKey, {
        value: scoreItem,
        expireAt: Date.now() + 15 * 60 * 1000,
      });
    }
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e);
    deps.logger.error(`批量实时评分失败：${errMsg}`);
    // 抢占算分严禁静默返回 0 分，抛出 Fail-Fast 异常防止误杀
    throw new ServiceUnavailableException(
      '外部数仓主播评分数据源暂时不可用，请稍后重试',
    );
  }
  return result;
}

/**
 * 批量查询多个主播在指定日期区间（含端点）的流水与有效开播时长。
 * @returns Map<sphId, { revenue, duration }>
 */
export async function fetchRevenueDurationMap(
  deps: WarehouseDeps,
  sphIds: string[],
  startDate: string,
  endDate: string,
): Promise<Map<string, ScheduleMetricValue>> {
  const result = new Map<string, ScheduleMetricValue>();
  if (!deps.pool || sphIds.length === 0) return result;
  const c = deps.config;
  const ids = [...new Set(sphIds.filter((v) => v))];
  if (ids.length === 0) return result;
  try {
    const placeholders = ids.map(() => '?').join(', ');
    const durationCase = c.liveEffectField
      ? `SUM(CASE WHEN \`${c.liveEffectField}\` = '有效开播' THEN \`${c.liveDurationField}\` ELSE 0 END)`
      : `SUM(\`${c.liveDurationField}\`)`;
    const rows = await deps.query(
      `SELECT \`${c.livePlatformField}\` AS sph_id,
              SUM(\`${c.liveRevenueField}\`) AS total_reward,
              ${durationCase} AS total_duration
       FROM \`${c.liveDurationTable}\`
       WHERE \`${c.livePlatformField}\` IN (${placeholders})
         AND \`${c.liveTimeField}\` BETWEEN ? AND ?
       GROUP BY \`${c.livePlatformField}\``,
      [...ids, startDate, endDate],
    );
    for (const r of rows as Array<Record<string, unknown>>) {
      const sphId = String(r.sph_id ?? '').trim();
      if (!sphId) continue;
      result.set(sphId, {
        revenue: r.total_reward == null ? 0 : Math.round(Number(r.total_reward)),
        duration:
          r.total_duration == null
            ? 0
            : Math.round(Number(r.total_duration) * 100) / 100,
      });
    }
  } catch (e) {
    deps.logger.error(
      `批量查询周期流水/时长失败：${e instanceof Error ? e.message : String(e)}`,
    );
  }
  return result;
}

/**
 * 按日期范围一次聚合流水与实播时长：(sphId, date) -> { revenue, duration }。
 *
 * 历史（已结算）日期结果进 scheduleMetricCache（60 分钟 TTL），30 秒轮询重复
 * 请求同一周时，历史日期全部命中缓存，只有「今天」会真正触达数仓。
 * 未配置数仓且有待查主播/日期时返回 `degraded: true`（决策 1A），避免把未配置误显为「0 流水」。
 */
export async function fetchRevenueDurationRangeMap(
  deps: WarehouseDeps,
  cacheState: ScheduleMetricCacheState,
  sphIds: string[],
  dates: string[],
): Promise<{
  map: Map<string, ScheduleMetricValue>;
  degraded: boolean;
}> {
  const result = new Map<string, ScheduleMetricValue>();
  if (sphIds.length === 0 || dates.length === 0) {
    return { map: result, degraded: false };
  }
  if (!deps.pool) return { map: result, degraded: true };
  let degraded = false;

  const today = deps.today();
  if (today > cacheState.sweptDate) {
    cacheState.sweptDate = today;
    for (const [key, entry] of cacheState.cache) {
      if (entry.expireAt <= Date.now()) cacheState.cache.delete(key);
    }
  }

  const ttlMs = 60 * 60 * 1000;
  const ids = [...new Set(sphIds)];
  const missedDates: string[] = [];
  for (const date of dates) {
    const settled = date < today;
    for (const sphId of ids) {
      const key = `${sphId}|${date}`;
      const cached = cacheState.cache.get(key);
      if (cached && cached.expireAt > Date.now()) {
        result.set(key, cached.value);
      } else if (settled) {
        if (!missedDates.includes(date)) missedDates.push(date);
      }
      // 当日/未来日期不缓存：每次轮询随当轮查询返回
    }
  }

  const unsettled = dates.filter((d) => d >= today);
  const queryDates = [...missedDates, ...unsettled];
  if (queryDates.length === 0) return { map: result, degraded: false };
  const minDate = [...queryDates].sort()[0];
  const maxDate = [...queryDates].sort()[queryDates.length - 1];

  const c = deps.config;
  const placeholders = ids.map(() => '?').join(', ');
  const effectCase = c.liveEffectField
    ? `SUM(CASE WHEN \`${c.liveEffectField}\` = '有效开播' THEN \`${c.liveDurationField}\` ELSE 0 END)`
    : `SUM(\`${c.liveDurationField}\`)`;
  try {
    const rows = await deps.query(
      `SELECT \`${c.livePlatformField}\` AS sph_id,
              DATE_FORMAT(\`${c.liveTimeField}\`, '%Y-%m-%d') AS live_date,
              SUM(\`${c.liveRevenueField}\`) AS revenue,
              ${effectCase} AS duration_hour
       FROM \`${c.liveDurationTable}\`
       WHERE \`${c.livePlatformField}\` IN (${placeholders})
         AND \`${c.liveTimeField}\` BETWEEN ? AND ?
       GROUP BY \`${c.livePlatformField}\`, DATE_FORMAT(\`${c.liveTimeField}\`, '%Y-%m-%d')`,
      [...ids, minDate, maxDate],
    );
    const list = rows as Array<Record<string, unknown>>;
    for (const row of list) {
      const sphId = normalizeSphId(row.sph_id);
      const date = String(row.live_date ?? '').slice(0, 10);
      if (!sphId || !date) continue;
      const value: ScheduleMetricValue = {
        revenue: row.revenue == null ? 0 : Number(row.revenue),
        duration: row.duration_hour == null ? 0 : Number(row.duration_hour),
      };
      const key = `${sphId}|${date}`;
      result.set(key, value);
      if (date < today) {
        cacheState.cache.set(key, { value, expireAt: Date.now() + ttlMs });
      }
    }
  } catch (e) {
    degraded = true;
    deps.logger.error(
      `范围聚合流水/时长失败（返回部分结果）：${e instanceof Error ? e.message : String(e)}`,
    );
  }
  return { map: result, degraded };
}
