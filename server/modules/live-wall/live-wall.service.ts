import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { and, asc, eq, gte, inArray, isNull, lte, notInArray } from 'drizzle-orm';
import { liveBooking, liveRoom } from '@server/database/schema';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { ACTIVE_LIVE_BOOKING_STATUSES, REPLACED_LIVE_BOOKING_STATUS } from '@shared/booking-status';
import { getBeijingDateStr, getBeijingHour, getCurrentWeekMonday, shiftDateStr } from '@shared/booking-window';
import {
  buildLiveWallRooms,
  buildWeeklyRankItems,
  liveWallBookingDates,
  type LiveWallBookingDescriptor,
  type LiveWallResponse,
  type LiveWallWeeklyRankMetric,
  type LiveWallWeeklyRankResponse,
  type StreamerWeekDetailResponse,
  type WeeklyRankBookedStreamer,
  type WeeklyRankWarehouseRow,
} from '@shared/live-wall';
import { resolveSettlement } from '@shared/streamer-rank';
import { isPlaceholderSphId } from '@shared/live-booking';
import type { BookingType, LiveBookingStatus } from '@shared/api.interface';
import { durationHours, isBookingOccupyingHour } from '@shared/time-interval';
import { normalizeRoomName } from '@shared/room-name';

/**
 * 直播间大屏的读服务。
 *
 * 三条边界（ADR-0001 只看预约；画面降级边界见 ADR-0020；合成/榜单口径见 ADR-0025）：
 * 1. **只看预约**：占用判定复用 `shared/live-wall.ts`，本服务不重复实现，也不引入任何
 *    「真实在播」判断——那需要外部观测源，v1 没有。
 * 2. **降级不报错**：数仓不可用只置 `degraded.metrics`，房间与预约照常返回。大屏的价值
 *    主要来自「此刻哪间是谁」，指标缺失不该让整块墙白屏。
 * 3. **不抹零**：数仓无记录时指标保持 `null`，由前端显示「—」。
 */
@Injectable()
export class LiveWallService {
  private readonly logger = new Logger(LiveWallService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly externalStreamer: ExternalStreamerService,
  ) {}

  /** 房间墙首屏：一个请求打满 */
  async getWall(now: Date = new Date()): Promise<LiveWallResponse> {
    const today = getBeijingDateStr(now);
    const currentHour = getBeijingHour(now);
    const dates = liveWallBookingDates(today);

    // 只画启用中的房间：停用的房间不再出现在大屏上（与排班网格同口径）
    const rooms = await this.db
      .select({
        id: liveRoom.id,
        name: liveRoom.name,
        floor: liveRoom.floor,
        sortOrder: liveRoom.sortOrder,
      })
      .from(liveRoom)
      .where(and(eq(liveRoom.active, true), isNull(liveRoom.deletedAt)))
      .orderBy(asc(liveRoom.sortOrder));
    const normalizedRooms = rooms.map((r) => ({ ...r, name: normalizeRoomName(r.name) }));

    if (normalizedRooms.length === 0) {
      return {
        generatedAt: now.toISOString(),
        today,
        currentHour,
        rooms: [],
        degraded: { metrics: false },
      };
    }

    const bookingRows = await this.db
      .select({
        id: liveBooking.id,
        roomId: liveBooking.roomId,
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        streamerNickname: liveBooking.streamerNickname,
        streamerSphId: liveBooking.streamerSphId,
        operatorName: liveBooking.operatorName,
        bookingType: liveBooking.bookingType,
        status: liveBooking.status,
      })
      .from(liveBooking)
      .where(
        and(
          inArray(liveBooking.bookingDate, dates),
          inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        ),
      );

    // varchar 列读回来是 string（与其它模块同做法）：在边界处收窄为域联合。
    // 窄化是安全的——查询已用 ACTIVE_LIVE_BOOKING_STATUSES 过滤过 status
    const bookings: LiveWallBookingDescriptor[] = bookingRows.map((b) => ({
      ...b,
      bookingType: b.bookingType as BookingType,
      status: b.status as LiveBookingStatus,
    }));

    // 只为「此刻可能占用格子」的主播查今日指标：其余主播的数值画不出来，不必查
    const occupantSphIds = [
      ...new Set(
        bookings
          .filter((b) =>
            isBookingOccupyingHour(b.bookingDate, b.startHour, b.endHour, today, currentHour),
          )
          .map((b) => b.streamerSphId)
          .filter(Boolean),
      ),
    ];

    const { metrics: todayMetrics, metricsDegraded } = await this.loadMetrics({
      sphIds: occupantSphIds,
      dates: [today],
      groupBy: 'sphId',
    });
    if (metricsDegraded) {
      this.logger.warn('数仓指标不可用：大屏按「无数据」渲染，房间与预约不受影响');
    }

    return {
      generatedAt: now.toISOString(),
      today,
      currentHour,
      rooms: buildLiveWallRooms({
        rooms: normalizedRooms,
        bookings,
        today,
        hour: currentHour,
        todayMetrics,
      }),
      degraded: { metrics: metricsDegraded },
    };
  }

  /**
   * 单个主播的本周预约 + 逐场指标（大屏抽屉与周期榜行内展开共用）。
   *
   * 取消场次仍然列出（事后解释「那天为什么没播」需要它），但不计入 totals：
   * 合计算的是「本周实际发生了什么」，不是「本周被排了多少」。
   */
  async getStreamerWeek(
    sphId: string,
    weekStartInput?: string,
  ): Promise<StreamerWeekDetailResponse> {
    const weekStart = weekStartInput ?? getCurrentWeekMonday();
    const weekEnd = shiftDateStr(weekStart, 6);
    const dates = Array.from({ length: 7 }, (_, i) => shiftDateStr(weekStart, i));

    const rows = await this.db
      .select({
        id: liveBooking.id,
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        operatorName: liveBooking.operatorName,
        status: liveBooking.status,
        roomName: liveRoom.name,
      })
      .from(liveBooking)
      .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
      .where(
        and(
          eq(liveBooking.streamerSphId, sphId),
          inArray(liveBooking.bookingDate, dates),
          // 「被替换」是系统内部事实，不占本周叙事；取消要保留
          notInArray(liveBooking.status, [REPLACED_LIVE_BOOKING_STATUS]),
        ),
      )
      .orderBy(asc(liveBooking.bookingDate), asc(liveBooking.startHour));

    const { metrics: dateMetrics, metricsDegraded } = await this.loadMetrics({
      sphIds: [sphId],
      dates,
      groupBy: 'date',
    });

    const bookings = rows.map((row) => ({
      id: row.id,
      bookingDate: row.bookingDate,
      roomName: normalizeRoomName(row.roomName ?? ''),
      startHour: row.startHour,
      endHour: row.endHour,
      operatorName: row.operatorName,
      status: row.status as StreamerWeekDetailResponse['bookings'][number]['status'],
      revenue: dateMetrics.get(row.bookingDate)?.revenue ?? null,
      duration: dateMetrics.get(row.bookingDate)?.duration ?? null,
    }));

    // 合计按日期去重（数仓是「主播 × 日期」粒度），且只算非取消场次
    const countedDates = new Set<string>();
    let revenue = 0;
    let duration = 0;
    let bookedHours = 0;
    let count = 0;
    for (const item of bookings) {
      if (item.status === 'cancelled') continue;
      count += 1;
      bookedHours += durationHours(item.startHour, item.endHour);
      if (countedDates.has(item.bookingDate)) continue;
      countedDates.add(item.bookingDate);
      revenue += item.revenue ?? 0;
      duration += item.duration ?? 0;
    }

    return {
      weekStart,
      weekEnd,
      bookings,
      totals: {
        revenue: Math.round(revenue * 100) / 100,
        duration: Math.round(duration * 100) / 100,
        bookedHours: Math.round(bookedHours * 100) / 100,
        count,
      },
      degraded: { metrics: metricsDegraded },
    };
  }

  /**
   * 大屏子页「本周榜单」（第三套口径，见 ADR-0025：与周期榜、旧周榜都不同）。
   *
   * 口径：
   * - 上榜资格 = 本周有**有效预约**（confirmed / pending_approval）的去重主播；
   *   cancelled / replaced 不上榜，占位 sphId（TRIAL 等哨兵值）不是可解析身份，同样排除。
   * - 排名依据 = 数仓区间聚合（实播口径），按 `metric` 排序，两个指标都随身携带；
   *   名单多大就查多大（limit = 名单长度）：榜是 scope 完整的，不多不少正好本周预约过的人。
   * - 降级 = 绝不折算（对齐 ADR-0021 纪律）：数仓不可用 → `degraded: true` + 空 items，
   *   「数据源不可用」与「本周没人预约」是两种不同的空态。
   * - 名单内数仓无记录的人保留在榜、指标为 null（合成规则单源在 `buildWeeklyRankItems`）。
   */
  async getWeeklyRank(
    metric: LiveWallWeeklyRankMetric = 'revenue',
    now: Date = new Date(),
  ): Promise<LiveWallWeeklyRankResponse> {
    const today = getBeijingDateStr(now);
    const weekStart = getCurrentWeekMonday(now);
    const weekEnd = shiftDateStr(weekStart, 6);
    const { settledThrough, isPartial } = resolveSettlement(weekEnd, today);

    const bookedRows = await this.db
      .selectDistinct({
        sphId: liveBooking.streamerSphId,
        nickname: liveBooking.streamerNickname,
      })
      .from(liveBooking)
      .where(
        and(
          gte(liveBooking.bookingDate, weekStart),
          lte(liveBooking.bookingDate, weekEnd),
          inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        ),
      );

    // 同一 sphId 可能因历史昵称不同出现多行：先按 (sphId, nickname) 排序再首见即定，
    // 保证同一份数据永远得到同一个昵称（合成函数按列表顺序去重）
    const booked: WeeklyRankBookedStreamer[] = bookedRows
      .filter((row) => Boolean(row.sphId) && !isPlaceholderSphId(row.sphId))
      .sort(
        (a, b) =>
          a.sphId.localeCompare(b.sphId) ||
          a.nickname.localeCompare(b.nickname, 'zh-CN'),
      )
      .map((row) => ({ sphId: row.sphId, nickname: row.nickname || row.sphId }));

    if (booked.length === 0) {
      // 本周没有有效预约：这是「没人上榜」，不是降级——不需要也不该去打数仓
      return {
        metric,
        weekStart,
        weekEnd,
        scope: 'booked_this_week',
        items: [],
        metricAsOf: now.toISOString(),
        settledThrough,
        isPartial,
        degraded: false,
      };
    }

    const { items, failed } = await this.externalStreamer.getStreamerRangeRanking({
      startDate: weekStart,
      endDate: weekEnd,
      metric,
      limit: booked.length,
      sphIds: booked.map((person) => person.sphId),
    });

    if (failed || !this.externalStreamer.isWarehouseConfigured()) {
      this.logger.warn(`本周榜单取数失败（${weekStart}~${weekEnd}）：按「数据源不可用」返回`);
      return {
        metric,
        weekStart,
        weekEnd,
        scope: 'booked_this_week',
        items: [],
        metricAsOf: now.toISOString(),
        settledThrough,
        isPartial,
        degraded: true,
      };
    }

    // 与旧周榜同精度：流水取整到元，时长保留两位（合成函数约定「传入前已取整」）
    const warehouse: WeeklyRankWarehouseRow[] = items
      .filter((row) => Boolean(row.sphId))
      .map((row) => ({
        sphId: row.sphId,
        revenue: Math.round(row.revenue),
        duration: Math.round(row.duration * 100) / 100,
      }));

    return {
      metric,
      weekStart,
      weekEnd,
      scope: 'booked_this_week',
      items: buildWeeklyRankItems(booked, warehouse, metric),
      metricAsOf: now.toISOString(),
      settledThrough,
      isPartial,
      degraded: false,
    };
  }

  /**
   * 指标查询：一批主播 × 一批日期 → 流水与时长。
   *
   * 两个调用点只差「结果按哪一维收」：房间视图按 sphId 收当天，抽屉按 date 收单主播的多天。
   * 原先各写一份，连「未配置数仓也要算降级」的判断都抄了两遍——两处口径分开漂移只是时间问题。
   *
   * `getRevenueDurationRangeMap` 在未配置数仓且入参非空时已返回 `degraded: true`；
   * 此处保留 `|| !this.externalStreamer.isWarehouseConfigured()` 双保险，确保未接数仓不会被渲染成「0 流水」。
   */
  private async loadMetrics(input: {
    sphIds: string[];
    dates: string[];
    /** 结果 Map 的键：按主播收当天，或按日期收单个主播 */
    groupBy: 'sphId' | 'date';
  }): Promise<{
    metrics: Map<string, { revenue: number | null; duration: number | null }>;
    metricsDegraded: boolean;
  }> {
    const metrics = new Map<
      string,
      { revenue: number | null; duration: number | null }
    >();
    const { sphIds, dates, groupBy } = input;
    if (sphIds.length === 0 || dates.length === 0) {
      return { metrics, metricsDegraded: false };
    }

    const { map, degraded } = await this.externalStreamer.getRevenueDurationRangeMap(
      sphIds,
      dates,
    );
    for (const sphId of sphIds) {
      for (const date of dates) {
        const value = map.get(`${sphId}|${date}`);
        if (!value) continue;
        metrics.set(groupBy === 'sphId' ? sphId : date, {
          revenue: value.revenue,
          duration: value.duration,
        });
      }
    }
    return {
      metrics,
      metricsDegraded: degraded || !this.externalStreamer.isWarehouseConfigured(),
    };
  }
}
