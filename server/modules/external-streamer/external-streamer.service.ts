import { Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import type mysql from 'mysql2/promise';
import { LocalStreamerService } from '@server/modules/local-streamer/local-streamer.service';
import {
  fetchStreamerRangeRanking,
  fetchWeeklyRevenueRanking,
  type StreamerRangeRankingParams,
  type WarehouseDeps,
} from './external-streamer-rank';
import {
  fetchAllLiveScores,
  fetchDailyRevenueMap,
  fetchOperatorGroupMembers,
  fetchOperatorGroupMembersWithStatus,
  fetchOperatorNameBySphId,
  fetchStreamerOperatorMap,
  fetchWarehouseFreshness,
} from './external-streamer-reads';
import {
  fetchIsDailyLiveDataReady,
  fetchLiveDuration,
  fetchLiveDurationMap,
  fetchLiveDurationMapStrict,
} from './external-streamer-live-duration';
import {
  fetchAccountLiveHistory,
  fetchOperatorGroupMap,
  fetchSearchStreamers,
  fetchStreamersByGroup,
  fetchStreamersByOperator,
  type ExternalStreamerItem,
  type OperatorGroupCacheState,
} from './external-streamer-directory';
import {
  fetchLiveScoreMap,
  fetchRevenueDurationMap,
  fetchRevenueDurationRangeMap,
  type LiveScoreCacheState,
  type LiveScoreItem,
  type ScheduleMetricCacheState,
  type ScheduleMetricValue,
} from './external-streamer-metrics';
import {
  WarehouseGateway,
  beijingToday,
  type WarehouseQueryOptions,
} from './warehouse-gateway';

/**
 * 外部主播数据源服务（ByteHouse / ClickHouse 兼容 MySQL 协议）统一门面：
 * - 连接池、配置、超时/重试由 `WarehouseGateway` 集中管理；
 * - 排行/考勤/只读/名录/指标分别拆入 `external-streamer-*.ts` 无状态模块；
 * - 本类持有进程级内存缓存与 NestJS 生命周期钩子（`onModuleDestroy`），并作为稳定对外门面。
 */

export { normalizeSphId } from './external-streamer-shared';
export type { ExternalStreamerItem } from './external-streamer-directory';

@Injectable()
export class ExternalStreamerService implements OnModuleDestroy {
  private readonly logger = new Logger(ExternalStreamerService.name);
  private readonly gateway = new WarehouseGateway(this.logger);

  constructor(
    @Optional() private readonly localStreamerService?: LocalStreamerService,
  ) {}

  /** 10 分钟运营组缓存 (sphId -> group_department_name，含按日过期清扫) */
  private readonly operatorGroupCache = new Map<
    string,
    { value: string; expireAt: number }
  >();
  private readonly operatorGroupCacheState: OperatorGroupCacheState = {
    cache: this.operatorGroupCache,
    sweptDate: '',
  };

  /**
   * 「运营→组」映射缓存视图（单条目，getOperatorGroupMembersCached 专用）。
   * available=false 也占位缓存（负缓存 60s）：数仓抖动时阻止调用方在
   * 短窗口内反复重试，把故障放大成每个请求都打一次数仓。
   */
  private operatorGroupMembersCache: {
    map: Map<string, string>;
    available: boolean;
    expireAt: number;
  } | null = null;

  /** 15 分钟评分内存缓存 (sphId_lateCount_refDate -> scoreInfo) */
  private readonly liveScoreCache = new Map<
    string,
    { value: LiveScoreItem; expireAt: number }
  >();
  private readonly liveScoreCacheState: LiveScoreCacheState = {
    cache: this.liveScoreCache,
    sweptDate: '',
  };

  /** 排班指标历史日期缓存 (sphId|date -> 流水/时长)，仅缓存已结算的历史日 */
  private readonly scheduleMetricCache = new Map<
    string,
    { value: ScheduleMetricValue; expireAt: number }
  >();
  private readonly scheduleMetricCacheState: ScheduleMetricCacheState = {
    cache: this.scheduleMetricCache,
    sweptDate: '',
  };

  /** 各无状态取数层的统一依赖视图（经由本类 `getPool` / `queryWithRetry` 保持可测与统一预算） */
  private get warehouseDeps(): WarehouseDeps {
    return {
      pool: this.getPool(),
      query: (sql, params, opts) => this.queryWithRetry(sql, params, opts),
      logger: this.logger,
      config: this.gateway.config,
      today: () => beijingToday(),
    };
  }

  private getPool(): mysql.Pool | null {
    return this.gateway.getPool();
  }

  private async queryWithRetry<T>(
    sql: string,
    params?: unknown[],
    opts?: WarehouseQueryOptions,
  ): Promise<T> {
    return this.gateway.queryWithRetry<T>(sql, params, opts);
  }

  async onModuleDestroy(): Promise<void> {
    await this.gateway.destroy();
  }

  async getStreamersByOperator(
    operatorName: string,
    keyword?: string,
  ): Promise<{ items: ExternalStreamerItem[]; hasAllAccess: boolean }> {
    if (!this.getPool() && this.localStreamerService) {
      return this.localStreamerService.findByOperator(operatorName, keyword);
    }
    return fetchStreamersByOperator(this.warehouseDeps, operatorName, keyword);
  }

  async getStreamersByGroup(
    groupLeaderName: string,
    keyword?: string,
  ): Promise<{ items: ExternalStreamerItem[]; available: boolean }> {
    if (!this.getPool() && this.localStreamerService) {
      return this.localStreamerService.findByGroup(groupLeaderName, keyword);
    }
    return fetchStreamersByGroup(this.warehouseDeps, groupLeaderName, keyword);
  }

  async getOperatorGroupMap(sphIds: string[]): Promise<Map<string, string>> {
    return fetchOperatorGroupMap(
      this.warehouseDeps,
      this.operatorGroupCacheState,
      sphIds,
    );
  }

  async getAccountLiveHistory(
    nickname: string,
  ): Promise<Array<{ sphId: string; lastValidLive: string | null }>> {
    return fetchAccountLiveHistory(this.warehouseDeps, nickname);
  }

  async getLiveDurationMap(sphIds: string[], date: string) {
    return fetchLiveDurationMap(this.warehouseDeps, sphIds, date);
  }

  async getLiveDurationMapStrict(sphIds: string[], date: string) {
    return fetchLiveDurationMapStrict(this.warehouseDeps, sphIds, date);
  }

  async isDailyLiveDataReady(
    date: string,
    minActiveStreamers = Number(process.env.EXTERNAL_LIVE_READY_MIN_ACTIVE ?? '300'),
  ): Promise<boolean> {
    return fetchIsDailyLiveDataReady(this.warehouseDeps, date, minActiveStreamers);
  }

  async getLiveDuration(sphId: string, date: string) {
    return fetchLiveDuration(this.warehouseDeps, sphId, date);
  }

  async getLiveScoreMap(
    sphIds: string[],
    lateCountMap?: Map<string, number>,
    referenceDate?: string,
    opts?: WarehouseQueryOptions,
  ): Promise<Map<string, LiveScoreItem>> {
    if (!this.getPool() && this.localStreamerService) {
      return this.localStreamerService.getScoreMap(sphIds, lateCountMap);
    }
    return fetchLiveScoreMap(
      this.warehouseDeps,
      this.liveScoreCacheState,
      sphIds,
      lateCountMap,
      referenceDate,
      opts,
    );
  }

  async getAllLiveScores(
    lateCountMap?: Map<string, number>,
    referenceDate?: string,
  ): ReturnType<typeof fetchAllLiveScores> {
    return fetchAllLiveScores(this.warehouseDeps, lateCountMap, referenceDate);
  }

  /** 本周流水榜（委托给排行取数层） */
  async getWeeklyRevenueRanking(
    limit = 50,
    weekMonday?: string,
    sphIds?: string[],
  ): ReturnType<typeof fetchWeeklyRevenueRanking> {
    return fetchWeeklyRevenueRanking(this.warehouseDeps, limit, weekMonday, sphIds);
  }

  /** 任意区间全量聚合（委托给排行取数层） */
  async getStreamerRangeRanking(
    params: StreamerRangeRankingParams,
  ): ReturnType<typeof fetchStreamerRangeRanking> {
    return fetchStreamerRangeRanking(this.warehouseDeps, params);
  }

  /**
   * 数仓是否已配置（`EXTERNAL_MYSQL_*`）。
   * 供直播墙等不经 `getRevenueDurationRangeMap` 的路径（或空排班日）显式感知数仓配置态。
   */
  isWarehouseConfigured(): boolean {
    return this.getPool() !== null;
  }

  async getOperatorGroupMembers(): ReturnType<typeof fetchOperatorGroupMembers> {
    return fetchOperatorGroupMembers(this.warehouseDeps);
  }

  /**
   * 运营→组映射的缓存视图：带可用性信号 + 单条目短缓存（成功 10 分钟 / 失败负缓存 60 秒）。
   */
  async getOperatorGroupMembersCached(): Promise<{
    map: Map<string, string>;
    available: boolean;
  }> {
    if (!this.getPool() && this.localStreamerService) {
      return this.localStreamerService.getOperatorGroupMembers();
    }
    const cached = this.operatorGroupMembersCache;
    if (cached && cached.expireAt > Date.now()) {
      return { map: cached.map, available: cached.available };
    }
    const result = await fetchOperatorGroupMembersWithStatus(this.warehouseDeps);
    this.operatorGroupMembersCache = {
      map: result.map,
      available: result.available,
      expireAt: Date.now() + (result.available ? 10 * 60 * 1000 : 60 * 1000),
    };
    return { map: result.map, available: result.available };
  }

  async getStreamerOperatorMap(
    sphIds: string[],
  ): ReturnType<typeof fetchStreamerOperatorMap> {
    return fetchStreamerOperatorMap(this.warehouseDeps, sphIds);
  }

  async getOperatorNameBySphId(
    sphId: string,
  ): ReturnType<typeof fetchOperatorNameBySphId> {
    return fetchOperatorNameBySphId(this.warehouseDeps, sphId);
  }

  async getRevenueDurationMap(
    sphIds: string[],
    startDate: string,
    endDate: string,
  ): Promise<Map<string, ScheduleMetricValue>> {
    return fetchRevenueDurationMap(this.warehouseDeps, sphIds, startDate, endDate);
  }

  async getWarehouseFreshness(): ReturnType<typeof fetchWarehouseFreshness> {
    return fetchWarehouseFreshness(this.warehouseDeps);
  }

  async getDailyRevenueMap(
    sphIds: string[],
    date: string,
  ): ReturnType<typeof fetchDailyRevenueMap> {
    return fetchDailyRevenueMap(this.warehouseDeps, sphIds, date);
  }

  async getRevenueDurationRangeMap(
    sphIds: string[],
    dates: string[],
  ): Promise<{
    map: Map<string, ScheduleMetricValue>;
    degraded: boolean;
  }> {
    return fetchRevenueDurationRangeMap(
      this.warehouseDeps,
      this.scheduleMetricCacheState,
      sphIds,
      dates,
    );
  }

  async searchStreamers(
    keyword: string,
    limit = 50,
  ): Promise<ExternalStreamerItem[]> {
    if (!this.getPool() && this.localStreamerService) {
      return this.localStreamerService.search(keyword, limit);
    }
    return fetchSearchStreamers(this.warehouseDeps, keyword, limit);
  }

  async getDiagnostics() {
    return this.gateway.getDiagnostics();
  }
}
