import type { Logger } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import {
  streamerScore,
  liveBooking,
  streamerWeeklyRevenue,
} from '@server/database/schema';
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import {
  getBeijingDateStr,
  getCurrentWeekMonday,
  shiftDateStr,
} from '@shared/booking-window';
import { ACTIVE_LIVE_BOOKING_STATUSES } from '@shared/booking-status';
import {
  type OperatorGroupDashboardResponse,
  type OperatorGroupStat,
  type WeeklyRevenueRanking,
} from '@shared/streamer-score';
import { isPlaceholderSphId } from '@shared/live-booking';
import {
  resolveSettlement,
  resolveStreamerRankPeriod,
  type StreamerRankDimension,
  type StreamerRankMetric,
  type StreamerRankResponse,
} from '@shared/streamer-rank';

/** 周期榜只取前 N 名：全量数仓主播有几万人，榜首先屏只画得下几十行 */
const STREAMER_RANK_LIMIT = 50;
/** 年榜一次扫描一年明细，10 分钟内重复打开不该再打数仓 */
const STREAMER_RANK_CACHE_TTL_MS = 10 * 60 * 1000;
/**
 * 主播排行的**取数层**（周期榜 / 本周流水榜 / 运营组统计）。
 *
 * 为什么外移：这三块都是「查数仓或本地快照 → 排序/聚合 → 返回」的读路径，
 * 与评分同步、名册筛选那套写路径没有共享状态；留在原文件里把服务推到了硬上限之上。
 *
 * 缓存仍由调用方持有并传入（`deps.cache`）——不能改成模块级变量：
 * 单测会为每个用例新建服务实例，模块级缓存会跨用例串味。
 */
export interface StreamerRankDeps {
  externalStreamer: ExternalStreamerService;
  logger: Logger;
  /** 周期榜结果缓存（由 StreamerScoreService 持有，保持每实例一份） */
  cache: Map<string, { value: StreamerRankResponse; expireAt: number }>;
}

export interface StreamerWeeklyRevenueDeps {
  db: PostgresJsDatabase;
  externalStreamer: ExternalStreamerService;
  logger: Logger;
}

export interface StreamerGroupStatsDeps {
  db: PostgresJsDatabase;
  externalStreamer: ExternalStreamerService;
}

/**
 * 主播排行的**取数层**（周期榜 / 本周流水榜 / 运营组统计）。
 *
 * 为什么外移：这三块都是「查数仓或本地快照 → 排序/聚合 → 返回」的读路径，
 * 与评分同步、名册筛选那套写路径没有共享状态；留在原文件里把服务推到了硬上限之上。
 *
 * 缓存仍由调用方持有并传入（`deps.cache`）——不能改成模块级变量：
 * 单测会为每个用例新建服务实例，模块级缓存会跨用例串味。
 */
export interface StreamerRankDeps {
  externalStreamer: ExternalStreamerService;
  logger: Logger;
  /** 周期榜结果缓存（由 StreamerScoreService 持有，保持每实例一份） */
  cache: Map<string, { value: StreamerRankResponse; expireAt: number }>;
}

export interface StreamerWeeklyRevenueDeps {
  db: PostgresJsDatabase;
  logger: Logger;
}

export interface StreamerGroupStatsDeps {
  db: PostgresJsDatabase;
}


/**
 * 主播周期榜（日 / 月 / 年 × 流水 / 时长），全量数仓口径。
 *
 * 与 `getWeeklyRevenue` 刻意不共享实现：周榜只统计「本周有预约的主播」、数仓不可用时
 * 用「月流水 ÷ 4」折算；周期榜是全量、绝不折算。两者的响应类型也分开，避免有人拿
 * `isEstimated` 的值去当真实排名。
 *
 * 降级语义：数仓查询失败 → `degraded: true` + 空 items，且**不写缓存**（否则一次超时会把
 * 「数据源不可用」固化 10 分钟）；成功结果才缓存，缓解年榜一次扫描 365 天的成本。
 */
export async function fetchStreamerRank(
  deps: StreamerRankDeps,
  dimension: StreamerRankDimension,
  metric: StreamerRankMetric,
  anchor?: string,
): Promise<StreamerRankResponse> {
  const now = new Date();
  const today = getBeijingDateStr(now);
  const { periodStart, periodEnd } = resolveStreamerRankPeriod(dimension, anchor, today);
  const { settledThrough, isPartial } = resolveSettlement(periodEnd, today);
  const cacheKey = `${dimension}|${metric}|${periodStart}|${periodEnd}`;

  const cached = deps.cache.get(cacheKey);
  if (cached && cached.expireAt > Date.now()) return cached.value;

  const { items, failed } = await deps.externalStreamer.getStreamerRangeRanking({
    startDate: periodStart,
    endDate: periodEnd,
    metric,
    limit: STREAMER_RANK_LIMIT,
  });

  const response: StreamerRankResponse = {
    dimension,
    metric,
    periodStart,
    periodEnd,
    scope: 'all_warehouse',
    items: items
      .filter((item) => Boolean(item.sphId))
      .map((item, index) => ({
        sphId: item.sphId,
        nickname: item.nickname || item.sphId,
        rank: index + 1,
        revenue: item.revenue,
        duration: item.duration,
      })),
    metricAsOf: now.toISOString(),
    settledThrough,
    isPartial,
    degraded: failed,
  };

  if (!failed) {
    deps.cache.set(cacheKey, {
      value: response,
      expireAt: Date.now() + STREAMER_RANK_CACHE_TTL_MS,
    });
    // 顺手清掉过期项：键里带日期，长期运行会持续累加
    for (const [key, entry] of deps.cache) {
      if (entry.expireAt <= Date.now()) deps.cache.delete(key);
    }
  } else {
    deps.logger.warn(`周期榜取数失败（${periodStart}~${periodEnd}）：按「数据源不可用」返回`);
  }

  return response;
}

export async function fetchWeeklyRevenue(
deps: StreamerWeeklyRevenueDeps,
limit = 50,
): Promise<WeeklyRevenueRanking[]> {
  const monday = getCurrentWeekMonday();
  const sunday = shiftDateStr(monday, 6);
  const bookedRows = await deps.db
    .selectDistinct({ sphId: liveBooking.streamerSphId })
    .from(liveBooking)
    .where(
      and(
        gte(liveBooking.bookingDate, monday),
        lte(liveBooking.bookingDate, sunday),
        inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
      ),
    );
  const sphIds = bookedRows
    .map((r) => r.sphId)
    .filter((v): v is string => Boolean(v));
  if (sphIds.length === 0) {
    deps.logger.log('本周暂无有效预约的主播，周流水排名返回空列表');
    return [];
  }
  deps.logger.log(`本周预约过的主播 ${sphIds.length} 人，开始聚合本周流水`);

  // 优先读本地周流水快照（由探查/手动同步任务从数仓落库）
  const weeklyRows = await deps.db
    .select()
    .from(streamerWeeklyRevenue)
    .where(
      and(
        eq(streamerWeeklyRevenue.weekStart, monday),
        inArray(streamerWeeklyRevenue.sphId, sphIds),
      ),
    );
  if (weeklyRows.length > 0) {
    return weeklyRows
      .map((r) => ({
        sphId: r.sphId,
        nickname: r.nickname || r.sphId,
        weeklyRevenue: Number(r.weeklyRevenue ?? 0),
        weeklyDuration: Number(r.weeklyDuration ?? 0),
      }))
      .sort((a, b) => b.weeklyRevenue - a.weeklyRevenue)
      .slice(0, limit)
      .map((r, idx) => ({ ...r, rank: idx + 1 }));
  }

  // 本地无本周快照（周切换后尚未同步）→ 外部实时聚合兜底
  let list: Array<{
    sphId: string;
    nickname: string;
    weeklyRevenue: number;
    weeklyDuration: number;
    isEstimated?: boolean;
  }> = [];

  try {
    list = await deps.externalStreamer.getWeeklyRevenueRanking(
      limit,
      monday,
      sphIds,
    );
  } catch (e) {
    deps.logger.warn('外部数仓周流水聚合异常，回退本地折算：' + String(e));
  }

  // 若外部数仓未配置或返回为空，回退使用本地主库中这些已预约主播的月流水进行周流水折算（月流水/4）
  if (list.length === 0 && sphIds.length > 0) {
    const localStreamers = await deps.db
      .select()
      .from(streamerScore)
      .where(inArray(streamerScore.sphId, sphIds));

    list = localStreamers
      .map((s) => ({
        sphId: s.sphId,
        nickname: s.nickname || s.sphId,
        weeklyRevenue: Math.round(Number(s.monthlyRevenue ?? 0) / 4),
        weeklyDuration: 0,
        isEstimated: true,
      }))
      .sort((a, b) => b.weeklyRevenue - a.weeklyRevenue);
  }

  return list.map((r, idx) => ({
    ...r,
    nickname: r.nickname || r.sphId,
    rank: idx + 1,
  }));
}

/**
 * 运营组看板（日/周/月维度）：按「发起预约的运营」归属到数仓运营组，
 * 统计各组周期内预约的去重主播数、总流水、总有效开播时长与主播名单。
 * 运营→组映射来自数仓 group_department_name；映射不到的运营归入「未匹配组」。
 */
export async function fetchOperatorGroupStats(
  deps: StreamerGroupStatsDeps,
  dimension: 'day' | 'week' | 'month',
  targetDateStr?: string,
): Promise<OperatorGroupDashboardResponse> {
  const baseDate =
    targetDateStr && /^\d{4}-\d{2}-\d{2}$/.test(targetDateStr)
      ? targetDateStr
      : getBeijingDateStr();

  let periodStart: string;
  let periodEnd: string;
  if (dimension === 'day') {
    periodStart = baseDate;
    periodEnd = baseDate;
  } else if (dimension === 'week') {
    const d = new Date(`${baseDate}T00:00:00Z`);
    const day = d.getUTCDay(); // 0 is Sunday, 1 is Monday
    const diffToMonday = day === 0 ? -6 : 1 - day;
    periodStart = shiftDateStr(baseDate, diffToMonday);
    periodEnd = shiftDateStr(periodStart, 6);
  } else {
    periodStart = `${baseDate.slice(0, 7)}-01`;
    const year = Number(baseDate.slice(0, 4));
    const month = Number(baseDate.slice(5, 7));
    const nextMonthFirst =
      month === 12
        ? `${year + 1}-01-01`
        : `${year}-${String(month + 1).padStart(2, '0')}-01`;
    periodEnd = shiftDateStr(nextMonthFirst, -1);
  }

  // 周期内有效预约明细（按创建时间倒序，主播名单展示最新一条预约的运营）
  const bookedRows = await deps.db
    .select({
      operatorName: liveBooking.operatorName,
      sphId: liveBooking.streamerSphId,
      nickname: liveBooking.streamerNickname,
      createdAt: liveBooking.createdAt,
    })
    .from(liveBooking)
    .where(
      and(
        gte(liveBooking.bookingDate, periodStart),
        lte(liveBooking.bookingDate, periodEnd),
        inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
      ),
    )
    .orderBy(desc(liveBooking.createdAt));

  const operatorGroupMap =
    await deps.externalStreamer.getOperatorGroupMembers();
  const warehouseAvailable = operatorGroupMap.size > 0;
  if (bookedRows.length === 0) {
    return {
      dimension,
      periodStart,
      periodEnd,
      warehouseAvailable,
      groups: [],
    };
  }

  // 组→(主播→最新运营/昵称) 聚合
  const groupStreamers = new Map<
    string,
    Map<string, { nickname: string; operatorName: string }>
  >();
  const groupOperators = new Map<string, Set<string>>();
  const allSphIds = new Set<string>();
  for (const row of bookedRows) {
    const sphId = (row.sphId ?? '').trim();
    const operatorName = (row.operatorName ?? '').trim();
    if (!sphId || !operatorName) continue;
    const groupName = operatorGroupMap.get(operatorName) ?? '未匹配组';
    if (!groupStreamers.has(groupName)) {
      groupStreamers.set(groupName, new Map());
      groupOperators.set(groupName, new Set());
    }
    groupOperators.get(groupName)?.add(operatorName);
    const streamers = groupStreamers.get(groupName);
    if (streamers && !streamers.has(sphId)) {
      streamers.set(sphId, {
        nickname: row.nickname || sphId,
        operatorName,
      });
      // 占位 SphID 不参与数仓流水查询（查不到数据，只会白跑）
      if (!isPlaceholderSphId(sphId)) {
        allSphIds.add(sphId);
      }
    }
  }

  // 数仓周期流水/时长（数仓不可用时返回空 Map，名单仍展示、金额为 0）
  const revenueMap = await deps.externalStreamer.getRevenueDurationMap(
    [...allSphIds],
    periodStart,
    periodEnd,
  );

  const groups: OperatorGroupStat[] = [...groupStreamers.entries()].map(
    ([groupName, streamers]) => {
      const list = [...streamers.entries()].map(([sphId, info]) => {
        const rev = revenueMap.get(sphId);
        return {
          sphId,
          nickname: info.nickname,
          operatorName: info.operatorName,
          revenue: rev?.revenue ?? 0,
          duration: rev?.duration ?? 0,
        };
      });
      list.sort((a, b) => b.revenue - a.revenue);
      return {
        groupName,
        operators: [...(groupOperators.get(groupName) ?? [])].sort(),
        streamerCount: list.length,
        totalRevenue: list.reduce((sum, s) => sum + s.revenue, 0),
        totalDuration:
          Math.round(list.reduce((sum, s) => sum + s.duration, 0) * 100) / 100,
        streamers: list,
      };
    },
  );
  groups.sort((a, b) => b.totalRevenue - a.totalRevenue);

  return {
    dimension,
    periodStart,
    periodEnd,
    warehouseAvailable,
    groups,
  };
}
