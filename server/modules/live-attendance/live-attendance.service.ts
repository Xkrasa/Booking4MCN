import { Injectable, Logger, Inject, BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { liveBooking } from '@server/database/schema';
import { streamerMatchCondition } from '@server/common/streamer-match';
import { extractPostgresErrorCode } from '@server/common/utils/postgres-error';
import { isUuid } from '@server/common/utils/is-uuid';
import { AuditService } from '@server/modules/audit/audit.service';
import type { AttendanceWaiverResponse } from '@shared/ban-waiver';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { StreamerScoreService } from '@server/modules/streamer-score/streamer-score.service';
import { getBeijingDateStr } from '@shared/booking-window';
import {
  computeActiveMonthlyBans,
  computeMonthlyBanSummaries,
  getMonthlyBanRangeStart,
  liveBanExemptionKey,
  normalizeLiveAttendanceVerdict,
  type ActiveMonthlyBan,
  type MonthlyBanRecordInput,
} from '@shared/live-attendance';
import type {
  AttendanceCheckResponse,
  AttendanceCheckItem,
  AttendanceVerdict,
  LiveAttendanceListResponse,
  LiveAttendanceUpdateRequest,
  LiveBanViolation,
  LiveBannedStreamerItem,
  StreamerLedgerRecord,
  StreamerLedgerResponse,
} from '@shared/live-attendance';
import { durationHours } from '@shared/time-interval';
import { listLiveAttendanceByDate } from './live-attendance-query';

function addDaysDateStr(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00+08:00');
  const next = new Date(d.getTime() + days * 86400000);
  return getBeijingDateStr(next);
}

/**
 * 考勤自动判定与风控管理服务
 *
 * 规则：直播时长（live_daily_stats.eff_live_duration_hour，同主播聚合求和）
 *      对比预约时长（endHour - startHour，跨午夜 +24）。
 *  - 跨午夜预约：实际直播时长由「当天（targetDate）+ 次日（targetDate+1）」两日求和构成；
 *  - actual >= booked * 0.8      → 无违约（on_time）→ onTimeCount +1
 *  - 0 < actual < booked * 0.8   → 迟到/早退（late）→ lateCount +1
 *  - 无记录 或 actual = 0        → 不来（no_show / breach）
 *
 * 幂等：判定结果写入 attendance_log 表（booking_id 唯一），重复判定同一预约不会重复累加。
 * 仅判定已确认（confirmed）的直播预约；数据按"第二天更新"的节奏对前一天做核验。
 */
@Injectable()
export class LiveAttendanceService {
  private readonly logger = new Logger(LiveAttendanceService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly externalStreamer: ExternalStreamerService,
    private readonly streamerScoreService: StreamerScoreService,
    private readonly auditService?: AuditService,
  ) {}

  /** 按日期查询已确认直播预约及考勤判定列表 */
  async listByDate(date?: string): Promise<LiveAttendanceListResponse> {
    return listLiveAttendanceByDate(this.db, date);
  }

  /** 判定指定日期（默认昨天·北京时间）的直播预约考勤，并自动累加计数 */
  async check(date?: string): Promise<AttendanceCheckResponse> {
    const targetDate = date ?? this.yesterdayBeijing();
    this.logger.log(`考勤判定日期：${targetDate}`);

    // SQL 谓词下推：仅查询目标日期的预约，避免全表扫描加载历史数据。
    // （前置于就绪闸门：闸门需要据此判断是否存在跨午夜晚，以决定是否检查次日数据）
    const target = await this.db
      .select({
        id: liveBooking.id,
        sphId: liveBooking.streamerSphId,
        nickname: liveBooking.streamerNickname,
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
      })
      .from(liveBooking)
      .where(
        and(
          eq(liveBooking.bookingDate, targetDate),
          eq(liveBooking.status, 'confirmed'),
          // 跳过灯光调试（debug 无主播）
          inArray(liveBooking.bookingType, ['streamer', 'trial']),
        ),
      );

    this.logger.log(`该日已确认直播间预约 ${target.length} 条`);

    const sphIds = [...new Set(target.map((b) => b.sphId))];

    // 跨午夜预约（endHour <= startHour）：判定用「当日 + 次日」两日时长求和
    const crossMidnightSphIds = [
      ...new Set(
        target.filter((b) => b.endHour <= b.startHour).map((b) => b.sphId),
      ),
    ];
    const nextDate = addDaysDateStr(targetDate, 1);

    // 就绪闸门（2026-09-29 加当日检查；2026-10-09 决策2A 补次日检查）：
    // 数仓分区数据尚未刷入时**直接跳过本轮判定**，不写任何 verdict——否则
    // 「查不到时长」会被当成「未开播」判 breach（线上事故 09-28：20 条里 19 条误判违约，
    // 见 external-streamer.isDailyLiveDataReady）。
    // 次日检查：跨午夜晚的实播时长是「当日+次日」求和，次日分区未刷入时同样会误判
    // late/breach 且**先落库计分**（3 天 recheck 才回冲）——故次日分区未就绪也整轮跳过。
    // 跳过安全：平台触发器 11-19 点每 30 分钟重试；即便全天不就绪，次日判定时数据必已到位。
    const dataReady = await this.externalStreamer.isDailyLiveDataReady(targetDate);
    const nextDayReady =
      crossMidnightSphIds.length === 0 ||
      (await this.externalStreamer.isDailyLiveDataReady(nextDate));
    if (!dataReady || !nextDayReady) {
      const which = !dataReady ? targetDate : nextDate;
      this.logger.warn(
        `考勤判定跳过：${which} 的数仓数据尚未就绪${crossMidnightSphIds.length > 0 ? '（当日存在跨午夜预约，需次日分区到账）' : ''}，等下一次触发重试（本轮不写任何考勤结果）`,
      );
      return {
        date: targetDate,
        total: 0,
        onTime: 0,
        late: 0,
        breach: 0,
        noShow: 0,
        updated: 0,
        items: [],
        skippedReason: !dataReady ? 'data_not_ready' : 'next_day_data_not_ready',
      };
    }

    let durationMap: Map<string, number>;
    let nextDurationMap: Map<string, number>;
    try {
      durationMap = await this.externalStreamer.getLiveDurationMapStrict(
        sphIds,
        targetDate,
      );
      nextDurationMap =
        crossMidnightSphIds.length > 0
          ? await this.externalStreamer.getLiveDurationMapStrict(
              crossMidnightSphIds,
              nextDate,
            )
          : new Map<string, number>();
    } catch (e) {
      this.logger.error(
        `数仓直播时长查询失败，本次考勤判定熔断跳过（未写入任何违约记录，等待 12:00/18:00 下次任务自动复检）：${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      throw new ServiceUnavailableException(
        '数仓连接失败，本次考勤判定已熔断跳过（未写入任何违约记录），将在下次定时任务自动复检',
      );
    }

    // 计算每条预约的判定
    type VerdictRow = {
      bookingId: string;
      sphId: string;
      nickname: string;
      verdict: AttendanceVerdict;
    };
    const verdicts: VerdictRow[] = [];
    const items: AttendanceCheckItem[] = target.map((b) => {
      const isCrossMidnight = b.endHour <= b.startHour;
      const bookedHours = durationHours(b.startHour, b.endHour);
      // 跨午夜预约实际时长为「当日 + 次日」两日时长之和
      const actualHours = isCrossMidnight
        ? (durationMap.get(b.sphId) ?? 0) + (nextDurationMap.get(b.sphId) ?? 0)
        : durationMap.get(b.sphId) ?? 0;
      // 实际直播时长达到预约时长的 80% 即判定正常（on_time）；实播有开播但不足 80% 判定迟到（late）；未取消未播判定违约（breach）
      const verdict: AttendanceVerdict =
        actualHours >= bookedHours * 0.8
          ? 'on_time'
          : actualHours > 0
            ? 'late'
            : 'breach';
      verdicts.push({ bookingId: b.id, sphId: b.sphId, nickname: b.nickname, verdict });
      return {
        sphId: b.sphId,
        nickname: b.nickname,
        bookingDate: b.bookingDate,
        startHour: b.startHour,
        endHour: b.endHour,
        bookedHours,
        actualHours,
        verdict,
      };
    });

    // 幂等更新计数：只处理未判定过的预约；考勤日志写入与计数累加同事务，
    // 避免插入成功后进程崩溃导致计数永久丢失
    let updated = 0;
    for (const v of verdicts) {
      // 确保 streamer_score 中有该主播记录（预约驱动自动建档，先于事务执行）
      await this.streamerScoreService.ensureExists(v.sphId, v.nickname);
      const inserted = await this.insertAttendanceLogAndUpdateCount(
        v.bookingId,
        v.sphId,
        v.verdict,
      );
      if (!inserted) continue;
      updated++;
    }
    this.logger.log(`本次新增累计 ${updated} 条（其余为已判定跳过）`);

    // 自动纠偏：对近 3 天判定为 breach 的场次进行二次复检（数仓数据延迟到账时自动纠偏）
    void this.recheckRecentBreaches(targetDate);

    const stats = {
      total: items.length,
      onTime: items.filter((i) => i.verdict === 'on_time').length,
      late: items.filter((i) => i.verdict === 'late').length,
      breach: items.filter((i) => i.verdict === 'breach' || i.verdict === 'no_show').length,
      noShow: items.filter((i) => i.verdict === 'no_show').length,
    };
    return { date: targetDate, updated, items, ...stats };
  }

  /**
   * 对近 3 天被记录为 breach/late 的历史场次进行二次复检，若数仓延迟数据已到位则自动修正
   */
  private async recheckRecentBreaches(referenceDate: string): Promise<void> {
    try {
      const startDate = addDaysDateStr(referenceDate, -3);
      const suspectRows = (await this.db.execute(sql`
        SELECT lb.id AS booking_id, lb.streamer_sph_id AS sph_id, lb.streamer_nickname AS nickname,
               lb.booking_date, lb.start_hour, lb.end_hour, al.verdict
        FROM live_booking lb
        JOIN attendance_log al ON al.booking_id = lb.id
        WHERE lb.booking_date >= ${startDate}
          AND lb.booking_date <= ${referenceDate}
          AND al.verdict IN ('breach', 'no_show', 'late')
      `)) as unknown as Array<{
        booking_id: string;
        sph_id: string;
        nickname: string;
        booking_date: string;
        start_hour: number;
        end_hour: number;
        verdict: string;
      }>;

      if (suspectRows.length === 0) return;

      const dateSphMap = new Map<string, string[]>();
      for (const row of suspectRows) {
        if (!row.sph_id) continue;
        const list = dateSphMap.get(row.booking_date) ?? [];
        list.push(row.sph_id);
        dateSphMap.set(row.booking_date, list);
      }

      for (const [bDate, sIds] of dateSphMap.entries()) {
        const dMap = await this.externalStreamer.getLiveDurationMap(sIds, bDate);
        const rowsOfDate = suspectRows.filter((r) => r.booking_date === bDate);
        // 跨午夜预约（end_hour <= start_hour）：与主判定一致，补查次日时长求和
        const crossSphIds = [
          ...new Set(
            rowsOfDate
              .filter((r) => r.end_hour <= r.start_hour && r.sph_id)
              .map((r) => r.sph_id),
          ),
        ];
        const nextMap =
          crossSphIds.length > 0
            ? await this.externalStreamer.getLiveDurationMap(
                crossSphIds,
                addDaysDateStr(bDate, 1),
              )
            : new Map<string, number>();
        for (const row of rowsOfDate) {
          const isCrossMidnight = row.end_hour <= row.start_hour;
          const actualH = isCrossMidnight
            ? (dMap.get(row.sph_id) ?? 0) + (nextMap.get(row.sph_id) ?? 0)
            : dMap.get(row.sph_id) ?? 0;
          const bookedH = isCrossMidnight
            ? row.end_hour + 24 - row.start_hour
            : row.end_hour - row.start_hour;
          if (actualH >= bookedH * 0.8 && row.verdict !== 'on_time') {
            await this.db.execute(sql`
              UPDATE attendance_log
              SET verdict = 'on_time'
              WHERE booking_id = ${row.booking_id}::uuid
            `);
            if (row.sph_id && row.verdict === 'late') {
              await this.db.execute(sql`
                UPDATE streamer_score
                SET late_count = GREATEST(0, COALESCE(late_count, 0) - 1),
                    on_time_count = COALESCE(on_time_count, 0) + 1,
                    _updated_at = now()
                WHERE sph_id = ${row.sph_id}
              `);
            } else if (row.sph_id) {
              // breach/no_show 纠偏为 on_time：判定时未累加任何计数，此处补上守约计数
              await this.db.execute(sql`
                UPDATE streamer_score
                SET on_time_count = COALESCE(on_time_count, 0) + 1,
                    _updated_at = now()
                WHERE sph_id = ${row.sph_id}
              `);
            }
            this.logger.log(`自动纠偏：预约 ${row.booking_id} (${row.nickname} ${bDate}) 实播达标 (${actualH}h >= ${bookedH * 0.8}h)，已自动由 ${row.verdict} 纠偏为 on_time`);
          }
        }
      }
    } catch (err) {
      this.logger.warn(`考勤自动纠偏执行异常（不阻塞主流程）：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * 管理员修改某单次直播预约考勤结果（守约 / 迟到 / 违约），
   * 并可单独或同时标注人工原因（#15，选填）。
   *
   * - 只给 reason：仅更新人工原因（要求考勤行已存在，否则 400）；
   * - 只给 verdict：只改判（现状行为）；
   * - 两者都给：改判 + 标注原因；行不存在时按 verdict 新建并带原因。
   */
  async updateAttendance(
    bookingId: string,
    body: LiveAttendanceUpdateRequest,
    operatorName = '',
  ): Promise<{ success: boolean; message: string; verdict: string }> {
    const hasVerdict = body.verdict !== undefined && body.verdict !== null;
    const hasReason = body.reason !== undefined;
    if (!hasVerdict && !hasReason) {
      throw new BadRequestException('请提供考勤状态或人工原因');
    }
    const verdict = hasVerdict
      ? normalizeLiveAttendanceVerdict(
          body.verdict as 'on_time' | 'late' | 'breach' | 'absent',
        )
      : undefined;
    if (verdict && !['on_time', 'late', 'breach'].includes(verdict)) {
      throw new BadRequestException('无效的考勤状态');
    }
    const cleanReason = hasReason
      ? (body.reason ?? '').trim() || null
      : undefined;

    const bookings = await this.db
      .select({
        id: liveBooking.id,
        sphId: liveBooking.streamerSphId,
        nickname: liveBooking.streamerNickname,
      })
      .from(liveBooking)
      .where(eq(liveBooking.id, bookingId))
      .limit(1);

    if (bookings.length === 0) {
      throw new NotFoundException('未找到对应直播预约');
    }
    const booking = bookings[0];

    const oldRows = (await this.db.execute(sql`
      SELECT verdict FROM attendance_log WHERE booking_id = ${bookingId}::uuid LIMIT 1
    `)) as unknown as Array<{ verdict: string }>;

    const oldVerdict = oldRows[0]?.verdict;

    if (oldRows.length > 0) {
      if (verdict !== undefined) {
        await this.db.execute(sql`
          UPDATE attendance_log
          SET verdict = ${verdict}
          WHERE booking_id = ${bookingId}::uuid
        `);
      }
      if (hasReason) {
        await this.db.execute(sql`
          UPDATE attendance_log
          SET reason = ${cleanReason}
          WHERE booking_id = ${bookingId}::uuid
        `);
      }
    } else {
      if (verdict === undefined) {
        throw new BadRequestException(
          '该预约暂无考勤判定记录，请先选择考勤状态再标注原因',
        );
      }
      await this.db.execute(sql`
        INSERT INTO attendance_log (booking_id, verdict, reason)
        VALUES (${bookingId}, ${verdict}, ${cleanReason ?? null})
      `);
    }

    // 校正 streamer_score 统计（仅改判时；只标注原因不动计数）
    if (verdict !== undefined && booking.sphId && oldVerdict !== verdict) {
      await this.streamerScoreService.ensureExists(booking.sphId, booking.nickname);
      if (oldVerdict === 'on_time') {
        await this.db.execute(sql`
          UPDATE streamer_score
          SET on_time_count = GREATEST(0, COALESCE(on_time_count, 0) - 1), _updated_at = now()
          WHERE sph_id = ${booking.sphId}
        `);
      } else if (oldVerdict === 'late') {
        await this.db.execute(sql`
          UPDATE streamer_score
          SET late_count = GREATEST(0, COALESCE(late_count, 0) - 1), _updated_at = now()
          WHERE sph_id = ${booking.sphId}
        `);
      }

      if (verdict === 'on_time') {
        await this.db.execute(sql`
          UPDATE streamer_score
          SET on_time_count = COALESCE(on_time_count, 0) + 1, _updated_at = now()
          WHERE sph_id = ${booking.sphId}
        `);
      } else if (verdict === 'late') {
        await this.db.execute(sql`
          UPDATE streamer_score
          SET late_count = COALESCE(late_count, 0) + 1, _updated_at = now()
          WHERE sph_id = ${booking.sphId}
        `);
      }
    }

    const nextVerdict = verdict ?? oldVerdict ?? '';
    this.logger.log(
      `管理员 [${operatorName || 'Admin'}] 修改预约 ${bookingId} 考勤：${oldVerdict || '无'} -> ${nextVerdict || '未变'}${hasReason ? `（人工原因：${cleanReason ?? '已清空'}）` : ''}`,
    );
    return {
      success: true,
      message: verdict !== undefined ? '考勤状态已成功更新' : '人工原因已更新',
      verdict: nextVerdict,
    };
  }

  /**
   * 近两个自然月直播考勤记录行（直播封禁列表与预约拦截共用的聚合读取）。
   *
   * 已豁免场次照常返回并携带 waived 标记：**计分路径**（getBannedStreamers 的聚合）
   * 自行跳过 waived 记录（#5：不计入月阶梯折算），**明细路径**
   * （getBannedStreamersWithViolations）保留展示——豁免不删记录。
   */
  async listMonthlyLiveAttendanceRecords(filter?: {
    sphId?: string;
    nickname?: string;
  }): Promise<
    Array<{
      bookingId: string;
      sphId: string;
      nickname: string;
      operatorName: string;
      verdict: string;
      breachDate: string;
      startHour: number;
      endHour: number;
      waived: boolean;
      waiveReason: string | null;
      reason: string | null;
    }>
  > {
    const rangeStart = getMonthlyBanRangeStart(getBeijingDateStr());
    const liveWhere =
      filter?.sphId || filter?.nickname
        ? sql` AND ${streamerMatchCondition(
            'lb.streamer_sph_id',
            'lb.streamer_nickname',
            filter?.sphId ?? '',
            filter?.nickname ?? '',
          )}`
        : sql``;
    const rows = (await this.db.execute(sql`
      SELECT al.booking_id,
             COALESCE(lb.streamer_sph_id, '') AS sph_id,
             COALESCE(lb.streamer_nickname, '') AS nickname,
             COALESCE(lb.operator_name, '') AS operator_name,
             al.verdict,
             lb.booking_date AS breach_date,
             lb.start_hour AS start_hour,
             lb.end_hour AS end_hour,
             al.waived_at,
             al.waive_reason,
             al.reason
      FROM attendance_log al
      JOIN live_booking lb ON lb.id = al.booking_id
      WHERE lb.booking_date >= ${rangeStart}
        AND lb.booking_type <> 'trial'${liveWhere}
    `)) as unknown as Array<{
      booking_id: string;
      sph_id: string;
      nickname: string;
      operator_name: string;
      verdict: string;
      breach_date: string;
      start_hour: number;
      end_hour: number;
      waived_at: string | null;
      waive_reason: string | null;
      reason: string | null;
    }>;
    return rows.map((r) => ({
      bookingId: r.booking_id,
      sphId: r.sph_id,
      nickname: r.nickname,
      operatorName: r.operator_name,
      verdict: r.verdict,
      breachDate: r.breach_date,
      startHour: r.start_hour,
      endHour: r.end_hour,
      waived: r.waived_at != null,
      waiveReason: r.waive_reason,
      reason: r.reason,
    }));
  }

  /**
   * 获取当前封禁/违约风控主播列表（自然月阶梯封禁 + 永久手动封禁）
   * 月折算分（违约=1分，迟到2次=1分）≥2 尝7天 / ≥4 尝14天 / ≥5 尝30天，自触发当天起算、跨月不解封；豁免记录不生效但违约记录保留
   */
  async getBannedStreamers(): Promise<{ items: LiveBannedStreamerItem[] }> {
    const today = getBeijingDateStr();

    const items: LiveBannedStreamerItem[] = [];

    // 1. 近两个自然月直播考勤记录（按主播聚合；妆造考勤不参与直播封禁记分）
    const liveStats = await this.listMonthlyLiveAttendanceRecords();

    // 2. 已生效的豁免记录（domain=live）
    const exemptRows = (await this.db.execute(sql`
      SELECT streamer_key, scope_key
      FROM ban_lift_record
      WHERE domain = 'live'
    `)) as unknown as Array<{ streamer_key: string; scope_key: string }>;
    const exemptionsByStreamer = new Map<string, Set<string>>();
    for (const e of exemptRows) {
      const set = exemptionsByStreamer.get(e.streamer_key) ?? new Set<string>();
      set.add(e.scope_key);
      exemptionsByStreamer.set(e.streamer_key, set);
    }

    // 3. 按主播聚合后计算仍在生效的月阶梯封禁
    const streamerMap = new Map<
      string,
      {
        sphId: string;
        nickname: string;
        operatorName: string;
        records: MonthlyBanRecordInput[];
      }
    >();

    for (const r of liveStats) {
      // 已豁免场次不计入月阶梯折算（#5）；记录本身保留，明细路径另行展示
      if (r.waived) continue;
      const rawSph = (r.sphId ?? '').trim();
      const isPlaceholder = rawSph === 'TRIAL' || rawSph === 'NEW_STREAMER';
      const keySph = isPlaceholder ? '' : rawSph;
      const key = keySph ? `sph:${keySph}` : `name:${r.nickname}`;
      if (!keySph && !r.nickname) continue;
      const cur = streamerMap.get(key) ?? {
        sphId: keySph,
        nickname: r.nickname,
        operatorName: r.operatorName,
        records: [],
      };
      cur.records.push({ date: r.breachDate, verdict: r.verdict });
      if (r.operatorName && !cur.operatorName) {
        cur.operatorName = r.operatorName;
      }
      streamerMap.set(key, cur);
    }

    for (const [key, data] of streamerMap) {
      const exemptedKeys = exemptionsByStreamer.get(key) ?? new Set<string>();
      const activeBans: ActiveMonthlyBan[] = computeActiveMonthlyBans(
        data.records,
        today,
        exemptedKeys,
      );
      for (const ban of activeBans) {
        items.push({
          sphId: data.sphId,
          nickname: data.nickname,
          operatorName: data.operatorName,
          banType: 'monthly_auto',
          month: ban.month,
          triggerDate: ban.triggerDate,
          banDays: ban.banDays,
          breachCount: ban.breachCount,
          lateCount: ban.lateCount,
          banScore: ban.banScore,
          banReason: `${ban.month} 月折算违约 ${ban.banScore} 分（违约 ${ban.breachCount} 次 + 迟到 ${ban.lateCount} 次折算），${ban.triggerDate} 起封禁 ${ban.banDays} 天`,
          autoUnbanDate: ban.unbanDate,
        });
      }
    }

    // 4. 查永久手动封禁表 makeup_streamer_ban（排除妆造域系统自动封禁行）
    try {
      const manualBans = (await this.db.execute(sql`
        SELECT id, sph_id, nickname, ban_reason, banned_by, created_at
        FROM makeup_streamer_ban
        WHERE COALESCE(banned_by, '') <> '系统自动'
        ORDER BY created_at DESC
      `)) as unknown as Array<{
        id: string;
        sph_id: string | null;
        nickname: string | null;
        ban_reason: string | null;
        banned_by: string | null;
        created_at: string;
      }>;

      for (const mb of manualBans) {
        items.push({
          id: mb.id,
          sphId: mb.sph_id || '',
          nickname: mb.nickname || '',
          operatorName: mb.banned_by || '管理员',
          banType: 'permanent_manual',
          breachCount: 0,
          lateCount: 0,
          banScore: 999,
          banReason: mb.ban_reason || '管理员手动全站封禁',
          bannedAt: mb.created_at,
          autoUnbanDate: '永久（需管理员手动解除）',
        });
      }
    } catch {
      // ignore table check
    }

    return { items };
  }

  /**
   * 封禁列表（管理员视角）：在 getBannedStreamers 基础上为月阶梯封禁项
   * 补充违规场次明细（日期/时段/判定/运营）；违规口径与封禁计算一致：
   * 已排除 trial 场次，仅含非 on_time 判定。仅经管理员路由下发，
   * 普通预警链路（getBannedStreamers）返回结构不变。
   *
   * 明细**保留已豁免场次**（#5：豁免不删记录），以 waived/waiveReason 标记下发，
   * 前端据此展示「已豁免」与豁免原因；豁免只影响计分（见 getBannedStreamers 的聚合跳过）。
   */
  async getBannedStreamersWithViolations(): Promise<{
    items: LiveBannedStreamerItem[];
  }> {
    const { items } = await this.getBannedStreamers();
    const monthlyItems = items.filter(
      (i: LiveBannedStreamerItem) =>
        i.banType === 'monthly_auto' && i.month,
    );
    if (monthlyItems.length === 0) return { items };

    const records = await this.listMonthlyLiveAttendanceRecords();
    const violationRecords = records.filter((r) => r.verdict !== 'on_time');

    for (const item of monthlyItems) {
      const rawSph = (item.sphId ?? '').trim();
      const isPlaceholder = rawSph === 'TRIAL' || rawSph === 'NEW_STREAMER';
      const keySph = isPlaceholder ? '' : rawSph;
      const matchKey = keySph ? `sph:${keySph}` : `name:${item.nickname}`;
      const itemMonth = item.month ?? '';
      item.violations = violationRecords
        .filter((r) => {
          const rKey = r.sphId ? `sph:${r.sphId}` : `name:${r.nickname}`;
          return rKey === matchKey && r.breachDate.slice(0, 7) === itemMonth;
        })
        .map(
          (r): LiveBanViolation => ({
            bookingId: r.bookingId,
            bookingDate: r.breachDate,
            startHour: r.startHour,
            endHour: r.endHour,
            verdict: r.verdict,
            operatorName: r.operatorName,
            waived: r.waived,
            waiveReason: r.waiveReason,
            reason: r.reason,
          }),
        )
        .sort((a, b) =>
          a.bookingDate < b.bookingDate ? -1 : a.bookingDate > b.bookingDate ? 1 : 0,
        );
    }
    return { items };
  }

  /**
   * 主播履约台账（管理端）：按昵称 / SphID 查该主播**全部**违约与迟到场次，
   * 含已豁免场次（记录永久保留，豁免只是不计分），并附按月折算与当前封禁状态。
   *
   * 为什么需要它：封禁面板的违规明细只挂在**生效中的封禁**上——封禁到期、或因豁免
   * 让当月折算跌破阈值而派生消失后，那些场次就再也看不到、也无法再豁免。
   * 本接口提供主播维度的全量视图，
   * 不受封禁状态影响（数据源为 attendance_log 永久记录）。
   */
  async getStreamerLedger(keyword: string): Promise<StreamerLedgerResponse> {
    const kw = (keyword ?? '').trim();
    if (!kw) {
      throw new BadRequestException('请提供主播昵称或 SphID');
    }
    // SphID 形如 sphXXXX；其余按昵称精确匹配
    const isSphId = /^sph/i.test(kw);
    const sphIdInput = isSphId ? kw : '';
    const nicknameInput = isSphId ? '' : kw;

    const rows = (await this.db.execute(sql`
      SELECT al.booking_id,
             lb.booking_date,
             lb.start_hour,
             lb.end_hour,
             COALESCE(lb.streamer_nickname, '') AS nickname,
             COALESCE(lb.streamer_sph_id, '') AS sph_id,
             al.verdict,
             al.reason,
             al.waived_at,
             al.waived_by,
             al.waive_reason,
             al.waive_image_url
      FROM attendance_log al
      JOIN live_booking lb ON lb.id = al.booking_id
      WHERE al.verdict IN ('breach', 'no_show', 'late')
        AND ${streamerMatchCondition(
          'lb.streamer_sph_id',
          'lb.streamer_nickname',
          sphIdInput,
          nicknameInput,
        )}
        -- 与封禁聚合口径严格一致：试播（trial）场次不计入封禁累计
        --（见 listMonthlyLiveAttendanceRecords 的 booking_type <> 'trial'
        --  与 waiveAttendance 的「试播场次…无需豁免」提示），
        -- 否则台账的月度折算分与真实封禁档位会对不上。
        AND lb.booking_type <> 'trial'
      ORDER BY lb.booking_date DESC, lb.start_hour DESC
      LIMIT 300
    `)) as unknown as Array<{
      booking_id: string;
      booking_date: string | Date;
      start_hour: number;
      end_hour: number;
      nickname: string;
      sph_id: string;
      verdict: string;
      reason: string | null;
      waived_at: string | null;
      waived_by: string | null;
      waive_reason: string | null;
      waive_image_url: string | null;
    }>;

    const toDateStr = (v: string | Date): string =>
      v instanceof Date
        ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(
            v.getDate(),
          ).padStart(2, '0')}`
        : String(v).slice(0, 10);

    const today = getBeijingDateStr();
    const resolvedNickname = rows.find((r) => r.nickname)?.nickname ?? nicknameInput;
    const resolvedSphId = rows.find((r) => r.sph_id)?.sph_id ?? sphIdInput;

    // 计入折算的记录 = 未豁免（已豁免的仍在明细里展示，但不参与计分）
    const countedRecords: MonthlyBanRecordInput[] = rows
      .filter((r) => r.waived_at == null)
      .map((r) => ({ date: toDateStr(r.booking_date), verdict: r.verdict }));

    // 整人解封豁免键（domain=live）：命中即该月该档已解封，不再生效
    const streamerKey = resolvedSphId
      ? `sph:${resolvedSphId}`
      : `name:${resolvedNickname}`;
    const exemptRows = (await this.db.execute(sql`
      SELECT scope_key
      FROM ban_lift_record
      WHERE domain = 'live' AND streamer_key = ${streamerKey}
    `)) as unknown as Array<{ scope_key: string }>;
    const exemptedKeys = new Set(exemptRows.map((e) => e.scope_key));

    const months = computeMonthlyBanSummaries(countedRecords, today, exemptedKeys).sort(
      (a, b) => (a.month < b.month ? 1 : -1),
    );

    // 当前封禁：复用封禁列表（含管理员手动永久封禁），按 SphID / 昵称匹配
    const { items: bannedItems } = await this.getBannedStreamers();
    const hit = bannedItems.find((b) =>
      resolvedSphId ? b.sphId === resolvedSphId : b.nickname === resolvedNickname,
    );

    const activeMonth = months.find((m) => m.active);
    const triggerDate = activeMonth?.triggerDate ?? null;

    const records: StreamerLedgerRecord[] = rows.map((r) => {
      const date = toDateStr(r.booking_date);
      const waived = r.waived_at != null;
      return {
        bookingId: r.booking_id,
        bookingDate: date,
        startHour: r.start_hour,
        endHour: r.end_hour,
        verdict: r.verdict,
        reason: r.reason,
        waived,
        waivedBy: r.waived_by,
        waiveReason: r.waive_reason,
        waiveImageUrl: r.waive_image_url,
        waivedAt: r.waived_at,
        counted: !waived,
        isTrigger: !waived && triggerDate !== null && date === triggerDate,
      };
    });

    return {
      found: rows.length > 0 || Boolean(hit),
      nickname: resolvedNickname,
      sphId: resolvedSphId,
      banned: Boolean(hit),
      bannedLabel: hit?.banReason ?? '',
      totalBreach: countedRecords.filter((r) => r.verdict !== 'late').length,
      totalLate: countedRecords.filter((r) => r.verdict === 'late').length,
      currentMonthScore:
        months.find((m) => m.month === today.slice(0, 7))?.banScore ?? 0,
      months,
      records,
    };
  }

  /**
   * 管理员解除某主播指定自然月的阶梯封禁（写豁免记录，违约考勤记录永久保留）
   */
  async unbanMonthly(
    sphId: string,
    nickname: string,
    month: string,
    banDaysOrOperator?: number | string,
    operatorName = '',
    /** 管理员填写的解除原因（#5，选填；不填沿用默认文案） */
    reason = '',
  ): Promise<{ success: boolean; message: string }> {
    let banDays: number | undefined;
    let actualOperator = operatorName;
    if (typeof banDaysOrOperator === 'string') {
      actualOperator = banDaysOrOperator;
      banDays = undefined;
    } else {
      banDays = banDaysOrOperator;
    }

    const keySphId = (sphId ?? '').trim();
    const keyNickname = (nickname ?? '').trim();
    if (!keySphId && !keyNickname) {
      throw new BadRequestException('请提供主播 SphID 或昵称');
    }
    if (!/^\d{4}-\d{2}$/.test(month ?? '')) {
      throw new BadRequestException('月份（month，YYYY-MM）格式无效');
    }
    if (banDays !== undefined && ![7, 14, 30].includes(banDays)) {
      throw new BadRequestException('封禁天数无效（应为 7/14/30）');
    }

    // 先校验该主播确实存在对应月份的生效阶梯封禁，避免写入无效豁免
    const { items: activeBans } = await this.getBannedStreamers();
    const matched = activeBans.find(
      (b) =>
        b.banType === 'monthly_auto' &&
        b.month === month &&
        (banDays ? b.banDays === banDays : true) &&
        (keySphId
          ? b.sphId === keySphId
          : !keyNickname || b.nickname === keyNickname),
    );
    if (!matched) {
      throw new NotFoundException(
        `未找到主播 [${keyNickname || keySphId}] ${month} 月${banDays ? ` ${banDays} 天` : ''}的生效阶梯封禁记录`,
      );
    }

    const effectiveBanDays = banDays || matched.banDays || 7;
    const streamerKey = keySphId ? `sph:${keySphId}` : `name:${keyNickname}`;
    const scopeKey = liveBanExemptionKey(month, effectiveBanDays);
    const cleanReason = (reason ?? '').trim();

    await this.db.execute(sql`
      INSERT INTO ban_lift_record (domain, streamer_key, sph_id, nickname, scope_key, lifted_by, reason)
      VALUES ('live', ${streamerKey}, ${keySphId || null}, ${keyNickname || null},
              ${scopeKey}, ${actualOperator || '管理员'},
              ${cleanReason || '管理员解除自然月阶梯封禁（违约记录保留）'})
      ON CONFLICT (domain, streamer_key, scope_key) DO NOTHING
    `);

    this.logger.log(
      `管理员 [${actualOperator || 'Admin'}] 已解除主播 [${keyNickname || keySphId}] ${month} 月 ${effectiveBanDays} 天阶梯封禁（豁免，违约记录保留）`,
    );
    return {
      success: true,
      message: `已解除主播 [${keyNickname || keySphId}] ${month} 月的阶梯封禁（违约记录保留）`,
    };
  }

  /**
   * 单场违约豁免（#5）：把若干场违约考勤记录标记为已豁免——不计入自然月阶梯折算，
   * 记录本身永久保留（不删行、不改 verdict）。
   *
   * 直播封禁是派生计算（computeActiveMonthlyBans 每次读取重算）：豁免后不达阈值
   * 则封禁自然消失，无需也不应有额外的「删除封禁行」动作。返回体里的 banLifted
   * 表达「豁免前存在生效封禁、豁免后消失」，供前端提示自动解封。
   *
   * 校验逐条收集文案：行不存在 / 判定为守约 / 试播场次 / 已被豁免 / 原因缺失。
   */
  async waiveAttendance(params: {
    bookingIds: string[];
    reason: string;
    imageUrl?: string;
    operatorName?: string;
    actorUserId?: string;
  }): Promise<AttendanceWaiverResponse> {
    const operatorName = (params.operatorName ?? '').trim() || '管理员';
    const reason = (params.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException('请填写豁免原因');
    }
    const bookingIds = [
      ...new Set(
        (params.bookingIds ?? []).map((id) => (id ?? '').trim()).filter(Boolean),
      ),
    ];
    if (bookingIds.length === 0) {
      throw new BadRequestException('请选择要豁免的违约场次');
    }
    if (bookingIds.some((id) => !isUuid(id))) {
      throw new BadRequestException('豁免目标格式错误');
    }

    // 1. 加载目标场次（JOIN 预约表取主播归属与 booking_type）
    const rows = (await this.db.execute(sql`
      SELECT al.booking_id, al.verdict, al.waived_at,
             lb.booking_date, lb.booking_type, lb.streamer_sph_id, lb.streamer_nickname
      FROM attendance_log al
      JOIN live_booking lb ON lb.id = al.booking_id
      WHERE al.booking_id = ANY(ARRAY[${sql.join(
        bookingIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[])
    `)) as unknown as Array<{
      booking_id: string;
      verdict: string;
      waived_at: string | null;
      booking_date: string | Date;
      booking_type: string | null;
      streamer_sph_id: string | null;
      streamer_nickname: string | null;
    }>;

    const rowMap = new Map(rows.map((r) => [r.booking_id, r]));
    const errors: string[] = [];
    const affected = new Map<string, { nickname: string; sphId: string }>();
    for (const id of bookingIds) {
      const row = rowMap.get(id);
      if (!row) {
        errors.push('所选场次不存在或已无考勤记录');
        continue;
      }
      const dateLabel = String(row.booking_date).slice(0, 10);
      if (row.verdict === 'on_time') {
        errors.push(`${dateLabel} 为守约场次，无需豁免`);
        continue;
      }
      if (row.booking_type === 'trial') {
        errors.push(`${dateLabel} 为试播场次，不计入封禁累计，无需豁免`);
        continue;
      }
      if (row.waived_at != null) {
        errors.push(`${dateLabel} 已被豁免过`);
        continue;
      }
      // 占位 SphID 归零：与封禁聚合口径一致（TRIAL/NEW_STREAMER 不参与按标识计分）
      const rawSph = (row.streamer_sph_id ?? '').trim();
      const isPlaceholder = rawSph === 'TRIAL' || rawSph === 'NEW_STREAMER';
      const sphId = isPlaceholder ? '' : rawSph;
      const nickname = (row.streamer_nickname ?? '').trim();
      if (!nickname && !sphId) {
        errors.push(`${dateLabel} 缺少主播归属信息，无法计入封禁重算`);
        continue;
      }
      affected.set(sphId ? `sph:${sphId}` : `name:${nickname}`, { nickname, sphId });
    }
    if (errors.length > 0) {
      throw new BadRequestException(errors.join('；'));
    }

    // 2. 记录豁免前的月阶梯封禁主播键（用于 banLifted 判定）
    const banKeysOf = (items: LiveBannedStreamerItem[]): Set<string> => {
      const set = new Set<string>();
      for (const i of items) {
        if (i.banType !== 'monthly_auto') continue;
        const rawSph = (i.sphId ?? '').trim();
        const isPlaceholder = rawSph === 'TRIAL' || rawSph === 'NEW_STREAMER';
        set.add(
          isPlaceholder || !rawSph ? `name:${i.nickname}` : `sph:${rawSph}`,
        );
      }
      return set;
    };
    const beforeKeys = banKeysOf((await this.getBannedStreamers()).items);

    // 3. 落豁免标记（只加标记：不改 verdict、不删行）
    await this.db.execute(sql`
      UPDATE attendance_log
      SET waived_at = now(), waived_by = ${operatorName},
          waive_reason = ${reason}, waive_image_url = ${params.imageUrl || null}
      WHERE booking_id = ANY(ARRAY[${sql.join(
        bookingIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]) AND waived_at IS NULL
    `);

    // 4. 重算（读取即重算）：封禁从有到无即自动解除
    const afterKeys = banKeysOf((await this.getBannedStreamers()).items);
    let banLifted = false;
    for (const key of affected.keys()) {
      if (beforeKeys.has(key) && !afterKeys.has(key)) banLifted = true;
    }

    // 5. 审计（豁免涉及多场：实体 id 取首场，全量场次放 afterState）
    try {
      await this.auditService?.record({
        bookingId: bookingIds[0],
        actorId: params.actorUserId || 'unknown',
        actorName: operatorName,
        action: 'ban.waive',
        afterState: {
          bookingIds,
          waivedCount: bookingIds.length,
          imageUrl: params.imageUrl || null,
        },
        reason: `单场豁免违约记录：${reason}`,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `豁免审计写入失败（不影响豁免结果）：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    this.logger.log(
      `管理员 [${operatorName}] 豁免直播违约 ${bookingIds.length} 场（${[...affected.keys()].join('、')}）${banLifted ? '，封禁已自动解除' : ''}`,
    );
    return {
      success: true,
      message: banLifted
        ? `已豁免 ${bookingIds.length} 场违约记录，该主播的月阶梯封禁已自动解除`
        : `已豁免 ${bookingIds.length} 场违约记录（违约记录保留，封禁按新折算分重算）`,
      waivedCount: bookingIds.length,
      banLifted,
    };
  }

  /**
   * 管理员手动封禁主播
   */
  async manualBan(
    sphId: string,
    nickname: string,
    reason: string,
    bannedBy = '',
  ): Promise<{ success: boolean; message: string }> {
    const cleanSphId = (sphId ?? '').trim();
    const cleanNickname = (nickname ?? '').trim();
    const cleanReason = (reason ?? '').trim() || '管理员手动封禁';
    if (!cleanSphId && !cleanNickname) {
      throw new BadRequestException('主播昵称或 SphID 至少填一项');
    }

    // 未填写 SphID 时写入 NULL，便于按昵称兜底匹配封禁
    await this.db.execute(sql`
      INSERT INTO makeup_streamer_ban (nickname, sph_id, ban_reason, banned_by)
      VALUES (${cleanNickname || ''}, ${cleanSphId || null}, ${cleanReason}, ${bannedBy || '管理员'})
    `);

    return { success: true, message: `已成功封禁主播 [${cleanNickname || cleanSphId}]` };
  }

  /**
   * 解除手动封禁记录
   */
  async unbanManual(id: string): Promise<{ success: boolean; message: string }> {
    await this.db.execute(sql`
      DELETE FROM makeup_streamer_ban WHERE id = ${id}::uuid
    `);
    return { success: true, message: '手动封禁记录已成功解除' };
  }

  /** 幂等写入考勤日志并同步累加计数（同事务保证原子性）；已判定过则返回 false */
  private async insertAttendanceLogAndUpdateCount(
    bookingId: string,
    sphId: string,
    verdict: AttendanceVerdict,
  ): Promise<boolean> {
    try {
      await this.db.transaction(async (tx) => {
        await tx.execute(
          sql`INSERT INTO attendance_log (booking_id, verdict)
              VALUES (${bookingId}, ${verdict})`,
        );
        if (verdict === 'on_time') {
          await tx.execute(sql`
            UPDATE streamer_score
            SET on_time_count = COALESCE(on_time_count, 0) + 1,
                _updated_at = now()
            WHERE sph_id = ${sphId}
          `);
        } else if (verdict === 'late') {
          await tx.execute(sql`
            UPDATE streamer_score
            SET late_count = COALESCE(late_count, 0) + 1,
                _updated_at = now()
            WHERE sph_id = ${sphId}
          `);
        }
      });
      return true;
    } catch (e) {
      // 唯一约束冲突（Drizzle 包装后原因在 cause 链，故走统一提取工具而非 message 匹配）
      // → 已判定过，幂等跳过
      if (extractPostgresErrorCode(e) === '23505') return false;
      this.logger.error(
        `写入考勤日志失败：${e instanceof Error ? e.stack : String(e)}`,
      );
      return false;
    }
  }

  private yesterdayBeijing(): string {
    const d = new Date(Date.now() - 86400000);
    return getBeijingDateStr(d);
  }
}
