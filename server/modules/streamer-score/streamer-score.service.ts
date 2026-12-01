import { Injectable, Inject, Logger, BadRequestException } from '@nestjs/common';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@server/platform';
import { streamerScore, liveBooking, streamerWeeklyRevenue, warehouseSyncState } from '@server/database/schema';
import { eq, desc, count, sql, and, gte, lte, lt, inArray, or, ilike } from 'drizzle-orm';
import {
  ExternalStreamerService,
  type ExternalStreamerItem,
} from '@server/modules/external-streamer/external-streamer.service';
import { getCurrentWeekMonday } from '@shared/booking-window';
import {
  computeStreamerCompositeScore,
  WAREHOUSE_SYNC_DATASETS,
  type ImportScoresItem,
  type ImportScoresResponse,
  type TriggerWarehouseSyncResponse,
  type WarehouseSyncDataset,
  type DashboardResponse,
  type DashboardRanking,
  type DailyStat,
  type WeeklyRevenueRanking,
  type OperatorGroupDashboardResponse,
  resolveSnapshotRevenueMonth,
} from '@shared/streamer-score';
import type { StreamerOption } from '@shared/makeup-booking';
import {
  fetchOperatorGroupStats,
  fetchStreamerRank,
  fetchWeeklyRevenue,
} from './streamer-score-rank';
import {
  type StreamerRankDimension,
  type StreamerRankMetric,
  type StreamerRankResponse,
} from '@shared/streamer-rank';


type DatasetSyncResult = {
  success: boolean;
  updatedCount: number;
  message: string;
};

@Injectable()
export class StreamerScoreService {
  private readonly logger = new Logger(StreamerScoreService.name);
  /** 周期榜结果缓存：年榜一次扫描 365 天，10 分钟内重复打开不该再打数仓 */
  private readonly streamerRankCache = new Map<
    string,
    { value: StreamerRankResponse; expireAt: number }
  >();

  /** 探查节流间隔：10:00-15:30 窗口内 30 分钟 cron 触发，实际探查间隔至少 90 分钟 */
  private static readonly PROBE_INTERVAL_MS = 90 * 60 * 1000;

  /** 手动全量同步是否在后台执行中（进程内单实例部署，不需要跨进程锁） */
  private manualSyncInFlight = false;

  private static readonly PROBE_STATE_ID = 'default';

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly externalStreamer: ExternalStreamerService,
  ) {}

  /** 自动建档与改名自动跟随（防误杀：同步数仓真实评分，严禁写死 0 分） */
  async ensureExists(
    sphId: string,
    nickname: string,
    operator?: string,
  ): Promise<void> {
    const cleanSphId = sphId?.trim();
    if (!cleanSphId || cleanSphId === 'TRIAL' || cleanSphId === 'NEW_STREAMER') return;
    const cleanNickname = nickname?.trim() || cleanSphId;

    const existing = await this.db
      .select({ id: streamerScore.id, nickname: streamerScore.nickname })
      .from(streamerScore)
      .where(eq(streamerScore.sphId, cleanSphId))
      .limit(1);

    if (existing.length > 0) {
      // 存在则只更新最新昵称（改名自动跟随，保留原有考勤与评分）
      if (cleanNickname && existing[0].nickname !== cleanNickname) {
        await this.db
          .update(streamerScore)
          .set({ nickname: cleanNickname, updatedAt: new Date() })
          .where(eq(streamerScore.sphId, cleanSphId));
      }
      return;
    }

    // 首次建档：尝试从数仓同步真实评分与等级，严禁写死 0 分
    let compositeScore = 60;
    let grade = 'B';
    const monthlyRevenue = 0;
    try {
      const scoreMap = await this.externalStreamer.getLiveScoreMap([cleanSphId]);
      const info = scoreMap.get(cleanSphId);
      if (info) {
        compositeScore = info.score;
        grade = info.grade;
      }
    } catch {
      // 外部不可用时使用安全默认值
    }

    await this.db
      .insert(streamerScore)
      .values({
        sphId: cleanSphId,
        nickname: cleanNickname,
        operator: operator?.trim() || '未知',
        deductionRate: '0',
        compositeScore: String(compositeScore),
        grade,
        monthlyRevenue: String(monthlyRevenue),
        lateCount: 0,
        onTimeCount: 0,
      })
      .onConflictDoNothing();
  }

  /**
   * 主播候选列表。
   *
   * `scope.groupLeaderName` 非空时走**组内范围**：数仓组名包含该姓名的主播全集
   * （线上调试组长组长甲的口径）。组内主播大多没有本地评分档案，因此不能复用
   * 「先查 streamer_score 再穿透」的路径——那会把没被预约过的组员挡在下拉之外。
   * 组查询不可用时回退既有全量口径，避免数仓抖一下就让页面空掉。
   */
  async listStreamers(
    keyword?: string,
    scope?: { groupLeaderName?: string },
  ): Promise<{ items: StreamerOption[]; total: number }> {
    const leader = (scope?.groupLeaderName ?? '').trim();
    if (leader) {
      const group = await this.externalStreamer.getStreamersByGroup(leader, keyword);
      if (group.available) {
        const items = await this.attachLocalScores(group.items);
        return { items, total: items.length };
      }
      this.logger.warn(
        `组长「${leader}」的组内主播查询不可用，回退全量主播搜索`,
      );
    }

    const kw = (keyword ?? '').trim();
    // 服务端过滤 + LIMIT：列表仅返回前 200，避免全量 2 万+ 传输与渲染卡顿
    // LIKE 通配符转义（\、%、_）：与 admin-schedule 搜索同口径，避免输入被当作通配符放大匹配
    const like = `%${kw.replace(/([%_\\])/g, '\\$1')}%`;
    const kwCond = kw
      ? or(ilike(streamerScore.nickname, like), ilike(streamerScore.sphId, like))
      : undefined;
    const rows = await this.db
      .select({
        id: streamerScore.id,
        nickname: streamerScore.nickname,
        sphId: streamerScore.sphId,
        compositeScore: streamerScore.compositeScore,
        grade: streamerScore.grade,
        lateCount: streamerScore.lateCount,
        onTimeCount: streamerScore.onTimeCount,
      })
      .from(streamerScore)
      .where(kwCond)
      .orderBy(desc(streamerScore.compositeScore))
      .limit(200);

    const totalRows = await this.db
      .select({ total: count() })
      .from(streamerScore)
      .where(kwCond);
    const total = Number(totalRows[0]?.total ?? 0);

    const localItems: StreamerOption[] = rows.map((r: typeof rows[number]) => ({
      id: r.id,
      nickname: r.nickname,
      sphId: r.sphId,
      compositeScore: Number(r.compositeScore),
      grade: r.grade,
      lateCount: Number(r.lateCount),
      onTimeCount: Number(r.onTimeCount),
    }));

    if (!kw) {
      return { items: localItems, total };
    }

    const localMatched = localItems;

    // 如果关键词本地未命中或数量少，穿透数仓搜索全量主播并自动建档
    if (localMatched.length < 10) {
      try {
        const extItems = await this.externalStreamer.searchStreamers(kw);
        const existingSphIds = new Set(localItems.map((s) => s.sphId));
        const createdItems: Array<{ sphId: string; nickname: string }> = [];
        for (const ext of extItems) {
          if (!existingSphIds.has(ext.sphId)) {
            await this.ensureExists(ext.sphId, ext.nickname);
            existingSphIds.add(ext.sphId);
            createdItems.push({ sphId: ext.sphId, nickname: ext.nickname });
          }
        }
        // 建档后回查真实评分与 DB id，避免返回写死的默认分与伪 id
        if (createdItems.length > 0) {
          const createdRows = await this.db
            .select({
              id: streamerScore.id,
              sphId: streamerScore.sphId,
              compositeScore: streamerScore.compositeScore,
              grade: streamerScore.grade,
              lateCount: streamerScore.lateCount,
              onTimeCount: streamerScore.onTimeCount,
            })
            .from(streamerScore)
            .where(
              inArray(
                streamerScore.sphId,
                createdItems.map((i) => i.sphId),
              ),
            );
          const createdMap = new Map(createdRows.map((r) => [r.sphId, r]));
          for (const item of createdItems) {
            const r = createdMap.get(item.sphId);
            if (!r) continue;
            localMatched.push({
              id: r.id,
              nickname: item.nickname,
              sphId: item.sphId,
              compositeScore: Number(r.compositeScore),
              grade: r.grade,
              lateCount: Number(r.lateCount),
              onTimeCount: Number(r.onTimeCount),
            });
          }
        }
      } catch (e) {
        this.logger.warn(`穿透数仓搜索主播失败: ${(e as Error).message}`);
      }
    }

    return { items: localMatched, total };
  }

  /**
   * 组内主播补本地评分档案。
   *
   * 组员里大量是「从未被预约过」的主播，`streamer_score` 没有行，也不会为了一次下拉
   * 逐条穿透数仓建档（那是 N 次外部查询）。缺失时给中性兜底值：排序仍由数仓昵称决定，
   * 下拉项只消费 nickname/sphId/直播间，评分不参与展示与判权，兜底不会误导业务。
   */
  private async attachLocalScores(
    items: ExternalStreamerItem[],
  ): Promise<StreamerOption[]> {
    if (items.length === 0) return [];
    const sphIds = [
      ...new Set(items.map((i) => (i.sphId ?? '').trim()).filter(Boolean)),
    ];
    const rows =
      sphIds.length > 0
        ? await this.db
            .select({
              id: streamerScore.id,
              sphId: streamerScore.sphId,
              compositeScore: streamerScore.compositeScore,
              grade: streamerScore.grade,
              lateCount: streamerScore.lateCount,
              onTimeCount: streamerScore.onTimeCount,
            })
            .from(streamerScore)
            .where(inArray(streamerScore.sphId, sphIds))
        : [];
    const localMap = new Map(rows.map((r) => [r.sphId, r]));

    return items.map((item) => {
      const local = localMap.get(item.sphId);
      return {
        // 未建档的主播没有本地 uuid；id 仅作列表键使用，用 SphID 兜底
        id: local?.id ?? item.sphId,
        nickname: item.nickname,
        sphId: item.sphId,
        compositeScore: local ? Number(local.compositeScore) : 0,
        grade: local?.grade ?? 'B',
        lateCount: local ? Number(local.lateCount) : 0,
        onTimeCount: local ? Number(local.onTimeCount) : 0,
      };
    });
  }

  async getStreamerScore(sphId: string): Promise<{
    nickname: string;
    compositeScore: number;
    grade: string;
    monthlyRevenue: number;
  }> {
    const rows = await this.db
      .select({
        nickname: streamerScore.nickname,
        compositeScore: streamerScore.compositeScore,
        grade: streamerScore.grade,
        monthlyRevenue: streamerScore.monthlyRevenue,
      })
      .from(streamerScore)
      .where(eq(streamerScore.sphId, sphId));

    if (rows.length === 0) {
      return { nickname: '', compositeScore: 0, grade: '', monthlyRevenue: 0 };
    }
    const r = rows[0];
    return {
      nickname: r.nickname,
      compositeScore: Number(r.compositeScore),
      grade: r.grade,
      monthlyRevenue: Number(r.monthlyRevenue),
    };
  }

  async importScores(items: ImportScoresItem[]): Promise<ImportScoresResponse> {
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('导入数据为空');
    }

    // 行级校验：第 1 行为表头，数据从第 2 行起
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const rowNo = i + 2;
      if (!item?.nickname?.trim() || !item?.sphId?.trim() || !item?.operator?.trim()) {
        throw new BadRequestException('第 ' + rowNo + ' 行：昵称 / SPH ID / 运营不能为空');
      }
      if (
        !Number.isFinite(item.deductionRate) ||
        item.deductionRate < 0 ||
        item.deductionRate > 1
      ) {
        throw new BadRequestException(
          '第 ' + rowNo + ' 行：降点比例必须为 0-1 之间的小数（如 0.05 表示 5%）',
        );
      }
      if (!Number.isFinite(item.monthlyRevenue) || item.monthlyRevenue < 0) {
        throw new BadRequestException('第 ' + rowNo + ' 行：本月流水必须为非负数字');
      }
    }

    let updatedCount = 0;
    await this.db.transaction(async (tx) => {
      for (const item of items) {
        const compositeScore = this.calculateScore(item.monthlyRevenue, item.deductionRate);
        const grade = this.calculateGrade(compositeScore);
        await tx
          .insert(streamerScore)
          .values({
            nickname: item.nickname.trim(),
            sphId: item.sphId.trim(),
            operator: item.operator.trim(),
            deductionRate: String(item.deductionRate),
            monthlyRevenue: String(item.monthlyRevenue),
            compositeScore: String(compositeScore),
            grade,
          })
          .onConflictDoUpdate({
            target: streamerScore.sphId,
            set: {
              nickname: item.nickname.trim(),
              operator: item.operator.trim(),
              deductionRate: String(item.deductionRate),
              monthlyRevenue: String(item.monthlyRevenue),
              compositeScore: String(compositeScore),
              grade,
              updatedAt: new Date(),
            },
          });
        updatedCount += 1;
      }
    });

    this.logger.log('导入完成，更新 ' + updatedCount + ' 条记录');
    return { success: true, updatedCount, message: '成功更新 ' + updatedCount + ' 条主播评分数据' };
  }

  async getDashboard(startDate?: string, endDate?: string): Promise<DashboardResponse> {
    // 数据看板排名：读本地 streamer_score 主表（由每日 05:30 自动化任务从数仓同步更新）
    // 预览与线上读同一张表，保证两边数据一致，且不实时压数仓
    const rows = await this.db
      .select()
      .from(streamerScore)
      .orderBy(desc(streamerScore.compositeScore))
      .limit(200);

    const rankings: DashboardRanking[] = rows.map((r, idx) => ({
      sphId: r.sphId,
      nickname: r.nickname || r.sphId,
      compositeScore: Number(r.compositeScore ?? 0),
      monthlyRevenue: Number(r.monthlyRevenue ?? 0),
      grade: (r.grade as DashboardRanking['grade']) || 'B',
      rank: idx + 1,
    }));

    const dailyStats = await this.getDailyStats(startDate, endDate);
    const [scoreSyncState] = await this.db
      .select({ lastSyncAt: warehouseSyncState.lastSyncAt })
      .from(warehouseSyncState)
      .where(eq(warehouseSyncState.id, 'scores'))
      .limit(1);

    return {
      rankings,
      dailyStats,
      // 月流水快照的口径是「上一个自然月」，取同步时刻而非读取时刻，避免跨月标签错位
      revenueMonth: resolveSnapshotRevenueMonth(
        scoreSyncState?.lastSyncAt ?? null,
      ),
    };
  }

  /**
   * 从外部数仓拉取近 30 天聚合评分并落库 streamer_score。
   * 每日自动化任务与管理员手动触发共用；迟到次数等考勤字段保留本地值不覆盖。
   */
  async syncScoresFromWarehouse(): Promise<ImportScoresResponse> {
    const lateRows = await this.db
      .select({ sphId: streamerScore.sphId, lateCount: streamerScore.lateCount })
      .from(streamerScore);
    const lateCountMap = new Map(
      lateRows.map((s) => [s.sphId, Number(s.lateCount ?? 0)]),
    );

    const allScores = await this.externalStreamer.getAllLiveScores(lateCountMap);
    if (allScores.size === 0) {
      this.logger.warn('数仓未返回评分数据，本次同步跳过');
      return { success: false, updatedCount: 0, message: '数仓未返回数据，本次未同步' };
    }

    // 责任运营：取数仓主播列表近 90 天最新运营名；查不到的保留占位值
    const operatorMap = await this.externalStreamer.getStreamerOperatorMap(
      [...allScores.keys()],
    );

    const now = new Date();
    const values = [...allScores.entries()].map(([sphId, info]) => ({
      sphId,
      nickname: (info.nickname || sphId).slice(0, 100),
      operator: operatorMap.get(sphId) ?? '数仓同步',
      deductionRate: '0',
      monthlyRevenue: String(info.monthlyRevenue),
      compositeScore: String(info.score),
      grade: info.grade.slice(0, 1),
      lateCount: info.lateCount,
      onTimeCount: 0,
    }));

    // 分批 upsert：单批 50 条，避免 Drizzle 大批量 insert 构建时栈溢出
    const BATCH_SIZE = 50;
    for (let i = 0; i < values.length; i += BATCH_SIZE) {
      const batch = values.slice(i, i + BATCH_SIZE);
      await this.db
        .insert(streamerScore)
        .values(batch)
        .onConflictDoUpdate({
          target: streamerScore.sphId,
          set: {
            nickname: sql`excluded.nickname`,
            // 占位值不覆盖已有真实运营名（数仓运营查询不可用/无记录时保护存量）
            operator: sql`CASE WHEN excluded.operator = '数仓同步'
              THEN ${streamerScore.operator} ELSE excluded.operator END`,
            monthlyRevenue: sql`excluded.monthly_revenue`,
            compositeScore: sql`excluded.composite_score`,
            grade: sql`excluded.grade`,
            updatedAt: now,
          },
        });
    }

    this.logger.log(
      `数仓同步完成，更新 ${values.length} 条主播评分，责任运营 ${operatorMap.size} 条`,
    );
    return {
      success: true,
      updatedCount: values.length,
      message: '成功同步 ' + values.length + ' 条主播评分',
    };
  }

  /**
   * 从外部数仓拉取本周（周一到周日）全量主播周流水并落库 streamer_weekly_revenue。
   * 仅保留当前周数据，旧周快照清理；与评分同步共用。同步后看板读本地表。
   */
  async syncWeeklyRevenueFromWarehouse(): Promise<{
    success: boolean;
    count: number;
    message: string;
  }> {
    const monday = getCurrentWeekMonday();

    // 清理旧周快照，仅保留当前周
    await this.db
      .delete(streamerWeeklyRevenue)
      .where(lt(streamerWeeklyRevenue.weekStart, monday));

    const list = await this.externalStreamer.getWeeklyRevenueRanking(
      100000,
      monday,
    );
    if (list.length === 0) {
      this.logger.warn('数仓未返回周流水数据，本次周流水同步跳过');
      return { success: false, count: 0, message: '数仓未返回周流水数据' };
    }

    const now = new Date();
    const values = list.map((r) => ({
      sphId: r.sphId,
      nickname: (r.nickname || r.sphId).slice(0, 100),
      weekStart: monday,
      weeklyRevenue: String(r.weeklyRevenue),
      weeklyDuration: String(r.weeklyDuration),
      syncedAt: now,
    }));

    // 分批 upsert：单批 50 条，避免 Drizzle 大批量 insert 构建时栈溢出
    const BATCH_SIZE = 50;
    for (let i = 0; i < values.length; i += BATCH_SIZE) {
      const batch = values.slice(i, i + BATCH_SIZE);
      await this.db
        .insert(streamerWeeklyRevenue)
        .values(batch)
        .onConflictDoUpdate({
          target: [streamerWeeklyRevenue.sphId, streamerWeeklyRevenue.weekStart],
          set: {
            nickname: sql`excluded.nickname`,
            weeklyRevenue: sql`excluded.weekly_revenue`,
            weeklyDuration: sql`excluded.weekly_duration`,
            syncedAt: now,
          },
        });
    }

    this.logger.log('周流水同步完成，更新 ' + values.length + ' 条主播');
    return {
      success: true,
      count: values.length,
      message: '成功同步 ' + values.length + ' 条主播周流水',
    };
  }

  /** 手动全量同步与自动探查共用同一执行器；签名只在入口捕获一次。 */
  async syncAllFromWarehouse(): Promise<ImportScoresResponse> {
    const signature = await this.captureWarehouseSignature();
    const { response } = await this.runWarehouseSync(
      WAREHOUSE_SYNC_DATASETS,
      signature,
    );
    if (signature) return response;
    return {
      ...response,
      success: false,
      message: `${response.message}；未捕获数仓签名，后续探查仍会补偿`,
    };
  }

  /**
   * 管理员手动同步：只受理、不等待。
   *
   * 全量同步要写 2.4 万+ 行，同步返回会打穿网关超时（2026-11-06 两次 504），
   * 管理员看到失败后会重复点。改为立即回执，实际进度看 sync-info 的 lastSyncTime。
   */
  triggerManualSyncInBackground(): TriggerWarehouseSyncResponse {
    if (this.manualSyncInFlight) {
      return { accepted: false, message: '数仓同步正在进行中，请稍后再试' };
    }
    this.manualSyncInFlight = true;
    void this.syncAllFromWarehouse()
      .then((result) => {
        this.logger.log(`手动数仓同步完成：${result.message}`);
      })
      .catch((error: unknown) => {
        this.logger.error(
          `手动数仓同步失败：${(error as Error)?.message ?? String(error)}`,
        );
      })
      .finally(() => {
        this.manualSyncInFlight = false;
      });
    return {
      accepted: true,
      message: '已开始后台同步，完成后看板会自动刷新',
    };
  }

  /**
   * 探查数仓是否更新：10:00-15:30 窗口内由 30 分钟 cron 触发，代码按 90 分钟节流；
   * 每个数据集独立比较签名，只有过期的一侧需要补偿。
   */
  async probeWarehouseAndSync(): Promise<void> {
    const probeState = await this.getSyncState(StreamerScoreService.PROBE_STATE_ID);
    const now = new Date();
    if (
      probeState?.lastProbeAt &&
      now.getTime() - probeState.lastProbeAt.getTime() <
        StreamerScoreService.PROBE_INTERVAL_MS
    ) {
      this.logger.log('距上次探查不足 90 分钟，跳过本次探查');
      return;
    }

    await this.touchProbeAt(now);
    const signature = await this.captureWarehouseSignature();
    if (!signature) {
      this.logger.warn('数仓不可用，本次探查未执行同步');
      return;
    }

    const [scoresState, weeklyState] = await Promise.all([
      this.getSyncState('scores'),
      this.getSyncState('weekly_revenue'),
    ]);
    const states = { scores: scoresState, weekly_revenue: weeklyState };
    const staleDatasets = WAREHOUSE_SYNC_DATASETS.filter(
      (dataset) => states[dataset]?.lastSignature !== signature,
    );
    if (staleDatasets.length === 0) {
      this.logger.log(`两侧数仓数据均无更新（签名 ${signature}），跳过同步`);
      return;
    }

    this.logger.log(
      `探查到数仓更新（签名 ${signature}），补偿数据集：${staleDatasets.join(', ')}`,
    );
    const { response } = await this.runWarehouseSync(staleDatasets, signature);
    this.logger.log(`探查触发同步完成：${response.message}`);
  }

  private async captureWarehouseSignature(): Promise<string | null> {
    try {
      const freshness = await this.externalStreamer.getWarehouseFreshness();
      return freshness ? `${freshness.maxDate}|${freshness.rowCount}` : null;
    } catch (error) {
      this.logger.warn(
        `捕获数仓签名失败：${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private async runWarehouseSync(
    datasets: readonly WarehouseSyncDataset[],
    signature: string | null,
  ): Promise<{ response: ImportScoresResponse }> {
    const results = new Map<WarehouseSyncDataset, DatasetSyncResult>();
    for (const dataset of datasets) {
      const result = await this.runDatasetSync(dataset);
      const stateResult = {
        ...result,
        message:
          result.success && !signature
            ? `${result.message}；未捕获签名，下轮仍会补偿`
            : result.message,
      };
      try {
        await this.recordDatasetSync(dataset, signature, stateResult);
        results.set(dataset, stateResult);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.error(`记录 ${dataset} 同步状态失败：${reason}`);
        results.set(dataset, {
          success: false,
          updatedCount: result.updatedCount,
          message: `${result.message}；同步状态记录失败：${reason}`,
        });
      }
    }

    const label = (dataset: WarehouseSyncDataset) =>
      dataset === 'scores' ? '评分' : '周流水';
    return {
      response: {
        success: datasets.every((dataset) => results.get(dataset)?.success === true),
        updatedCount: results.get('scores')?.updatedCount ?? 0,
        message: datasets
          .map((dataset) => `${label(dataset)}：${results.get(dataset)!.message}`)
          .join('；'),
      },
    };
  }

  private async runDatasetSync(
    dataset: WarehouseSyncDataset,
  ): Promise<DatasetSyncResult> {
    try {
      if (dataset === 'scores') return await this.syncScoresFromWarehouse();
      const weekly = await this.syncWeeklyRevenueFromWarehouse();
      return {
        success: weekly.success,
        updatedCount: 0,
        message: weekly.message,
      };
    } catch (error) {
      const label = dataset === 'scores' ? '评分' : '周流水';
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`${label}同步异常：${reason}`);
      return {
        success: false,
        updatedCount: 0,
        message: `${label}同步失败：${reason}`,
      };
    }
  }

  private async getSyncState(
    id: WarehouseSyncDataset | typeof StreamerScoreService.PROBE_STATE_ID,
  ): Promise<typeof warehouseSyncState.$inferSelect | undefined> {
    const rows = await this.db
      .select()
      .from(warehouseSyncState)
      .where(eq(warehouseSyncState.id, id))
      .limit(1);
    return rows[0];
  }

  private async touchProbeAt(now: Date): Promise<void> {
    await this.db
      .insert(warehouseSyncState)
      .values({
        id: StreamerScoreService.PROBE_STATE_ID,
        lastProbeAt: now,
      })
      .onConflictDoUpdate({
        target: warehouseSyncState.id,
        set: { lastProbeAt: now },
      });
  }

  private async recordDatasetSync(
    dataset: WarehouseSyncDataset,
    signature: string | null,
    result: DatasetSyncResult,
  ): Promise<void> {
    const now = new Date();
    const advanceSignature = result.success && signature !== null;
    const status = result.success ? 'success' : 'failed';
    await this.db
      .insert(warehouseSyncState)
      .values({
        id: dataset,
        lastSyncAt: now,
        lastStatus: status,
        lastMessage: result.message,
        ...(advanceSignature ? { lastSignature: signature } : {}),
      })
      .onConflictDoUpdate({
        target: warehouseSyncState.id,
        set: {
          lastSyncAt: now,
          lastStatus: status,
          lastMessage: result.message,
          ...(advanceSignature ? { lastSignature: signature } : {}),
        },
      });
  }

  /**
   * 主播周流水排名（本周周一到周日的流水，外部表聚合）。
   * 仅统计「本周（周一到周日）预约过」的主播：先查主库预约表中本周
   * 存在有效预约（confirmed / pending_approval）的 streamerSphId 集合，
   * 再只对这些主播做外部表本周流水聚合排名。
   */
  /** 周期榜（委托给取数层 `streamer-score-rank`；缓存仍归本实例持有） */
  async getStreamerRank(
    dimension: StreamerRankDimension,
    metric: StreamerRankMetric,
    anchor?: string,
  ): Promise<StreamerRankResponse> {
    return fetchStreamerRank(
      {
        externalStreamer: this.externalStreamer,
        logger: this.logger,
        cache: this.streamerRankCache,
      },
      dimension,
      metric,
      anchor,
    );
  }

  /** 本周流水榜（委托给取数层；口径与周期榜刻意不同，见 ADR-0021） */
  async getWeeklyRevenue(limit = 50): Promise<WeeklyRevenueRanking[]> {
    return fetchWeeklyRevenue(
      { db: this.db, externalStreamer: this.externalStreamer, logger: this.logger },
      limit,
    );
  }

  /** 运营组统计（委托给取数层） */
  async getOperatorGroupStats(
    dimension: 'day' | 'week' | 'month',
    targetDateStr?: string,
  ): Promise<OperatorGroupDashboardResponse> {
    return fetchOperatorGroupStats(
      { db: this.db, externalStreamer: this.externalStreamer },
      dimension,
      targetDateStr,
    );
  }

  private async getDailyStats(startDate?: string, endDate?: string): Promise<DailyStat[]> {
    const conditions = [eq(liveBooking.status, 'confirmed')];
    if (startDate) {
      conditions.push(gte(liveBooking.bookingDate, startDate));
    } else {
      // 缺省时限定近 90 天，避免对 live_booking 全表 GROUP BY
      conditions.push(
        gte(liveBooking.bookingDate, sql`current_date - interval '90 day'`),
      );
    }
    if (endDate) {
      conditions.push(lte(liveBooking.bookingDate, endDate));
    }

    const liveStats = await this.db
      .select({
        date: liveBooking.bookingDate,
        totalBookings: count(),
        activeStreamers: sql<number>`count(distinct ${liveBooking.streamerSphId})`,
      })
      .from(liveBooking)
      .where(and(...conditions))
      .groupBy(liveBooking.bookingDate);

    return liveStats.map((r: typeof liveStats[number]) => ({
      date: r.date,
      totalBookings: Number(r.totalBookings),
      activeStreamers: Number(r.activeStreamers),
    }));
  }



  private calculateScore(monthlyRevenue: number, deductionRate: number): number {
    return computeStreamerCompositeScore({ monthlyRevenue, deductionRate }).score;
  }

  private calculateGrade(score: number): string {
    if (score >= 85) return 'S';
    if (score >= 70) return 'A';
    if (score >= 55) return 'B';
    return 'C';
  }
}
