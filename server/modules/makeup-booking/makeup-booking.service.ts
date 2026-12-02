import {
  Injectable,
  Inject,
  Logger,
  ConflictException,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import dayjs from 'dayjs';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@server/platform';
import { makeupBooking, makeupRoom, streamerScore, conflictLog, liveBooking } from '@server/database/schema';
import { requireRoomBookable } from '@server/common/room-bookable';
import { eq, and, or, asc, desc, inArray, gte, isNull, sql, type SQL } from 'drizzle-orm';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { AuditService } from '@server/modules/audit/audit.service';
import {
  MAKEUP_SLOTS,
  MAKEUP_SLOT_MINUTES,
  MAKEUP_SLOT_START_MINUTES,
  allowedMakeupSlotsForLiveStarts,
  formatMakeupSlotWindowMessage,
  type CreateMakeupBookingBody,
  type CreateMakeupBookingResponse,
  type MakeupBookingSlotItem,
  type MakeupBookingType,
  type MyMakeupBookingItem,
  type UpdateMakeupEffectBody,
  type MakeupBanItem,
  type MakeupBanListResponse,
  isMakeupCancelNoShow,
  isMakeupBookingEnded,
  isMakeupSlotStarted,
  mapAttendanceStatusToVerdict,
} from '@shared/makeup-booking';
import type { MakeupBookingStatus } from '@shared/api.interface';
import { MISSING_WAREHOUSE_SCORE } from '@shared/streamer-score';
import { resolveReplacementOutcome } from '@shared/replacement';
import {
  ACTIVE_LIVE_BOOKING_STATUSES,
  ACTIVE_MAKEUP_BOOKING_STATUSES,
} from '@shared/booking-status';
import { isMakeupOverrideWindow, isValidDateStr } from '@shared/booking-window';
import { isCancelDenied, resolveCancelDecision } from '@shared/cancellation-policy';
import { assertNever } from '@server/common/utils/assert-never';
import { SystemSettingsService } from '@server/modules/system-settings/system-settings.service';
import { DEFAULT_SYSTEM_SETTINGS, isDateBookableBySettings } from '@shared/system-settings';
import { isAdminUserId } from '@server/common/admin-ids';
import { resolveUserRoles } from '@server/common/roles';
import { resolveStaffByUserId } from '@server/common/staff-registry';
import type { StaffRecord } from '@server/common/staff-registry';
import { isOwnArtistSlot } from '@server/common/artist-slot';
import { assertNotMakeupBanned as assertNotMakeupBannedGuard } from '@server/common/makeup-ban-guard';
import {
  assertResponsibleOperator,
  isResponsibleBookingOwner,
} from '@server/common/responsible-operator';
import {
  claim,
  occupants,
  type MakeupClaimContext,
} from '@server/common/makeup-occupancy';
import { resolveReplacementAlertReceivers } from '@server/common/replacement-alert';
import { enqueueAppointmentStatusNotification } from '@server/common/booking-status-notify';
import type { SqlExecutor } from '@server/common/booking-lock';
import { BOOKING_TYPE_FALLBACK } from '@shared/booking-type-labels';
import { liveBookingStreamerIdentity } from '@server/common/live-identity';

interface StreamerScoreRow {
  nickname: string;
  /** 查不到数仓评分时为 undefined，调用方按 MISSING_WAREHOUSE_SCORE（-1）参与判定 */
  compositeScore?: number;
}

/**
 * 是否妆造师。
 *
 * ⚠️ 一律按**角色**判定（`staff_role`，经名册快照），不要按登录姓名比名单。
 * 本文件里同名判断此前有**三处各自内联**的环境变量副本
 * （`process.env.MAKEUP_ARTIST_NAMES ?? '示例妆造师'`），它们是历史遗留：
 * 姓名可变可重名，且三份副本随时可能漂移。现在统一收敛到这一个函数。
 */
function isMakeupArtistUser(userId: string): boolean {
  return resolveUserRoles(userId).includes('makeup_artist');
}

/**
 * 妆造档位需落在**任一场**直播开播前 2 小时窗口内（晚开播无匹配档位时兜底最后一档；
 * 开播早于第一档开始的场次无兜底——过早场次不存在开播前档位，不放行兜底档）。
 *
 * 当日有多场直播预约时窗口取并集——口径见 `CONTEXT.md` 的「妆造档位窗口」。
 * 调用方须保证 `liveStartHours` 非空（空数组会让所有档位都被判为越窗）。
 * 拒绝文案由 `formatMakeupSlotWindowMessage` 统一生成，与前端提交前校验共用同一份。
 */
function assertMakeupSlotInLiveWindow(
  slotIndex: number,
  liveStartHours: number[],
): void {
  const allowedSlotIndexes = allowedMakeupSlotsForLiveStarts(
    liveStartHours.map((hour) => hour * 60),
  );
  if (!allowedSlotIndexes.includes(slotIndex)) {
    throw new BadRequestException(
      formatMakeupSlotWindowMessage(liveStartHours, allowedSlotIndexes),
    );
  }
}

@Injectable()
export class MakeupBookingService {
  private readonly logger = new Logger(MakeupBookingService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly externalStreamer: ExternalStreamerService,
    private readonly maintenance: RoomMaintenanceService,
    private readonly makeupAttendanceService: MakeupAttendanceService,
    private readonly outboxService: OutboxService,
    private readonly auditService: AuditService,
    private readonly settingsService?: SystemSettingsService,
  ) {}

  /**
   * 妆造师本人（名册记录）：用于判定其档位归属。
   *
   * 归属口径见 `@server/common/artist-slot`：名册展示名一致，或该档位在其**负责工位**里
   * （`staff.artist_slots`）。⚠ 2026-09-29 起**档位归属校验已临时放宽**
   * （`updateMakeupEffect` 内），本函数当前只用于「编辑了非本人名下档位」的 warning 观测，
   * 不再参与放行/拒绝判定——原因与收紧条件见 `updateMakeupEffect` 处的注释块。
   */
  private resolveOwnArtistStaff(userId: string): StaffRecord | null {
    const record = resolveStaffByUserId(userId);
    if (!record || record.status !== 'active') return null;
    const hasRole = record.roles.some(
      (item) => item.role === 'makeup_artist' && item.active,
    );
    return hasRole ? record : null;
  }

  /**
   * 查询某日该昵称**全部** trial（新人试播）直播排班的开播小时（升序）。
   *
   * **新人按昵称匹配**：新人没有稳定 SphID（排班里存的是 `TRIAL` 之类的占位值），
   * 所以这一域只能按名字认人。当日有多个试播排班时，档位窗口按各场开播时刻取并集
   * （`CONTEXT.md` 的「妆造档位窗口」），因此不能再取「最早一场」。
   */
  private async findTrialLiveBookingStartHours(
    bookingDate: string,
    nickname: string,
  ): Promise<number[]> {
    const keyNickname = (nickname ?? '').trim();
    if (!keyNickname) return [];
    const rows = await this.db
      .select({ startHour: liveBooking.startHour })
      .from(liveBooking)
      .where(
        and(
          eq(liveBooking.streamerNickname, keyNickname),
          eq(liveBooking.bookingDate, bookingDate),
          eq(liveBooking.bookingType, 'trial'),
          inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        ),
      )
      .orderBy(asc(liveBooking.startHour));
    return rows.map((row) => row.startHour);
  }

  /**
   * 查询某日该主播**全部**非终态直播预约的开播小时（升序）。
   *
   * 妆造预检与妆造创建共用这一份查询：口径分叉过就会重新长出「预检说没有、接口却能创建」
   * 这类不一致。
   *
   * **匹配口径（业务确认，2026-10-19 补例外）**：签约主播仍然**必须 SphID 一致**——
   * 库里存了真实 SphID 的记录只按 ID 匹配，不给昵称兜底（避免同名主播串数据）。
   * 但**占位 SphID 例外**：新主播首次预约时数仓还没有 `platform_code`，入口只能手填昵称，
   * 写入侧落的是 `NEW_STREAMER`（试播落 `TRIAL`、管理员补录落 `SPH_ADMIN`）。数仓回填
   * 真实 SphID 后，若仍严格要求 ID 相等，运营会撞上「直播预约明明存在，妆造却说没有」。
   * 占位值本来就不承担身份（见 `isPlaceholderSphId`），此时降级按昵称匹配。
   * 只有「只填昵称、没选主播」那种提交（页面允许）才整体退回按昵称匹配。
   * 条件构造在 `@server/common/live-identity`（与直播+妆造联动共用一份，勿在此重写）。
   * 新人试播走 `findTrialLiveBookingStartHours`，那一域按昵称。
   *
   * ⚠️ 不要把所有记录都改成「ID 或昵称」：那会把同名但不同 SphID 的两个主播串成一个人，
   * 与业务确认的「签约主播必须 ID 一致」冲突。占位值降级是例外，不是放松口径。
   */
  private async findLiveBookingStartHours(
    bookingDate: string,
    sphId: string,
    nickname: string,
  ): Promise<number[]> {
    const identity = liveBookingStreamerIdentity(sphId, nickname);
    if (!identity) return [];
    const rows = await this.db
      .select({ startHour: liveBooking.startHour })
      .from(liveBooking)
      .where(
        and(
          identity,
          eq(liveBooking.bookingDate, bookingDate),
          inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        ),
      )
      .orderBy(asc(liveBooking.startHour));
    return rows.map((row) => row.startHour);
  }

  /** 校验主播未被封禁（全历史累计折算违约 ≥ 4 永久禁止妆造预约，须管理员解除） */
  private async assertNotMakeupBanned(
    sphId: string,
    nickname: string,
  ): Promise<void> {
    await assertNotMakeupBannedGuard(
      {
        db: this.db,
        makeupAttendanceService: this.makeupAttendanceService,
        logger: this.logger,
      },
      sphId,
      nickname,
    );
  }

  /** 主播封禁列表（管理员）：加载时先对系统自动封禁行批量纠偏（纯妆造折算分 <4 即时清除） */
  async listMakeupBans(): Promise<MakeupBanListResponse> {
    try {
      await this.remediateSystemAutoBans();
      const rows = (await this.db.execute(sql`
        SELECT id, nickname, sph_id, ban_reason, banned_by, created_at
        FROM makeup_streamer_ban
        WHERE COALESCE(banned_by, '') = '系统自动'
        ORDER BY created_at DESC
      `)) as unknown as Array<{
        id: string;
        nickname: string;
        sph_id: string | null;
        ban_reason: string | null;
        banned_by: string | null;
        created_at: Date;
      }>;
      const items: MakeupBanItem[] = rows.map((r) => ({
        id: r.id,
        nickname: r.nickname,
        sphId: r.sph_id ?? undefined,
        banReason: r.ban_reason ?? undefined,
        bannedBy: r.banned_by ?? undefined,
        createdAt: new Date(r.created_at).toISOString(),
      }));
      // 系统自动封禁行补充违规场次明细（管理员定位具体哪几场违约导致封禁）
      for (const item of items) {
        if (item.bannedBy !== '系统自动') continue;
        try {
          item.violations = await this.makeupAttendanceService.listMakeupViolations(
            item.nickname,
            item.sphId,
          );
        } catch (err) {
          this.logger.debug(
            `违规明细查询失败（降级为空）：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      return { items };
    } catch (err) {
      this.logger.debug(`listMakeupBans 异常（降级返回空列表）：${err instanceof Error ? err.message : String(err)}`);
      return { items: [] };
    }
  }

  /** 批量纠偏系统自动封禁行：纯妆造折算分 < 4 的存量自动封禁即时清除（如历史直播考勤连坐产生的误封） */
  private async remediateSystemAutoBans(): Promise<void> {
    try {
      const autoRows = (await this.db.execute(sql`
        SELECT nickname, sph_id
        FROM makeup_streamer_ban
        WHERE COALESCE(banned_by, '') = '系统自动'
      `)) as unknown as Array<{ nickname: string; sph_id: string | null }>;
      for (const r of autoRows) {
        await this.makeupAttendanceService
          .evaluateMakeupBan(r.nickname ?? '', r.sph_id || undefined)
          .catch((e: unknown) => {
            this.logger.error(
              `封禁纠偏失败：${e instanceof Error ? e.message : String(e)}`,
            );
          });
      }
    } catch (err) {
      this.logger.debug(
        `系统自动封禁批量纠偏失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 解除主播封禁（管理员）。系统自动封禁行删除前先写豁免记录：违约记录保留，
   * 同一次触发不再生效，新违约重新触发。
   * 可选填写解除原因（#5「留存解除封禁的原因」；不填沿用默认文案）。
   */
  async unbanMakeup(
    id: string,
    operatorName = '',
    reason = '',
  ): Promise<{ success: boolean; message: string }> {
    const rows = (await this.db.execute(sql`
      SELECT id, nickname, sph_id, banned_by
      FROM makeup_streamer_ban
      WHERE id = ${id}
      LIMIT 1
    `)) as unknown as Array<{
      id: string;
      nickname: string | null;
      sph_id: string | null;
      banned_by: string | null;
    }>;
    if (rows.length === 0) {
      throw new NotFoundException('封禁记录不存在');
    }
    const ban = rows[0];

    if ((ban.banned_by ?? '').trim() !== '系统自动') {
      throw new BadRequestException(
        '该记录为管理员手动全站封禁，请前往「直播间封禁 → 手动全站限制」解除',
      );
    }

    const keySphId = (ban.sph_id ?? '').trim();
    const keyNickname = (ban.nickname ?? '').trim();
    const streamerKey = keySphId ? `sph:${keySphId}` : `name:${keyNickname}`;
    const score = await this.makeupAttendanceService.getMakeupBreachScore(
      keyNickname,
      keySphId || undefined,
    );
    const scopeKey = `count:${score}`;
    const cleanReason = (reason ?? '').trim();
    await this.db.execute(sql`
      INSERT INTO ban_lift_record (domain, streamer_key, sph_id, nickname, scope_key, lifted_by, reason)
      VALUES ('makeup', ${streamerKey}, ${keySphId || null}, ${keyNickname || null},
              ${scopeKey}, ${operatorName || '管理员'},
              ${cleanReason || '管理员解除妆造累计封禁（违约记录保留）'})
      ON CONFLICT (domain, streamer_key, scope_key) DO NOTHING
    `);
    this.logger.log(
      `管理员 [${operatorName || 'Admin'}] 已解除主播 [${keyNickname || keySphId}] 妆造累计封禁（豁免 count:${score}，违约记录保留）`,
    );

    await this.db.execute(sql`
      DELETE FROM makeup_streamer_ban WHERE id = ${id}
    `);
    return {
      success: true,
      message: '已解除该主播的妆造预约封禁（违约记录保留，新增违约将重新触发）',
    };
  }

  /** 新人试妆预检：当日该昵称有哪些试播排班（前端提交前调用，避免晦涩 400） */
  async checkTrialBooking(bookingDate: string, nickname: string) {
    if (!nickname || !isValidDateStr(bookingDate ?? '')) {
      return { hasTrial: false, trialStartHours: [], message: '参数不完整' };
    }
    const trialStartHours = await this.findTrialLiveBookingStartHours(
      bookingDate,
      nickname.trim(),
    );
    const hasTrial = trialStartHours.length > 0;
    return {
      hasTrial,
      trialStartHours,
      message: hasTrial
        ? '当日已有试播排班，可预约新人妆造'
        : '新人试妆前需先预约当天直播间试播（trial），请先在直播间预约中添加试播排班',
    };
  }

  /**
   * 主播妆造预检：当日该主播有哪些直播排班（前端提交前调用，避免晦涩 400）。
   *
   * 返回**全部**场次的开播小时：妆造档位窗口按各场开播时刻取并集，只回一场会让前端
   * 把当天第二场及以后对应的档位全部禁用，把运营往错的档位上赶。
   */
  async checkLiveBooking(bookingDate: string, sphId: string, nickname: string) {
    if ((!sphId && !nickname) || !/^\d{4}-\d{2}-\d{2}$/.test(bookingDate ?? '')) {
      return { hasLive: false, liveStartHours: [], message: '参数不完整' };
    }
    const liveStartHours = await this.findLiveBookingStartHours(
      bookingDate,
      sphId,
      nickname,
    );
    const hasLive = liveStartHours.length > 0;
    return {
      hasLive,
      liveStartHours,
      message: hasLive
        ? '当日已有直播排班，可预约妆造'
        : '该主播当天还没有直播间预约，请先预约直播间后再预约妆造师',
    };
  }

  /**
   * 化妆间列表（仅**启用中**的房间，按 sortOrder 排序）。
   *
   * 这里原先有一段「不足 2 个时自动补种『化妆间1/2』」的逻辑，用来预留固定数量。
   * 它已随「管理员在页面上自定义增删」一并删除：房间数量应当由人决定，
   * 而不是由系统在读列表时顺手写库——那种「读操作产生写」会让「谁建了这个房间」无从追溯。
   */
  async getMakeupRooms() {
    const rooms = await this.db
      .select({ id: makeupRoom.id, name: makeupRoom.name, tags: makeupRoom.tags })
      .from(makeupRoom)
      .where(and(eq(makeupRoom.active, true), isNull(makeupRoom.deletedAt)))
      .orderBy(asc(makeupRoom.sortOrder), asc(makeupRoom.name));
    return {
      items: rooms.map((r) => ({
        id: r.id,
        name: r.name,
        ...(Array.isArray(r.tags) ? { tags: r.tags } : {}),
      })),
    };
  }

  /** 某日某化妆间档位状态（仅 confirmed 预约） */
  async getBookings(
    date: string,
    roomId: string,
  ): Promise<{ items: MakeupBookingSlotItem[] }> {
    if (!date || !roomId) return { items: [] };

    const bookings = await this.db
      .select({
        id: makeupBooking.id,
        slotIndex: makeupBooking.slotIndex,
        slotName: makeupBooking.slotName,
        artistName: makeupBooking.artistName,
        status: makeupBooking.status,
        associatedSphId: makeupBooking.associatedSphId,
        associatedNickname: makeupBooking.associatedNickname,
        bookingType: makeupBooking.bookingType,
        makeupEffect: makeupBooking.makeupEffect,
        attendanceStatus: makeupBooking.attendanceStatus,
        makeupEffectImage: makeupBooking.makeupEffectImage,
        onscreenImage: makeupBooking.onscreenImage,
      })
      .from(makeupBooking)
      .where(
        and(
          eq(makeupBooking.bookingDate, date),
          eq(makeupBooking.roomId, roomId),
          inArray(makeupBooking.status, [...ACTIVE_MAKEUP_BOOKING_STATUSES]),
        ),
      );

    const sphIds: string[] = bookings.map((b) => b.associatedSphId);
    const scoreMap = new Map<string, StreamerScoreRow>();
    if (sphIds.length > 0) {
      // 按《主播分级评分表》实时评分（流水/签约/稳定性/守约）
      const lateRows = await this.db
        .select({ sphId: streamerScore.sphId, lateCount: streamerScore.lateCount })
        .from(streamerScore)
        .where(inArray(streamerScore.sphId, sphIds));
      const lateCountMap = new Map(
        lateRows.map((s) => [s.sphId, Number(s.lateCount ?? 0)]),
      );
      const liveScores = await this.externalStreamer.getLiveScoreMap(
        sphIds,
        lateCountMap,
      );
        for (const s of sphIds) {
        const info = liveScores.get(s);
        if (info) {
          scoreMap.set(s, {
            nickname: info.nickname ?? '',
            compositeScore: info.score,
          });
        }
      }
    }

    const items: MakeupBookingSlotItem[] = bookings.map((b) => {
      const sc = scoreMap.get(b.associatedSphId);
      return {
        id: b.id,
        slotIndex: b.slotIndex,
        slotName: b.slotName,
        artistName: b.artistName,
        status: b.status as MakeupBookingStatus,
        // 优先展示手动输入保存的昵称；否则用外部评分反查
        associatedStreamer: b.associatedNickname ?? sc?.nickname ?? '',
        associatedNickname: b.associatedNickname ?? undefined,
        bookingType: (b.bookingType as MakeupBookingType | undefined) ?? BOOKING_TYPE_FALLBACK,
        compositeScore: sc?.compositeScore,
        makeupEffect: b.makeupEffect,
        attendanceStatus: b.attendanceStatus,
        makeupEffectImage: b.makeupEffectImage,
        onscreenImage: b.onscreenImage,
      };
    });
    return { items };
  }

  /** 提交预约：冲突检测 + 关联主播评分择优 */
  async createBooking(
    body: CreateMakeupBookingBody,
    userId: string,
    userName = '',
  ): Promise<CreateMakeupBookingResponse> {
    // 身份判定（#管理员权限）：
    // - 管理员：预约窗口与「档位已过」两道时间限制豁免，用于补录历史场次
    //   （补录后实播流水按「主播+日期」自动回填，无需额外动作）；
    // - 预演：管理员带 preview=true 时以「普通运营」身份跑完整校验链但不落库，
    //   用于发现运营侧会被拦截的问题（也用于管理员自查）。非管理员携带 preview 一律忽略。
    const requestIsAdmin = isAdminUserId(userId);
    const isPreview = body.preview === true && requestIsAdmin;
    const isAdminActor = requestIsAdmin && !isPreview;
    const settings = this.settingsService
      ? await this.settingsService.getCurrentSettings()
      : DEFAULT_SYSTEM_SETTINGS;
    if (!settings.enableMakeupBooking) throw new ForbiddenException('妆造预约模块已停用，不能新建预约');
    // 妆造师仅可查看预约与提交妆造反馈，不可发起/取消预约。
    // 判定走角色（名册快照），不按登录姓名比名单——姓名可变可重名。
    // 预演按「普通运营」处理，不触发妆造师分支。
    if (!isPreview && isMakeupArtistUser(userId)) {
      throw new ForbiddenException('妆造师仅可查看预约与提交妆造反馈');
    }
    const {
      roomId,
      bookingDate,
      slotIndex,
      artistName,
      associatedSphId,
      associatedNickname,
      operatorName,
      bookingType = 'streamer',
    } = body;
    if (!['streamer', 'trial', 'short_video'].includes(bookingType)) {
      throw new BadRequestException('无效的妆造预约分类');
    }
    // 决策1A（冒名防护）：普通运营的运营名强制取登录身份，忽略请求体传入——
    // 归属判定与飞书通知按姓名触达，可伪造运营名即可把预约挂进他人列表；
    // 管理员补录历史场次时保留指定权（填「当时的运营名」以正确归台账）
    const resolvedOperatorName =
      (isAdminActor && operatorName?.trim()) || userName || '运营';

    // 封禁校验：全历史累计折算违约（迟到2次=1次违约）≥ 4 的主播永久不可预约妆造，须管理员解除
    await this.assertNotMakeupBanned(
      associatedSphId ?? '',
      associatedNickname ?? '',
    );
    // 关联主播需有 SphID 或昵称至少其一（试播主播可能只有昵称）
    if (
      !roomId ||
      !bookingDate ||
      !artistName ||
      (!associatedSphId && !associatedNickname) ||
      !resolvedOperatorName
    ) {
      throw new BadRequestException('缺少必填字段');
    }
    // 房间有效性守卫（票 09）：不存在/停用 → 400（与直播域共用 requireRoomBookable，
    // 此前仅前端下拉隐藏，直调 API 可为不存在/停用房间建单，最终撞外键变无解释 500）
    await requireRoomBookable(this.db, makeupRoom, roomId, 'makeup');
    if (!isValidDateStr(bookingDate)) {
      throw new BadRequestException('预约日期格式无效（应为合法的 YYYY-MM-DD 日历日期）');
    }
    // 开放窗口校验：本周始终可约；下一周（下周一至周日）每周五 16:00 开放
    // （管理员豁免：补录历史场次用；预演按普通运营跑，照常生效）
    if (!isAdminActor && !isDateBookableBySettings(bookingDate, settings)) {
      throw new BadRequestException(
        '该日期不在可预约范围内（本周始终可约；下一周请等待每周五 16:00 开放）',
      );
    }
    // 创建侧守卫：档位开始时刻已过（含进行中）不可约，避免「约得上却取消不了」
    // （管理员豁免：补录历史场次用；预演按普通运营跑，照常生效）
    if (!isAdminActor && isMakeupSlotStarted(bookingDate, slotIndex)) {
      throw new BadRequestException('该档位时段已过，不可预约');
    }
    // 责任运营校验：仅 streamer 分类（签约主播）校验，trial / short_video 不限制
    await assertResponsibleOperator(
      this.db,
      associatedSphId ?? '',
      associatedNickname ?? '',
      {
        skip: bookingType !== 'streamer',
        userId,
        userName,
        resolveWarehouseOperator: (id: string) =>
          this.externalStreamer.getOperatorNameBySphId(id),
        // 预演：管理员也按普通运营跑这条校验（暴露「非责任运营会被拦」）
        treatAsNonAdmin: isPreview,
      },
    );
    // 前置校验（按妆造预约分类）：
    // 1. streamer（主播预约，提供 SphID）：必须当天先有直播间预约，且档位需落在**任一场**开播前 2 小时窗口内
    // 2. trial（新人预约，仅提供姓名）：必须当天先有 trial（试播）直播间预约，同样按各场窗口的并集校验
    // 3. short_video（短视频预约）：无需绑定直播间排班
    // 管理员豁免（#管理员权限）：补录历史场次时当天可能本就没有直播预约，
    // 豁免「须先有直播预约」与「档位窗口」两项；普通运营照旧。
    if (!isAdminActor && bookingType === 'trial') {
      const trialStartHours = await this.findTrialLiveBookingStartHours(
        bookingDate,
        associatedNickname ?? associatedSphId ?? '',
      );
      if (trialStartHours.length === 0) {
        throw new BadRequestException(
          '新人试妆前需先预约当天直播间试播（trial），请先在直播间预约中添加试播排班',
        );
      }
      assertMakeupSlotInLiveWindow(slotIndex, trialStartHours);
    } else if (!isAdminActor && bookingType === 'streamer') {
      const liveStartHours = await this.findLiveBookingStartHours(
        bookingDate,
        associatedSphId ?? '',
        associatedNickname ?? '',
      );
      if (liveStartHours.length === 0) {
        throw new BadRequestException(
          '该主播当天还没有直播间预约，请先预约直播间后再预约妆造师',
        );
      }
      assertMakeupSlotInLiveWindow(slotIndex, liveStartHours);
    }
    const slot = MAKEUP_SLOTS.find((s) => s.index === slotIndex);
    if (!slot) throw new BadRequestException('无效的档位序号');
    const slotName = slot.name;
    // 化妆间维保校验：档位时间区间与维保重叠则不可预约
    await this.maintenance.assertMakeupSlotOpen(roomId, bookingDate, slotIndex);
    // 化妆师调休/锁定校验：化妆师该档位被锁定则不可预约
    await this.maintenance.assertMakeupArtistOpen(artistName, bookingDate, slotIndex);

    // 1. 查询同日同化妆间同档位的占用者（占用 = 非终态，见 ADR-0001）
    const existing = await occupants(this.db, { roomId, bookingDate, slotIndex });

    // 预演出口：校验链跑完后立即返回，不落库、不发通知、不写审计。
    // 占用冲突只做只读报告（真实提交下的评分替换涉及写路径，预演不模拟）。
    if (isPreview) {
      return {
        status: 'confirmed',
        preview: true,
        message:
          existing.length === 0
            ? '（预演）以运营身份提交可通过当前全部校验，档位空闲'
            : '（预演）以运营身份提交时该档位已被占用，将按评分替换规则处理（可能失败）；占用以提交瞬间为准',
      };
    }

    // 2. 无冲突 → 锁内复查后确认（并发防线：进程内 KeyedAsyncMutex 串行化，单实例部署前提；
    //    多实例横向扩容由条件唯一索引 uq_makeup_booking_room_slot 兜底（23505→409），
    //    该索引已于 2026-09-19 交付（makeup-booking.ddl.sql；2026-09-20 验收票 14 更正本注释，原「需补」已过时））
    if (existing.length === 0) {
      const writeClaim = async ({ executor: tx }: MakeupClaimContext) => {
        // 锁内复查维保与请假，防止锁外校验通过后、拿锁前被写入拦截规则
        await this.maintenance.assertMakeupSlotOpen(roomId, bookingDate, slotIndex);
        await this.maintenance.assertMakeupArtistOpen(artistName, bookingDate, slotIndex);
        const inserted = await tx
          .insert(makeupBooking)
          .values({
            roomId,
            bookingDate,
            slotIndex,
            slotName,
            artistName,
            associatedSphId: associatedSphId ?? '',
            associatedNickname: associatedNickname?.trim() || null,
            operatorName: resolvedOperatorName,
            status: 'confirmed',
            bookedBy: userId,
            bookingType,
          })
          .returning({ id: makeupBooking.id });
        const createdId = inserted[0]?.id;
        if (!createdId) throw new Error('预约创建失败');
        await this.notify(
          createdId,
          '新建',
          '已确认',
          [userId],
          { nickname: associatedNickname?.trim() || null, sphId: associatedSphId ?? '' },
          tx,
        );
        return createdId;
      };
      await claim(
        this.db,
        {
          range: { roomId, bookingDate, slotIndex },
          busyMessage: '该档位刚被预约，请刷新后重试',
        },
        writeClaim,
      );
      return { status: 'confirmed', message: '预约成功' };
    }

    // 3. 有冲突 → 仅周五 17:00-21:00 让步窗口内提交的预约才允许评分替换，其余时间先到先得
    if (!settings.enableScoreReplacement) {
      throw new ConflictException('高分置换已停用，该档位已被预约');
    }
    const ex = existing[0];
    if (!isMakeupOverrideWindow()) {
      throw new ConflictException('该档位已被预约，先到先得，无法替换');
    }

    // 新人/短视频预约无后台评分数据，优先级低：
    //  - 新人提交遇到冲突时不能替换他人（无评分可比较）
    //  - 已存在的新人预约可被评分更高或拥有评分的主播替换
    const newScore = bookingType === 'streamer'
      ? await this.fetchScore(associatedSphId)
      : null;
    const existingScore = bookingType === 'streamer'
      ? await this.fetchScore(ex.associatedSphId)
      : null;

    if (!newScore) {
      throw new ConflictException(
        bookingType === 'trial'
          ? '新人试妆预约遇到档位冲突：新人无评分、优先级较低，请选择其他档位'
          : '短视频预约遇到档位冲突：无评分、优先级较低，请选择其他档位',
      );
    }

    // 评分门槛与直播域共用同一规则（resolveReplacementOutcome）：
    // 对方无评分（新人/短视频优先级低）视为可直接替换；有评分则须严格更高。
    // 查不到数仓评分的一方按 -1 分参与判定（业务方拍板）：既抢不动、也守不住。
    // 妆造是固定档位，时长恒为 90 分钟，不会触发超长时段禁置换。
    const slotMinutes = MAKEUP_SLOT_MINUTES[slotIndex];
    const newComposite = newScore.compositeScore ?? MISSING_WAREHOUSE_SCORE;
    if (newScore.compositeScore === undefined || newScore.compositeScore === null) {
      this.logger.warn(`[置换判定] 妆造新预约主播 ${associatedSphId} 无数仓评分数据，按 ${MISSING_WAREHOUSE_SCORE} 分参与判定`);
    }
    const existingComposite = existingScore
      ? (existingScore.compositeScore ?? MISSING_WAREHOUSE_SCORE)
      : undefined;
    if (existingScore && (existingScore.compositeScore === undefined || existingScore.compositeScore === null)) {
      this.logger.warn(`[置换判定] 妆造占用方主播 ${ex.associatedSphId} 无数仓评分数据，按 ${MISSING_WAREHOUSE_SCORE} 分参与判定`);
    }
    const replaceDecision = resolveReplacementOutcome({
      newScore: newComposite,
      occupantScores: existingScore ? [existingComposite as number] : [],
      duration: (slotMinutes.end - slotMinutes.start) / 60,
      maxDurationHours: settings.replacementMaxDurationHours,
    });
    if (replaceDecision !== 'replace') {
      throw new ConflictException('关联主播评分未高于现有预约，无法替换');
    }

    // 评分更高 -> 新预约 confirmed，现有改为 replaced（事务保证原子性）
    const roomRow = await this.db
      .select({ name: makeupRoom.name })
      .from(makeupRoom)
      .where(eq(makeupRoom.id, roomId))
      .limit(1);
    const roomName = roomRow[0]?.name ?? '';

    const writeReplaceClaim = async ({
      executor: tx,
      occupants: lockedOccupants,
    }: MakeupClaimContext) => {
      await this.maintenance.assertMakeupSlotOpen(roomId, bookingDate, slotIndex);
      await this.maintenance.assertMakeupArtistOpen(artistName, bookingDate, slotIndex);
      // 锁内复查占用者已由 claim 完成（FOR UPDATE 锁住现有行），占用者经 ctx 传入
      const occupant = lockedOccupants[0];
      if (occupant && occupant.id !== ex.id) {
        // 占用者已变更：锁前评分快照已过期，不赌置换结果，退回 409 重新评估
        throw new ConflictException('该档位刚被其他主播预约，请刷新后重试');
      }

      if (occupant) {
        await tx
          .update(makeupBooking)
          .set({ status: 'replaced', updatedAt: new Date(), updatedBy: userId })
          .where(eq(makeupBooking.id, occupant.id));
      }

      const inserted = await tx
        .insert(makeupBooking)
        .values({
          roomId,
          bookingDate,
          slotIndex,
          slotName,
          artistName,
          associatedSphId,
          associatedNickname: associatedNickname?.trim() || null,
          operatorName: resolvedOperatorName,
          status: 'confirmed',
          bookedBy: userId,
          bookingType,
        })
        .returning({ id: makeupBooking.id });
      const createdId = inserted[0]?.id;
      if (!createdId) throw new Error('预约创建失败');

      if (occupant) {
        await tx.insert(conflictLog).values({
          conflictType: 'makeup',
          roomName,
          bookingDate,
          timeSlot: slotName,
          partyAName: ex.artistName,
          partyAScore: existingScore ? String(existingScore.compositeScore) : '无评分',
          partyBName: artistName,
          partyBScore: String(newScore.compositeScore),
          winnerName: artistName,
          loserName: ex.artistName,
          relatedStreamerA: ex.associatedSphId || (existingScore
            ? existingScore.nickname
            : ((ex as { associatedNickname?: string | null }).associatedNickname ?? '新人/短视频')),
          relatedStreamerB: associatedSphId || newScore.nickname,
        });

        // 经同一事务将「被替换」通知写入 Outbox
        const existingReceivers: string[] = ex.bookedBy ? [ex.bookedBy] : [];
        await this.notify(
          ex.id,
          '已确认',
          '被替换',
          existingReceivers,
          { nickname: ex.associatedNickname, sphId: ex.associatedSphId },
          tx,
        );

        // 同步提醒白名单管理员（管理员乙、管理员甲，经 outbox 事务同写）
        const prevName = existingScore
          ? existingScore.nickname
          : ((ex as { associatedNickname?: string | null }).associatedNickname ?? '新人/短视频');
        const adminReceivers = resolveReplacementAlertReceivers();
        this.logger.log(
          `[妆造置换警报] ${roomName} ${bookingDate} ${slotName}: 主播 [${newScore.nickname}] (${newScore.compositeScore}分) 替换了 [${prevName}] (${existingScore ? existingScore.compositeScore : '无评分'}分)，已通知白名单管理员 ${adminReceivers.length} 人`,
        );
        await this.notify(
          createdId,
          `已确认(${prevName})`,
          `已被高分替换(${newScore.nickname}胜出)`,
          adminReceivers,
          { nickname: associatedNickname?.trim() || null, sphId: associatedSphId ?? '' },
          tx,
        );
      }

      // 新预约确认通知经同一事务写入 Outbox
      await this.notify(
        createdId,
        '新建',
        '已确认',
        [userId],
        { nickname: associatedNickname?.trim() || null, sphId: associatedSphId ?? '' },
        tx,
      );

      // 占用者在竞争窗口内被取消时，本次按新建确认处理（无置换对象）
      return { newId: createdId, replaced: !!occupant };
    };
    const replaceOutcome = await claim(
      this.db,
      {
        range: { roomId, bookingDate, slotIndex },
        // 刻意不传 busyMessage：占用者正是要比较并替换的对象，
        // 且还要判断它是否仍是锁前那一个（变了就退回 409 重新评估）。
      },
      writeReplaceClaim,
    );

    return {
      status: replaceOutcome.replaced ? 'replaced' : 'confirmed',
      message: replaceOutcome.replaced
        ? '关联主播评分更高，已替换原预约'
        : '预约成功',
      winnerStreamer: newScore.nickname,
      winnerScore: newScore.compositeScore,
    };
  }

  /** 我的预约列表 */
  async getMyBookings(
    userId: string,
    status: string,
    userName = '',
  ): Promise<{ items: MyMakeupBookingItem[] }> {
    // 运营/主播看"自己名下"：
    // - 匹配本人提交的记录（booked_by = 本人 userId）
    // - 或匹配本人名下的运营记录（operator_name = 当前用户名），兼容数据导入时 booked_by 为空的历史记录
    const ownerCond = userName
      ? or(eq(makeupBooking.operatorName, userName), eq(makeupBooking.bookedBy, userId))
      : eq(makeupBooking.bookedBy, userId);
    const conditions: SQL[] = [ownerCond];
    if (status && status !== 'all') {
      conditions.push(eq(makeupBooking.status, status));
    }
    // 默认仅返回近 90 天预约（历史数据保留，可按需扩展查询窗口）
    conditions.push(gte(makeupBooking.bookingDate, dayjs().subtract(89, 'day').format('YYYY-MM-DD')));
    const where = conditions.length > 1 ? and(...conditions) : conditions[0];

    const rows = await this.db
      .select({
        id: makeupBooking.id,
        bookingDate: makeupBooking.bookingDate,
        slotIndex: makeupBooking.slotIndex,
        slotName: makeupBooking.slotName,
        artistName: makeupBooking.artistName,
        associatedSphId: makeupBooking.associatedSphId,
        associatedNickname: makeupBooking.associatedNickname,
        bookingType: makeupBooking.bookingType,
        status: makeupBooking.status,
        makeupEffect: makeupBooking.makeupEffect,
        attendanceStatus: makeupBooking.attendanceStatus,
        cancelReason: makeupBooking.cancelReason,
        makeupEffectImage: makeupBooking.makeupEffectImage,
        onscreenImage: makeupBooking.onscreenImage,
        roomName: makeupRoom.name,
      })
      .from(makeupBooking)
      .leftJoin(makeupRoom, eq(makeupRoom.id, makeupBooking.roomId))
      .where(where)
      .orderBy(desc(makeupBooking.bookingDate), desc(makeupBooking.createdAt));

    // 批量查关联主播昵称
    const sphIds: string[] = rows.map((r) => r.associatedSphId);
    const nicknameMap = new Map<string, string>();
    if (sphIds.length > 0) {
      const scores = await this.db
        .select({ sphId: streamerScore.sphId, nickname: streamerScore.nickname })
        .from(streamerScore)
        .where(inArray(streamerScore.sphId, sphIds));
      for (const s of scores) nicknameMap.set(s.sphId, s.nickname);
    }

    // 批量查被替换记录的冲突日志，还原保留方信息
    const conflictMap = new Map<string, { winnerStreamer: string; winnerScore: number }>();
    const replaced = rows.filter((r) => r.status === 'replaced');
    if (replaced.length > 0) {
      const losers = [...new Set(replaced.map((r) => r.artistName))];
      const logs = await this.db
        .select()
        .from(conflictLog)
        .where(
          and(eq(conflictLog.conflictType, 'makeup'), inArray(conflictLog.loserName, losers)),
        );
      for (const r of replaced) {
        const roomName = r.roomName ?? '';
        const matches = logs
          .filter(
            (l) =>
              l.loserName === r.artistName &&
              l.bookingDate === r.bookingDate &&
              l.timeSlot === r.slotName &&
              l.roomName === roomName,
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        const latest = matches[0];
        if (latest) {
          conflictMap.set(r.id, {
            winnerStreamer: latest.relatedStreamerB ?? latest.winnerName,
            winnerScore: Number(latest.partyBScore),
          });
        }
      }
    }

    const items: MyMakeupBookingItem[] = rows.map((r) => {
      const win = conflictMap.get(r.id);
      return {
        id: r.id,
        roomName: r.roomName ?? '',
        bookingDate: r.bookingDate,
        slotIndex: r.slotIndex,
        slotName: r.slotName,
        artistName: r.artistName,
        // 优先展示手动输入保存的昵称；否则用主库反查
        associatedStreamer: r.associatedNickname ?? nicknameMap.get(r.associatedSphId) ?? '—',
        bookingType: (r.bookingType as MakeupBookingType | undefined) ?? BOOKING_TYPE_FALLBACK,
        status: r.status as MakeupBookingStatus,
        makeupEffect: r.makeupEffect,
        attendanceStatus: r.attendanceStatus,
        cancelReason: r.cancelReason,
        makeupEffectImage: r.makeupEffectImage,
        onscreenImage: r.onscreenImage,
        winnerStreamer: win?.winnerStreamer,
        winnerScore: win?.winnerScore,
      };
    });
    return { items };
  }

  /** PATCH /api/makeup-bookings/:id/effect — 更新妆效与考勤状态 */
  async updateMakeupEffect(
    id: string,
    body: UpdateMakeupEffectBody,
    userId: string,
    userName = '',
  ): Promise<{ success: boolean; message: string }> {
    // 角色权限：管理员可填任意图；妆造师只可填「妆造图」；运营只可填「上镜图」
    const isAdmin = isAdminUserId(userId);
    const isMakeupArtist = isMakeupArtistUser(userId);

    const patch: Partial<typeof makeupBooking.$inferInsert> = {};
    // 上镜效果文字描述：仅管理员/运营可填写，妆造师只可提交妆造效果图
    if (body.makeupEffect !== undefined) {
      if (!isAdmin && isMakeupArtist) {
        throw new ForbiddenException('妆造师仅可提交妆造效果图');
      }
      patch.makeupEffect = body.makeupEffect;
    }
    // 考勤状态：管理员可编辑任意档位；妆造师可编辑任意档位但**仅限妆造相关字段**——
    // 档位归属校验已于 2026-09-29 临时放宽（见下方 updateMakeupEffect 的归属判定注释块）。
    if (body.attendanceStatus !== undefined) {
      if (!isAdmin && !isMakeupArtist) {
        throw new ForbiddenException('仅管理员或妆造师可编辑考勤状态');
      }
      patch.attendanceStatus = body.attendanceStatus;
    }
    // 妆造图（妆造师专属）：非管理员且非妆造师时不允许填写
    if (body.makeupEffectImage !== undefined) {
      if (!isAdmin && !isMakeupArtist) {
        throw new BadRequestException('只有妆造师可以填写妆造效果图');
      }
      patch.makeupEffectImage = body.makeupEffectImage;
    }
    // 上镜图（运营专属）：非管理员且非运营（即妆造师）时不允许填写
    if (body.onscreenImage !== undefined) {
      if (!isAdmin && isMakeupArtist) {
        throw new BadRequestException('妆造师不能填写运营上镜图');
      }
      patch.onscreenImage = body.onscreenImage;
    }
    if (Object.keys(patch).length === 0) {
      throw new BadRequestException('未提供可更新字段');
    }
    patch.updatedAt = new Date();
    patch.updatedBy = userId;
    // 先查目标行：授权判定（归属）+ 状态守卫都在内存完成。
    // 管理员可编辑任意预约反馈；妆造师可对**本人档位**提交妆造图与考勤
    // （档位归属按预约的 artistName 与其名册展示名一致判定——预约由运营创建，
    // bookedBy 不是妆造师本人，故归属限制不能走 bookedBy）；
    // 其他运营可编辑本人创建（bookedBy）、预约时运营快照（operatorName）或
    // 数仓最新责任运营（调组后新运营）名下的预约，口径与取消/总览展示一致。
    const rows = await this.db
      .select({
        id: makeupBooking.id,
        status: makeupBooking.status,
        bookedBy: makeupBooking.bookedBy,
        operatorName: makeupBooking.operatorName,
        associatedSphId: makeupBooking.associatedSphId,
        artistName: makeupBooking.artistName,
      })
      .from(makeupBooking)
      .where(eq(makeupBooking.id, id))
      .limit(1);
    if (rows.length === 0) {
      throw new NotFoundException('预约记录不存在');
    }
    if (rows[0].status !== 'confirmed') {
      throw new BadRequestException('当前预约状态不可编辑');
    }
    if (!isAdmin && isMakeupArtist) {
      const ownArtist = this.resolveOwnArtistStaff(userId);
      if (!ownArtist || !isOwnArtistSlot(ownArtist, rows[0].artistName)) {
        throw new ForbiddenException('仅可编辑本人档位的妆造反馈与考勤');
      }
    }
    if (!isAdmin && !isMakeupArtist) {
      const isOwner = await isResponsibleBookingOwner(this.db, {
        bookedBy: rows[0].bookedBy,
        operatorName: rows[0].operatorName,
        sphId: rows[0].associatedSphId,
        userId,
        userName,
      });
      if (!isOwner) {
        throw new ForbiddenException(
          '无权编辑该预约反馈：仅创建人或责任运营可操作，如需代传请联系管理员',
        );
      }
    }
    const updated = await this.db
      .update(makeupBooking)
      .set(patch)
      .where(and(eq(makeupBooking.id, id), eq(makeupBooking.status, 'confirmed')))
      .returning({ id: makeupBooking.id });
    if (updated.length === 0) {
      throw new ConflictException('预约状态已变化，请刷新后重试');
    }
    if (body.attendanceStatus !== undefined) {
      await this.syncMakeupAttendance(id, body.attendanceStatus, userName, userId);
      try {
        await this.auditService.record({
          bookingId: id,
          actorId: userId,
          actorName: userName || undefined,
          action: 'makeup.attendance',
          beforeState: { status: rows[0].status },
          afterState: { attendanceStatus: body.attendanceStatus },
          reason: '妆造考勤录入',
        });
      } catch (err: unknown) {
        this.logger.warn(
          `审计记录写入失败（不影响考勤结果）：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { success: true, message: '更新成功' };
  }

  /** 取消预约（释放档位，至少提前2小时，否则自动判定爽约违约） */
  async cancelBooking(
    id: string,
    userId: string,
    reason?: string,
    userName = '',
  ): Promise<{ success: boolean; message: string; isNoShow?: boolean }> {
    const cancelReasonInput = (reason ?? '').trim();
    if (!cancelReasonInput) {
      throw new BadRequestException('请填写取消原因');
    }
    // 妆造师仅可查看预约与提交妆造反馈，不可取消
    if (isMakeupArtistUser(userId)) {
      throw new ForbiddenException('妆造师仅可查看预约与提交妆造反馈');
    }

    // 先查出目标预约记录
    const bookings = await this.db
      .select({
        id: makeupBooking.id,
        bookingDate: makeupBooking.bookingDate,
        slotIndex: makeupBooking.slotIndex,
        slotName: makeupBooking.slotName,
        artistName: makeupBooking.artistName,
        associatedSphId: makeupBooking.associatedSphId,
        associatedNickname: makeupBooking.associatedNickname,
        status: makeupBooking.status,
        operatorName: makeupBooking.operatorName,
        bookedBy: makeupBooking.bookedBy,
      })
      .from(makeupBooking)
      .where(eq(makeupBooking.id, id))
      .limit(1);

    if (bookings.length === 0) {
      throw new NotFoundException('预约不存在');
    }
    const target = bookings[0];

    // 统一取消决策（shared/cancellation-policy.ts；裁定见 docs/adr/0012）：
    // 管理员豁免归属校验，但已过时段同样被拒——管理员清理已过预约走
    // admin-schedule 的强删入口（既有行为）。文案/异常类型保持原样。
    const isAdmin = isAdminUserId(userId);
    const isOwner = isAdmin
      ? true
      : await isResponsibleBookingOwner(this.db, {
          bookedBy: target.bookedBy,
          operatorName: target.operatorName,
          sphId: target.associatedSphId,
          userId,
          userName,
        });
    const cancelDecision = resolveCancelDecision({
      exists: true,
      isActive: target.status === 'confirmed',
      isEnded: isMakeupBookingEnded(target.bookingDate, target.slotIndex),
      isOwnerOrResponsible: isOwner,
      isAdmin,
    });
    if (isCancelDenied(cancelDecision)) {
      switch (cancelDecision.reason) {
        case 'wrong_status':
          throw new BadRequestException('当前预约状态不可取消');
        case 'slot_ended':
          throw new BadRequestException('该预约时段已过，不允许取消');
        case 'no_permission':
          throw new ForbiddenException('无权取消他人预约');
        case 'not_found':
          throw new BadRequestException('预约已前置校验存在，该分支不可达');
        default:
          throw assertNever(cancelDecision.reason);
      }
    }

    // 临期取消判定：管理员豁免；普通运营距离开化不足 120 分钟（2小时）判定为爽约
    const isNoShow =
      !isAdmin && isMakeupCancelNoShow(target.bookingDate, target.slotIndex);

    let finalCancelReason = cancelReasonInput;
    if (isNoShow) {
      finalCancelReason = `[爽约·不足2小时取消] ${cancelReasonInput}`;
    }

    // 决策3A（2026-10-09 拍板）：普通取消作废已录考勤——场次没办成，此前录入的
    // 迟到/违约不再计入永久封禁折算分。作废走**豁免口径**（waived_at/waived_by/
    // waive_reason：记录保留可见、计分排除，与单场豁免 #5 同机制）；爽约取消不在此列。
    let waivedAttendanceCount = 0;

    await this.db.transaction(async (tx) => {
      // 乐观锁与直播/调试取消路径同形：并发下被抢先取消 → 409
      const updated = await tx
        .update(makeupBooking)
        .set({
          status: 'cancelled',
          cancelReason: finalCancelReason,
          // 非爽约取消显式置空考勤标签（作废语义）；爽约取消写 breach
          attendanceStatus: isNoShow ? 'breach' : null,
          updatedAt: new Date(),
          updatedBy: userId,
        })
        .where(and(eq(makeupBooking.id, id), eq(makeupBooking.status, 'confirmed')))
        .returning({ id: makeupBooking.id });
      if (updated.length === 0) {
        throw new ConflictException('预约状态已变化，请刷新后重试');
      }

      // 违约写入进事务语义：409 时违约不残留——取消失败却记一次违约不再发生。
      // 事务句柄的 execute 与连接池同形，考勤落库随取消一并提交或回滚；
      // 封禁评估是跨表聚合查询，仍在事务外按提交后的事实重算。
      if (isNoShow) {
        const slotStart = MAKEUP_SLOT_START_MINUTES[target.slotIndex] ?? 0;
        await tx.execute(sql`
          INSERT INTO makeup_attendance (
            booking_id, booking_date, slot_index, slot_start_minute,
            artist_name, actual_arrive_minute, verdict, recorded_by
          ) VALUES (
            ${target.id}, ${target.bookingDate}, ${target.slotIndex}, ${slotStart},
            ${target.artistName}, -1, 'breach', '系统自动·不足2小时取消'
          )
          ON CONFLICT (booking_id) DO UPDATE SET
            actual_arrive_minute = -1,
            verdict = 'breach',
            recorded_by = '系统自动·不足2小时取消',
            updated_at = now()
        `);
      } else {
        // 决策3A：普通取消作废已录考勤（豁免口径——记录保留、计分排除）。
        // 只动未豁免的行；在事务内，随取消一并提交/回滚。
        const waivedRows = (await tx.execute(sql`
          UPDATE makeup_attendance
          SET waived_at = now(),
              waived_by = '系统自动·取消作废',
              waive_reason = ${`预约已取消，考勤作废不计入封禁（取消原因：${finalCancelReason}）`}
          WHERE booking_id = ${target.id} AND waived_at IS NULL
          RETURNING booking_id
        `)) as unknown as Array<{ booking_id: string }>;
        waivedAttendanceCount = waivedRows.length;
        if (waivedAttendanceCount > 0) {
          this.logger.log(
            `妆造取消作废考勤：预约 ${target.id} 的 ${waivedAttendanceCount} 条考勤已豁免（不计封禁）`,
          );
        }
      }

      await this.notify(
        id,
        '已确认',
        '已取消',
        [userId],
        { nickname: target.associatedNickname, sphId: target.associatedSphId },
        tx,
      );
    });

    // 封禁评估在事务成功后按提交后的事实重算：取消回滚时不触发，不残留他人违约。
    // 普通取消作废考勤后同样重算——折算分跌破门槛时 evaluateMakeupBan 的内建纠偏
    // 会自动清除已达门槛的系统自动封禁行。
    if (isNoShow || waivedAttendanceCount > 0) {
      const streamerName = target.associatedNickname || target.associatedSphId || '';
      await this.makeupAttendanceService
        .evaluateMakeupBan(streamerName, target.associatedSphId ?? undefined)
        .catch((e: unknown) => {
          this.logger.error(`取消后封禁评估失败: ${(e as Error).message}`);
        });
    }

    // 审计闭环：用户取消路径补写操作日志
    await this.auditService.record({
      bookingId: id,
      actorId: userId,
      actorName: userName || undefined,
      action: 'makeup.cancel',
      beforeState: { status: 'confirmed' },
      afterState: {
        status: 'cancelled',
        isNoShow,
        waivedAttendanceCount,
      },
      reason: finalCancelReason,
    });

    const message = isNoShow
      ? '已取消（因距离开化不足2小时，系统已自动记录1次爽约）'
      : waivedAttendanceCount > 0
        ? '已取消（已录考勤作废，不计入封禁累计）'
        : '已取消';

    return { success: true, message, isNoShow };
  }

  private async fetchScore(sphId: string): Promise<StreamerScoreRow | null> {
    // 按《主播分级评分表》实时评分（流水/签约/稳定性/守约）
    const lateRows = await this.db
      .select({ sphId: streamerScore.sphId, lateCount: streamerScore.lateCount })
      .from(streamerScore)
      .where(eq(streamerScore.sphId, sphId))
      .limit(1);
    const lateCountMap = new Map(
      lateRows.map((s) => [s.sphId, Number(s.lateCount ?? 0)]),
    );
    const scoreMap = await this.externalStreamer.getLiveScoreMap(
      [sphId],
      lateCountMap,
    );
    const info = scoreMap.get(sphId);
    if (!info) return null;
    return { nickname: info.nickname ?? '', compositeScore: info.score };
  }

  private async notify(
    appointmentId: string,
    oldStatus: string,
    newStatus: string,
    receivers: string[],
    streamer?: { nickname: string | null; sphId: string },
    executor?: SqlExecutor,
  ): Promise<void> {
    await enqueueAppointmentStatusNotification(
      this.outboxService,
      { appointmentId, oldStatus, newStatus, receivers, streamer },
      executor,
    );
  }

  private logNotifyError(e: unknown): void {
    this.logger.warn(
      `飞书通知发送失败: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  /** 同步考勤状态到 makeup_attendance 表，并触发违约/封禁评估 */
  private async syncMakeupAttendance(
    id: string,
    attendanceStatus: 'on_time' | 'late' | 'absent',
    userName = '',
    userId = '',
  ): Promise<void> {
    const bookings = await this.db
      .select({
        id: makeupBooking.id,
        bookingDate: makeupBooking.bookingDate,
        slotIndex: makeupBooking.slotIndex,
        artistName: makeupBooking.artistName,
        associatedNickname: makeupBooking.associatedNickname,
        associatedSphId: makeupBooking.associatedSphId,
      })
      .from(makeupBooking)
      .where(eq(makeupBooking.id, id))
      .limit(1);

    if (bookings.length === 0) return;
    const b = bookings[0];
    const slotStart = MAKEUP_SLOT_START_MINUTES[b.slotIndex] ?? 0;
    const verdict = mapAttendanceStatusToVerdict(attendanceStatus);

    const actualArriveMinute =
      attendanceStatus === 'absent'
        ? -1
        : attendanceStatus === 'late'
          ? slotStart + 10
          : slotStart;

    // 记录人同时落不可变用户标识：只落姓名时，改名后「谁判的罚」即不可追溯
    const recordedBy = userId ? `${userName || '考勤判定'}(${userId})` : (userName || '考勤判定');
    await this.db.execute(sql`
      INSERT INTO makeup_attendance (
        booking_id, booking_date, slot_index, slot_start_minute,
        artist_name, actual_arrive_minute, verdict, recorded_by
      ) VALUES (
        ${b.id}, ${b.bookingDate}, ${b.slotIndex}, ${slotStart},
        ${b.artistName}, ${actualArriveMinute}, ${verdict}, ${recordedBy}
      )
      ON CONFLICT (booking_id) DO UPDATE SET
        actual_arrive_minute = EXCLUDED.actual_arrive_minute,
        verdict = EXCLUDED.verdict,
        recorded_by = EXCLUDED.recorded_by,
        updated_at = now()
    `);

    // 无论判定结果如何都重新评估封禁：纠偏为 normal 时也要触发自动纠偏解除旧封禁
    const streamerName = b.associatedNickname || b.associatedSphId || '';
    await this.makeupAttendanceService
      .evaluateMakeupBan(streamerName, b.associatedSphId ?? undefined)
      .catch((e: unknown) => {
        this.logger.error(`违约自动封禁评估失败: ${(e as Error).message}`);
      });
  }
}
