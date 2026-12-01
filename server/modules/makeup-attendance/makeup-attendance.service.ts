import {
  Injectable,
  Logger,
  Inject,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { makeupBooking, makeupRoom } from '@server/database/schema';
import { AuditService } from '@server/modules/audit/audit.service';
import { isAdminUserId } from '@server/common/admin-ids';
import { resolveUserRoles } from '@server/common/roles';
import { resolveStaffByUserId } from '@server/common/staff-registry';
import { isOwnArtistSlot } from '@server/common/artist-slot';
import { isPlaceholderSphId } from '@shared/live-booking';
import { streamerMatchCondition } from '@server/common/streamer-match';
import { isUuid } from '@server/common/utils/is-uuid';
import type { AttendanceWaiverResponse } from '@shared/ban-waiver';
import { and, eq, sql } from 'drizzle-orm';
import {
  getMakeupSlotName,
  MAKEUP_SLOT_START_MINUTES,
  formatMinutesToHHmm,
  calcBanScore,
  judgeMakeupAttendance,
  mapVerdictToAttendanceStatus,
  type MakeupAttendanceItem,
  type MakeupAttendanceVerdict,
  type MakeupBanViolation,
  type MakeupStreamerLedgerResponse,
} from '@shared/makeup-booking';
import { getMakeupStreamerLedger } from './makeup-ledger-query';

/**
 * 妆造师考勤人工录入服务
 *
 * 规则（管理员录入实际到岗时间后自动判定）：
 *  - 到岗时间 ≤ 档位开始时间 → 正常履约（normal）
 *  - 到岗时间 ≤ 档位开始时间 + 15 分钟 → 迟到（late）
 *  - 到岗时间 >  档位开始时间 + 15 分钟 → 违约（breach）
 *
 * 判定结果写入 makeup_attendance 表（booking_id 唯一，重复录入覆盖），
 * 并同步更新 makeup_booking.attendance_status 供前端展示。
 */
@Injectable()
export class MakeupAttendanceService {
  private readonly logger = new Logger(MakeupAttendanceService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly auditService?: AuditService,
  ) {}

  /**
   * 占位值归零（唯一实现）：全局固定占位字面量不参与按标识匹配，
   * 否则全体占位行被合并计分/一锅端。计分、封禁写入、违规明细三处共用。
   */
  private normalizeSphId(sphId?: string): string {
    return isPlaceholderSphId(sphId ?? '') ? '' : (sphId ?? '');
  }

  /**
   * 妆造师本人档位归属：名册展示名一致，或该档位在其**负责工位**里（`staff.artist_slots`）。
   * 管理员不受限；非妆造师走不到这里（守卫已拦），此处仅作纵深防御。
   */
  private assertOwnArtistSlot(
    actorUserId: string,
    operatorName: string,
    artistName: string,
  ): void {
    if (isAdminUserId(actorUserId)) return;
    const isMakeupArtist = resolveUserRoles(actorUserId).includes('makeup_artist');
    if (!isMakeupArtist) return;
    const record = resolveStaffByUserId(actorUserId);
    const ownName = (record?.name ?? '').trim() || operatorName.trim();
    const matched = record
      ? isOwnArtistSlot(record, artistName)
      : (artistName ?? '').trim() === ownName;
    if (!ownName || !matched) {
      throw new ForbiddenException('仅可录入本人档位的考勤');
    }
  }

  /** 列出某日已确认的妆造预约 + 考勤录入情况（管理员录入页数据源） */
  async list(date: string): Promise<MakeupAttendanceItem[]> {

    const bookings = await this.db
      .select({
        id: makeupBooking.id,
        bookingDate: makeupBooking.bookingDate,
        slotIndex: makeupBooking.slotIndex,
        artistName: makeupBooking.artistName,
        associatedNickname: makeupBooking.associatedNickname,
        attendanceStatus: makeupBooking.attendanceStatus,
        roomName: makeupRoom.name,
      })
      .from(makeupBooking)
      .leftJoin(makeupRoom, eq(makeupBooking.roomId, makeupRoom.id))
      .where(
        and(
          eq(makeupBooking.bookingDate, date),
          eq(makeupBooking.status, 'confirmed'),
        ),
      )
      .orderBy(makeupBooking.slotIndex);

    const recRows = (await this.db.execute(sql`
      SELECT booking_id, actual_arrive_minute, verdict, reason, waived_at
      FROM makeup_attendance
      WHERE booking_date = ${date}
    `)) as unknown as Array<{
      booking_id: string;
      actual_arrive_minute: number;
      verdict: string;
      reason: string | null;
      waived_at: string | null;
    }>;

    const recMap = new Map(
      recRows.map((r) => [r.booking_id, r]),
    );

    return bookings.map((b) => {
      const slotStart = MAKEUP_SLOT_START_MINUTES[b.slotIndex];
      const rec = recMap.get(b.id);
      const verdict =
        rec?.verdict === 'normal' || rec?.verdict === 'late' || rec?.verdict === 'breach'
          ? (rec.verdict as MakeupAttendanceVerdict)
          : undefined;
      return {
        bookingId: b.id,
        bookingDate: b.bookingDate,
        slotIndex: b.slotIndex,
        slotName: getMakeupSlotName(b.slotIndex),
        slotStartTime: slotStart !== undefined ? formatMinutesToHHmm(slotStart) : '--',
        artistName: b.artistName,
        associatedStreamer: b.associatedNickname ?? '',
        attendanceStatus: b.attendanceStatus,
        recorded: !!rec,
        actualArriveTime: rec
          ? formatMinutesToHHmm(rec.actual_arrive_minute)
          : undefined,
        verdict,
        reason: rec?.reason ?? null,
        waived: rec ? rec.waived_at != null : false,
      };
    });
  }

  /**
   * 录入到岗时间并判定（幂等，重复录入覆盖）。
   *
   * 档位归属判定：妆造师仅可录入本人档位（预约的 artistName 与其名册展示名一致），
   * 管理员不受限；与反馈编辑路径同形。妆造师稳定标识二期落地后改走域内标识。
   */
  async record(
    bookingId: string,
    arriveTime: string,
    operatorName: string,
    actorUserId = '',
    /** 管理员人工标注的迟到/违约原因（#15，选填；传入即覆盖，空串表示清空） */
    reason = '',
  ): Promise<{ success: boolean; message: string; verdict: MakeupAttendanceVerdict }> {
    const m = /^(\d{1,2}):(\d{2})$/.exec((arriveTime ?? '').trim());
    if (!m) {
      throw new BadRequestException('到岗时间格式应为 HH:mm');
    }
    const hour = Number(m[1]);
    const minute = Number(m[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      throw new BadRequestException('到岗时间无效');
    }
    const arriveMinute = hour * 60 + minute;

    const booking = await this.db
      .select({
        id: makeupBooking.id,
        bookingDate: makeupBooking.bookingDate,
        slotIndex: makeupBooking.slotIndex,
        artistName: makeupBooking.artistName,
        associatedNickname: makeupBooking.associatedNickname,
        associatedSphId: makeupBooking.associatedSphId,
        status: makeupBooking.status,
      })
      .from(makeupBooking)
      .where(eq(makeupBooking.id, bookingId))
      .limit(1);

    if (booking.length === 0) {
      throw new NotFoundException('妆造预约不存在');
    }
    const b = booking[0];
    if (b.status !== 'confirmed') {
      throw new BadRequestException('仅已确认的预约可录入考勤');
    }
    this.assertOwnArtistSlot(actorUserId, operatorName, b.artistName);
    const slotStart = MAKEUP_SLOT_START_MINUTES[b.slotIndex];
    if (slotStart === undefined) {
      throw new BadRequestException('未知妆造档位');
    }

    const diff = arriveMinute - slotStart;
    const verdict = judgeMakeupAttendance(slotStart, arriveMinute);

    // 记录人同时落不可变用户标识：只落姓名时，改名后「谁判的罚」即不可追溯
    const recordedBy = actorUserId
      ? `${operatorName || '考勤判定'}(${actorUserId})`
      : (operatorName || '考勤判定');
    const cleanReason = (reason ?? '').trim();
    await this.db.execute(sql`
      INSERT INTO makeup_attendance (
        booking_id, booking_date, slot_index, slot_start_minute,
        artist_name, actual_arrive_minute, verdict, recorded_by, reason
      ) VALUES (
        ${b.id}, ${b.bookingDate}, ${b.slotIndex}, ${slotStart},
        ${b.artistName}, ${arriveMinute}, ${verdict}, ${recordedBy}, ${cleanReason || null}
      )
      ON CONFLICT (booking_id) DO UPDATE SET
        actual_arrive_minute = EXCLUDED.actual_arrive_minute,
        verdict = EXCLUDED.verdict,
        recorded_by = EXCLUDED.recorded_by,
        reason = EXCLUDED.reason,
        updated_at = now()
    `);

    // 同步更新 makeup_booking.attendance_status（供前端状态标签展示，词表映射统一走共享纯函数）
    const attendanceStatus = mapVerdictToAttendanceStatus(verdict);
    await this.db
      .update(makeupBooking)
      .set({ attendanceStatus, updatedAt: new Date() })
      .where(eq(makeupBooking.id, bookingId));

    const message =
      verdict === 'normal'
        ? `已记录：准时到岗（不早于档位开始 ${formatMinutesToHHmm(slotStart)}）`
        : verdict === 'late'
          ? `已记录：迟到 ${Math.max(0, diff)} 分钟（15 分钟以内，记迟到）`
          : `已记录：迟到 ${diff} 分钟（超过 15 分钟，记违约）`;
    this.logger.log(
      `妆造考勤：${b.artistName} ${b.bookingDate} 第${b.slotIndex}档 到岗 ${arriveTime} → ${verdict}`,
    );

    // 封禁规则：累计折算违约（违约次数 + floor(迟到次数/2)）≥ 4 → 主播永久禁止再约妆造
    // 违约记录永久保留；管理员解除后写豁免记录，同一次触发不再生效，新增违约重新触发
    await this.evaluateMakeupBan(b.associatedNickname ?? '', b.associatedSphId).catch((e: unknown) =>
      this.logger.error(`封禁判定失败：${(e as Error).message}`),
    );

    // 考勤判罚落库补审计：行为人用不可变用户标识（审计写失败不回滚考勤结果）
    try {
      await this.auditService?.record({
        bookingId,
        actorId: actorUserId || 'unknown',
        actorName: operatorName || undefined,
        action: 'makeup.attendance',
        beforeState: { status: b.status },
        afterState: { attendanceStatus, verdict, reason: cleanReason || null },
        reason: `妆造考勤录入：到岗 ${arriveTime}${cleanReason ? `，原因：${cleanReason}` : ''}`,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `审计记录写入失败（不影响考勤结果）：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return { success: true, message, verdict };
  }

  /**
   * 妆造累计永久封禁判定（全历史口径，不再按自然月清零）：
   * 累计折算违约（违约次数 + floor(迟到次数/2)，仅统计妆造考勤，直播考勤不参与）≥ 4 → 永久封禁妆造预约。
   * 管理员解除后写有豁免记录（scope_key = count:折算数），同一次触发不再生效；
   * 新增违约使折算数增长后重新触发。违约记录永久保留。
   * 折算分降至 4 以下（考勤被纠正或旧规则残留）时自动清除系统生成的封禁行，
   * 管理员手动封禁不受影响。
   */
  async evaluateMakeupBan(nickname: string, sphId?: string): Promise<void> {
    // 占位值归零：全局固定占位字面量不参与按标识计分，否则全体占位行被合并计分
    const keySphId = this.normalizeSphId(sphId);
    if (!nickname && !keySphId) return;

    const score = await this.getMakeupBreachScore(nickname, keySphId || undefined);

    // 封禁命中条件（优先 sphId，兼顾历史存量 nickname 封禁）
    const banCheck = streamerMatchCondition('sph_id', 'nickname', keySphId, nickname);

    if (score < 4) {
      // 自动纠偏：折算分已低于永久封禁门槛（考勤被纠正或旧规则残留），
      // 清除系统自动生成的封禁行；管理员手动封禁不受影响
      const lifted = (await this.db.execute(sql`
        DELETE FROM makeup_streamer_ban
        WHERE banned_by = '系统自动' AND (${banCheck})
        RETURNING id, nickname
      `)) as unknown as Array<{ id: string; nickname: string }>;
      if (lifted.length > 0) {
        this.logger.log(
          `妆造封禁自动纠偏：[${lifted.map((r) => r.nickname).join('、')}] 折算分已降至 ${score}（<4），已清除系统自动封禁`,
        );
      }
      return;
    }

    const streamerKey = keySphId ? `sph:${keySphId}` : `name:${nickname}`;
    const scopeKey = `count:${score}`;

    // 已豁免该折算数（管理员解除过）则不再触发，直到折算数继续增长
    const exempted = (await this.db.execute(sql`
      SELECT 1 FROM ban_lift_record
      WHERE domain = 'makeup' AND streamer_key = ${streamerKey} AND scope_key = ${scopeKey}
      LIMIT 1
    `)) as unknown as Array<Record<string, unknown>>;
    if (exempted.length > 0) return;

    // 已封禁则跳过
    const existing = (await this.db.execute(sql`
      SELECT 1 FROM makeup_streamer_ban WHERE ${banCheck} LIMIT 1
    `)) as unknown as Array<Record<string, unknown>>;
    if (existing.length > 0) return;

    // ON CONFLICT DO NOTHING：上方「已封禁则跳过」是 check-then-insert，同主播两场考勤
    // 并发录入时两个调用都读到无封禁 → 双插；重复行会让 unbanMakeup（按 id 删一行）
    // 留下残行——「解除了但仍约不了」。数据库层兜底见 makeup-streamer-ban.ddl.sql。
    const inserted = (await this.db.execute(sql`
      INSERT INTO makeup_streamer_ban (nickname, sph_id, ban_reason, banned_by)
      VALUES (${nickname || ''}, ${keySphId || null}, ${`累计折算违约${score}次，已达永久封禁门槛（违约4次），永久封禁妆造预约`}, '系统自动')
      ON CONFLICT DO NOTHING
      RETURNING id
    `)) as unknown as Array<{ id: string }>;
    if (inserted.length > 0) {
      this.logger.warn(
        `[妆造永久封禁] 主播 ${nickname || keySphId} 累计折算违约达 ${score} 次，已永久封禁妆造预约`,
      );
    } else {
      this.logger.log(
        `[妆造永久封禁] 主播 ${nickname || keySphId} 封禁行已存在（并发写入被唯一索引去重），跳过`,
      );
    }
  }

  /** 统计主播全历史妆造折算违约（仅妆造考勤，无日期过滤；直播考勤不参与妆造封禁记分） */
  async getMakeupBreachScore(
    nickname: string,
    sphId?: string,
  ): Promise<number> {
    // 占位值归零：调用方未归零时此处兜底，避免全体占位行合并计分
    const keySphId = this.normalizeSphId(sphId);
    // 智能双向聚合：优先以 sphId 聚合，同时无缝兼容历史存量中 associated_sph_id 为 NULL 的记录
    const whereClause = streamerMatchCondition(
      'mb.associated_sph_id',
      'mb.associated_nickname',
      keySphId,
      nickname,
    );

    // 已豁免场次不计分（#5）：豁免只加标记不改 verdict，违约记录仍永久保留
    const rows = (await this.db.execute(sql`
      SELECT a.verdict
      FROM makeup_attendance a
      JOIN makeup_booking mb ON mb.id = a.booking_id
      WHERE ${whereClause}
        AND mb.booking_type <> 'trial'
        AND a.waived_at IS NULL
    `)) as unknown as Array<{ verdict: string }>;

    let breachCount = 0;
    let lateCount = 0;
    for (const r of rows) {
      if (r.verdict === 'breach' || r.verdict === 'no_show' || r.verdict === 'absent') {
        breachCount++;
      } else if (r.verdict === 'late') {
        lateCount++;
      }
    }
    return calcBanScore(breachCount, lateCount);
  }

  /**
   * 主播妆造违规场次明细（仅真实落库词表 normal/late/breach 中的非正常判定，排除 trial；
   * 落库值只有 normal/late/breach，按 on_time 过滤恒真——正常记录会混入明细误导复核。
   * 供封禁列表接口组装系统自动封禁行的违规明细）
   *
   * 已豁免场次**保留在明细中**（#5：违约记录永久保留），以 waived/waiveReason 标记下发，
   * 由前端展示「已豁免」——豁免只影响计分（getMakeupBreachScore 排除），不影响明细可见性。
   */
  async listMakeupViolations(
    nickname: string,
    sphId?: string,
  ): Promise<MakeupBanViolation[]> {
    // 占位值归零：与计分同形，避免占位主播看到全体占位行的明细
    const keySphId = this.normalizeSphId(sphId);
    const whereClause = streamerMatchCondition(
      'mb.associated_sph_id',
      'mb.associated_nickname',
      keySphId,
      nickname,
    );
    const rows = (await this.db.execute(sql`
      SELECT mb.booking_date, a.slot_index, mb.slot_name,
             a.artist_name, a.verdict, a.booking_id, a.reason, a.waived_at, a.waive_reason
      FROM makeup_attendance a
      JOIN makeup_booking mb ON mb.id = a.booking_id
      WHERE ${whereClause}
        AND mb.booking_type <> 'trial'
        AND a.verdict <> 'normal'
      ORDER BY mb.booking_date ASC, a.slot_index ASC
    `)) as unknown as Array<{
      booking_date: string;
      slot_index: number;
      slot_name: string;
      artist_name: string;
      verdict: string;
      booking_id: string;
      reason: string | null;
      waived_at: string | null;
      waive_reason: string | null;
    }>;
    return rows.map((r) => ({
      bookingId: r.booking_id,
      bookingDate: r.booking_date,
      slotIndex: r.slot_index,
      slotName: r.slot_name,
      artistName: r.artist_name,
      verdict: r.verdict,
      waived: r.waived_at != null,
      waiveReason: r.waive_reason,
      reason: r.reason,
    }));
  }

  /**
   * 单场违约豁免（#5）：把若干场违约考勤记录标记为已豁免——不计入封禁累计，
   * 记录本身永久保留（不删行、不改 verdict）。
   *
   * 豁免后自动重算：调用 evaluateMakeupBan，折算分 <4 时既有「自动纠偏」会清除
   * 系统生成的封禁行（管理员手动封禁不受影响）；分数仍 ≥4 则封禁保留。返回体里的
   * banLifted 表达「豁免前有系统封禁、豁免后没了」，供前端提示自动解封。
   *
   * 校验逐条收集文案（一次提交多场时，不因单场失效而整体静默）：
   * 行不存在 / 判定为正常履约 / 试播场次 / 已被豁免 / 原因缺失。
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
      SELECT a.booking_id, a.verdict, a.waived_at, mb.booking_date,
             mb.booking_type, mb.associated_nickname, mb.associated_sph_id
      FROM makeup_attendance a
      JOIN makeup_booking mb ON mb.id = a.booking_id
      WHERE a.booking_id = ANY(ARRAY[${sql.join(
        bookingIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[])
    `)) as unknown as Array<{
      booking_id: string;
      verdict: string;
      waived_at: string | null;
      booking_date: string | Date;
      booking_type: string | null;
      associated_nickname: string | null;
      associated_sph_id: string | null;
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
      if (row.verdict === 'normal') {
        errors.push(`${dateLabel} 为正常履约，无需豁免`);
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
      const nickname = (row.associated_nickname ?? '').trim();
      const sphId = this.normalizeSphId(row.associated_sph_id ?? undefined);
      if (!nickname && !sphId) {
        errors.push(`${dateLabel} 缺少主播归属信息，无法计入封禁重算`);
        continue;
      }
      affected.set(sphId ? `sph:${sphId}` : `name:${nickname}`, { nickname, sphId });
    }
    if (errors.length > 0) {
      throw new BadRequestException(errors.join('；'));
    }

    // 2. 记录豁免前的系统自动封禁状态（用于 banLifted 判定）
    const beforeBans = new Map<string, boolean>();
    for (const [key, info] of affected) {
      beforeBans.set(key, await this.hasSystemAutoBan(info.nickname, info.sphId));
    }

    // 3. 落豁免标记（只加标记：不改 verdict、不删行）
    await this.db.execute(sql`
      UPDATE makeup_attendance
      SET waived_at = now(), waived_by = ${operatorName},
          waive_reason = ${reason}, waive_image_url = ${params.imageUrl || null}
      WHERE booking_id = ANY(ARRAY[${sql.join(
        bookingIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]) AND waived_at IS NULL
    `);

    // 4. 重算封禁（既有纠偏：折算分 <4 时清除系统自动封禁行）
    let banLifted = false;
    for (const [key, info] of affected) {
      await this.evaluateMakeupBan(info.nickname, info.sphId || undefined).catch(
        (e: unknown) => {
          this.logger.error(
            `豁免后封禁重算失败：${e instanceof Error ? e.message : String(e)}`,
          );
        },
      );
      const after = await this.hasSystemAutoBan(info.nickname, info.sphId);
      if (beforeBans.get(key) && !after) banLifted = true;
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
      `管理员 [${operatorName}] 豁免妆造违约 ${bookingIds.length} 场（${[...affected.keys()].join('、')}）${banLifted ? '，封禁已自动解除' : ''}`,
    );
    return {
      success: true,
      message: banLifted
        ? `已豁免 ${bookingIds.length} 场违约记录，该主播封禁已自动解除`
        : `已豁免 ${bookingIds.length} 场违约记录（违约记录保留，封禁按新折算分重算）`,
      waivedCount: bookingIds.length,
      banLifted,
    };
  }

  /** 妆造域主播履约台账（含全历史违约/迟到记录与封禁状态） */
  async getStreamerLedger(keyword: string): Promise<MakeupStreamerLedgerResponse> {
    return getMakeupStreamerLedger(this.db, keyword);
  }

  /** 该主播当前是否存在系统自动封禁行（豁免前后对比用；管理员手动封禁不计入） */
  private async hasSystemAutoBan(
    nickname: string,
    sphId?: string,
  ): Promise<boolean> {
    const keySphId = this.normalizeSphId(sphId);
    if (!nickname && !keySphId) return false;
    const banCheck = streamerMatchCondition('sph_id', 'nickname', keySphId, nickname);
    const rows = (await this.db.execute(sql`
      SELECT 1 FROM makeup_streamer_ban
      WHERE banned_by = '系统自动' AND (${banCheck})
      LIMIT 1
    `)) as unknown as Array<Record<string, unknown>>;
    return rows.length > 0;
  }
}
