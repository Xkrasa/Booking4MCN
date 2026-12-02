import dayjs from 'dayjs';
import {
  Injectable,
  Inject,
  Logger,
  ConflictException,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { liveBooking, liveRoom, streamerScore, conflictLog, makeupBooking, makeupRoom, roomGroupBinding } from '@server/database/schema';
import { eq, and, or, inArray, notInArray, desc, gte, isNull, sql, type SQL } from 'drizzle-orm';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { InAppNotificationService } from '@server/modules/notification/in-app-notification.service';
import { LiveAttendanceService } from '@server/modules/live-attendance/live-attendance.service';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { StreamerScoreService } from '@server/modules/streamer-score/streamer-score.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import {
  isLiveBookingEnded,
  isPlaceholderSphId,
  type CreateLiveBookingBody,
  type CreateLiveBookingResponse,
  type CreateBatchLiveBookingBody,
  type CreateBatchLiveBookingResponse,
} from '@shared/live-booking';
import {
  evaluateRoomsAvailability,
  type RoomAvailabilityResponse,
} from '@shared/room-availability';
import { liveBookingStreamerIdentity } from '@server/common/live-identity';
import { durationHours, getSurroundingDates } from '@shared/time-interval';
import type {
  CreateCombinedBookingBody,
  CreateCombinedBookingResponse,
} from '@shared/combined-booking';
import {
  MAKEUP_SLOTS,
  allowedMakeupSlotsForLiveStarts,
  getMakeupSlotName,
  isMakeupSlotStarted,
} from '@shared/makeup-booking';
import {
  isLiveCancelNoShow,
  computeActiveMonthlyBans,
  type MonthlyBanRecordInput,
} from '@shared/live-attendance';
import type { LiveBookingStatus, BookingType } from '@shared/api.interface';
import { isFridayOverrideWindow, getBeijingDateStr, isValidDateStr } from '@shared/booking-window';
import { BOOKING_TYPE_FALLBACK } from '@shared/booking-type-labels';
import { normalizeRoomName } from '@shared/room-name';
import { enqueueAppointmentStatusNotification } from '@server/common/booking-status-notify';
import { ACTIVE_LIVE_BOOKING_STATUSES } from '@shared/booking-status';
import { isCancelDenied, resolveCancelDecision } from '@shared/cancellation-policy';
import {
  liveBookingInsertValues,
  normalizeLiveBookingCommand,
} from './live-booking-command';
import { detectWrongAccount } from './streamer-account-guard';
import { assertNever } from '@server/common/utils/assert-never';
import { isAdminUserId } from '@server/common/admin-ids';
import { resolveReplacementOutcome, summarizeOccupantScores } from '@shared/replacement';
import { MISSING_WAREHOUSE_SCORE } from '@shared/streamer-score';
import { resolveReplacementAlertReceivers } from '@server/common/replacement-alert';
import { SystemSettingsService } from '@server/modules/system-settings/system-settings.service';
import { DEFAULT_SYSTEM_SETTINGS } from '@shared/system-settings';
import { resolveOperatorOpenId } from '@server/common/operator-notify';
import { resolveAdminUserIds } from '@server/common/admin-ids';
import { streamerMatchCondition } from '@server/common/streamer-match';
import {
  claim,
  decideApprovalStatus,
  occupants,
  type LiveClaimContext,
  type LiveOccupant,
} from '@server/common/live-occupancy';
import type { BookingExecutor } from '@server/common/booking-lock';
import {
  makeupClaimLockKeys,
  occupants as makeupOccupants,
} from '@server/common/makeup-occupancy';
import { safeNotifyInvalidatedDebugBookings } from '@server/common/live-invalidation-cascade';
import { assertNotMakeupBanned as assertNotMakeupBannedGuard } from '@server/common/makeup-ban-guard';
import {
  assertLiveHoursNotEqual,
  assertLiveSlotBookable,
  assertValidLiveHourRange,
} from '@server/common/live-slot-validation';
import { requireRoomBookable } from '@server/common/room-bookable';
import { resolveRoomScope } from '@server/common/room-scope';
import { loadBoundGroupsByRoom } from '@server/common/room-group-bindings';
import {
  cancelLinkedMakeupBookings,
  notifyMakeupCancelled,
  type LinkedMakeupCancelled,
} from '@server/common/linked-makeup-cascade';
import {
  assertResponsibleOperator,
  isResponsibleBookingOwner,
} from '@server/common/responsible-operator';

@Injectable()
export class LiveBookingService {
  private readonly logger = new Logger(LiveBookingService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly outboxService: OutboxService,
    private readonly externalStreamer: ExternalStreamerService,
    private readonly maintenance: RoomMaintenanceService,
    private readonly streamerScoreService: StreamerScoreService,
    private readonly makeupAttendanceService: MakeupAttendanceService,
    private readonly liveAttendanceService: LiveAttendanceService,
    private readonly auditService: AuditService,
    private readonly settingsService?: SystemSettingsService,
    @Optional() private readonly inAppNotification?: InAppNotificationService,
  ) {}

  /**
   * GET /api/live-rooms — 直播间列表（仅启用中的房间，按 sortOrder 排序；名称规范化统一格式）。
   *
   * 停用的房间不出现在这里（下拉与排班网格都以它为数据源），但它已有的历史预约仍然
   * 可以按 id 查到——停用只是让它不再**可选**，不是让它不存在。
   *
   * 可预约范围过滤：绑定数仓运营组的房间仅返回给命中任一绑定组的登录人
   * （服务端过滤，预约页下拉零改动自然生效）；未绑定房间对所有人可见。判定收口在
   * `resolveRoomScope`，取其 `hidden`——与建单校验共用同一份规则，杜绝两处口径漂移。
   * 管理端排班网格走 admin-schedule 的独立接口，不经此处，管理员可见全部。
   */
  async getLiveRooms(operatorName: string, isAdmin = false) {
    const items = await this.db
      .select({
        id: liveRoom.id,
        name: liveRoom.name,
        floor: liveRoom.floor,
        tags: liveRoom.tags,
      })
      .from(liveRoom)
      .where(and(eq(liveRoom.active, true), isNull(liveRoom.deletedAt)))
      .orderBy(liveRoom.sortOrder);
    // 管理员不过滤：范围是给「运营」设的，管理员代运营补录时必须看得到全部房间
    // （建单侧 assertRoomPermission 同口径豁免，见 ADR-0023 决策 8）。
    const withNormalizedNames = <T extends { name: string; tags?: string[] | null }>(rooms: T[]) =>
      rooms.map((r) => ({
        ...r,
        name: normalizeRoomName(r.name),
        ...(Array.isArray(r.tags) ? { tags: r.tags } : {}),
      }));
    if (isAdmin) return { items: withNormalizedNames(items) };

    // 一次查全部绑定行（绑定表小，内存按房间分组），不做逐房间查询
    const boundGroupsByRoom = await loadBoundGroupsByRoom(this.db);
    // 数仓映射只在列表里确有绑组房间时取一次（未绑定 = 不限制，主流程不拖累）；
    // 无绑组房间时 fallback 值不会被消费（未绑定房间经 resolveRoomScope 短路放行）
    const { map, available } = items.some((r) => boundGroupsByRoom.has(r.id))
      ? await this.externalStreamer.getOperatorGroupMembersCached()
      : { map: new Map<string, string>(), available: true };
    // 逐房间统一走 resolveRoomScope：未绑定房间由其「未绑定 = 不限制」分支短路放行，
    // 与建单校验共用同一份判定，这里不再单独写「空绑定放行」分支
    const visible = items.filter((r) => {
      const decision = resolveRoomScope({
        boundGroups: boundGroupsByRoom.get(r.id) ?? [],
        operatorName,
        groupMap: map,
        warehouseAvailable: available,
      });
      return !decision.hidden;
    });
    return { items: withNormalizedNames(visible) };
  }

  /** GET /api/live-bookings — 查询某日某房间时段状态（仅 confirmed / pending_approval）。
   * 窗口含前一日：前一日跨午夜预约的延伸段压在本日 [0, endHour)，漏查会让网格
   * 把实际被占的清晨格子显示为可约（提交才被 409 拒）。次日预约不可能倒压本日，无需后一日。 */
  async getLiveBookings(date: string, roomId: string) {
    if (!isValidDateStr(date)) {
      throw new BadRequestException('日期格式应为合法的 YYYY-MM-DD');
    }
    const [prevDate] = getSurroundingDates(date);
    const rows = await this.db
      .select({
        id: liveBooking.id,
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        streamerNickname: liveBooking.streamerNickname,
        status: liveBooking.status,
        bookingType: liveBooking.bookingType,
        compositeScore: streamerScore.compositeScore,
      })
      .from(liveBooking)
      .leftJoin(streamerScore, eq(liveBooking.streamerSphId, streamerScore.sphId))
      .where(
        and(
          inArray(liveBooking.bookingDate, [prevDate, date]),
          eq(liveBooking.roomId, roomId),
          inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
        ),
      );
    const items = rows.map((r) => ({
      id: r.id,
      bookingDate: r.bookingDate,
      startHour: r.startHour,
      endHour: r.endHour,
      streamerNickname: r.streamerNickname,
      status: r.status as LiveBookingStatus,
      bookingType: r.bookingType,
      compositeScore: r.compositeScore !== null ? Number(r.compositeScore) : null,
    }));
    return { items };
  }

  /**
   * GET /api/live-bookings/room-availability — 按日期 × 小时集合反查当前用户有权限预约的直播间空闲态。
   * 复用 `getLiveRooms(operatorName, isAdmin)` 守住 ADR-0023，且用单次批量查询避免 N+1。
   */
  async getRoomAvailability(
    date: string,
    hours: number[],
    operatorName: string,
    isAdmin = false,
  ): Promise<RoomAvailabilityResponse> {
    if (!isValidDateStr(date)) {
      throw new BadRequestException('日期格式应为合法的 YYYY-MM-DD');
    }
    const normalizedHours = Array.from(new Set(hours)).sort((a, b) => a - b);
    if (
      normalizedHours.length === 0 ||
      normalizedHours.some((h) => !Number.isInteger(h) || h < 0 || h > 23)
    ) {
      throw new BadRequestException('hours 须包含 0–23 之间的整点小时');
    }

    const { items: rooms } = await this.getLiveRooms(operatorName, isAdmin);
    if (rooms.length === 0) {
      return { date, hours: normalizedHours, items: [] };
    }

    const roomIds = rooms.map((r) => r.id);
    const [prevDate] = getSurroundingDates(date);

    const [bookingRows, maintenanceRes] = await Promise.all([
      this.db
        .select({
          roomId: liveBooking.roomId,
          bookingDate: liveBooking.bookingDate,
          startHour: liveBooking.startHour,
          endHour: liveBooking.endHour,
        })
        .from(liveBooking)
        .where(
          and(
            inArray(liveBooking.bookingDate, [prevDate, date]),
            inArray(liveBooking.roomId, roomIds),
            inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
          ),
        ),
      this.maintenance.getBlocksForDate(date),
    ]);

    return {
      date,
      hours: normalizedHours,
      items: evaluateRoomsAvailability({
        date,
        hours: normalizedHours,
        rooms,
        bookings: bookingRows,
        maintenanceBlocks: maintenanceRes.items,
      }),
    };
  }

  /** POST /api/live-bookings — 提交预约（冲突检测 + 评分择优） */
  async createBooking(
    dto: CreateLiveBookingBody,
    userId: string,
    userName = '',
  ): Promise<CreateLiveBookingResponse> {
    if (!dto.roomId?.trim() || !dto.bookingDate?.trim()) {
      throw new BadRequestException('缺少必填字段');
    }
    // 权限预演（仅对管理员生效）：以「普通运营」身份跑完整校验链但不落库，
    // 用于发现运营侧会被拦截的问题。非管理员携带 preview 一律忽略。
    const requestIsAdmin = isAdminUserId(userId);
    const isPreview = dto.preview === true && requestIsAdmin;
    // 管理员正常提交：豁免预约窗口与「时段已过」（补录历史场次用；预演按普通运营跑）
    const isAdminActor = requestIsAdmin && !isPreview;
    const settings = this.settingsService
      ? await this.settingsService.getCurrentSettings()
      : DEFAULT_SYSTEM_SETTINGS;

    // 房间可预约范围校验：绑定组的直播间仅组内运营可约（守卫见 assertRoomPermission）
    // （预演跳过：范围因「哪个运营」而异，用管理员姓名判定会给出误导结论）
    if (!isPreview) {
      await this.assertRoomPermission(dto.roomId, userName, isAdminActor);
    }
    // 预约类型差异化校验：
    // - streamer（主播直播）：必填主播昵称，SphID与运营姓名选填（未签约新人可留空）
    // - trial（新人试播）：只需主播昵称，不关联运营和主播数据
    // - debug（灯光调试）：必须有主播（需匹配已存在主播），必填昵称
    if (!dto.streamerNickname?.trim()) {
      throw new BadRequestException('请填写主播昵称');
    }
    // 管理员豁免：预约窗口与「时段已过」（补录历史场次用；预演按普通运营跑，照常生效）
    assertLiveSlotBookable(
      {
        bookingDate: dto.bookingDate,
        startHour: dto.startHour,
        endHour: dto.endHour,
      },
      { requireWindowAndNotStarted: !isAdminActor, checkNotEqual: false, settings },
    );
    // 封禁校验：自然月阶梯封禁（≥2封7天/≥4封14天/≥5封30天，自然月统计跨月不解封）+ 管理员手动全站封禁
    //（实现见 shared/live-attendance.ts 的 resolveMonthlyBanTier；2026-09-20 验收票 14 修正注释，原「自然周」为笔误）
    await this.assertNotLiveBanned(
      dto.streamerSphId ?? '',
      dto.streamerNickname ?? '',
    );
    // 责任运营校验：签约主播仅责任运营（数仓 operator 快照）或管理员可发起预约
    await this.assertOperatorRelationship(
      dto.streamerSphId ?? '',
      dto.streamerNickname ?? '',
      dto.bookingType,
      userId,
      userName,
      isPreview,
    );
    // 账号可用性校验：同名多账号里选到「从未有效开播」的号会让考勤与实播时长恒为 0
    await this.assertStreamerAccountUsable(
      dto.streamerSphId ?? '',
      dto.streamerNickname ?? '',
    );
    const duration = assertLiveHoursNotEqual(dto.startHour, dto.endHour);

    // 1. 查询跨日（date-1, date, date+1）同房间时段重叠的占用中预约（支持跨午夜精准检测，P0-2）
    const conflicts = await occupants(this.db, {
      roomId: dto.roomId,
      bookingDate: dto.bookingDate,
      startHour: dto.startHour,
      endHour: dto.endHour,
    });

    // 预演出口：校验链跑完后立即返回，不落库、不发通知、不写审计。
    // 「单日累计 >6h 需审批」与占用复查在锁内判定，预演不占锁（以提交瞬间为准）。
    if (isPreview) {
      return {
        status: 'confirmed',
        preview: true,
        message:
          conflicts.length === 0
            ? '（预演）以运营身份提交可通过当前全部校验，时段未占用'
            : '（预演）以运营身份提交时该时段已被占用，将按评分替换规则处理（可能失败）；占用以提交瞬间为准',
      };
    }

    // 2. 无冲突 — 单场>6小时或单天累计（含本次）>6小时均需管理员审批（锁内复查累计与冲突，避免并发绕过审批）
    if (conflicts.length === 0) {
      let totalDailyHours = 0;
      // 落库值统一由构造接缝算：运营名只有「管理员补录可指定」一条规则
      const command = normalizeLiveBookingCommand(dto, {
        canSpecifyOperator: isAdminActor,
        actorName: userName,
        operatorFallback: '运营',
      });
      const streamerSphId = command.streamerSphId;
      const writeClaim = async ({ executor: tx }: LiveClaimContext) => {
        // 维保校验放在锁内：锁外校验挡不住「校验通过后、拿锁之前维保被写入」
        await this.maintenance.assertLiveHoursOpen(
          dto.roomId,
          dto.bookingDate,
          dto.startHour,
          dto.endHour,
          tx,
        );
        // 锁内复查单天累计：同一主播同日并发提交已串行化，杜绝累计超 6 小时双双绕过审批
        const dailyHoursBefore = await this.getDailyBookedHours(
          (dto.streamerSphId ?? '').trim(),
          dto.streamerNickname.trim(),
          dto.bookingDate,
          [],
          tx,
        );
        totalDailyHours = dailyHoursBefore + duration;
        // 占用复查已由 claim 在锁内完成（forUpdate），此处只剩判定与写入
        const status: LiveBookingStatus = decideApprovalStatus(duration, dailyHoursBefore);
        const rows = await tx
          .insert(liveBooking)
          .values(liveBookingInsertValues(command, status, userId))
          .returning({ id: liveBooking.id });
        return { id: rows[0].id, status, totalDailyHours };
      };
      const inserted = await claim(
        this.db,
        {
          range: {
            roomId: dto.roomId,
            bookingDate: dto.bookingDate,
            startHour: dto.startHour,
            endHour: dto.endHour,
          },
          streamer: { sphId: dto.streamerSphId, nickname: dto.streamerNickname },
          busyMessage: '该时段刚被预约，请刷新后重试',
        },
        writeClaim,
      );
      await this.enqueueStatusNotification(inserted.id, '待预约', inserted.status, [userId], {
        nickname: dto.streamerNickname.trim(),
        sphId: streamerSphId,
      });
      if (inserted.status === 'pending_approval') {
        // 待审批预约推送白名单管理员（管理员乙、管理员甲），避免只躺在后台审批列表里无人知晓
        await this.notifyAdminsOnPendingApproval({
          appointmentId: inserted.id,
          streamerNickname: dto.streamerNickname.trim(),
          streamerSphId,
          bookingDate: dto.bookingDate,
          timeSlot: `${dto.startHour}:00-${dto.endHour}:00`,
          totalHours: inserted.totalDailyHours,
        });
      }
      return {
        status: inserted.status,
        message: inserted.status === 'pending_approval' ? '预约已提交，等待管理员审批' : '预约成功',
      };
    }

    if (!settings.enableScoreReplacement) {
      throw new ConflictException('高分置换已停用，该时段已被预约');
    }
    // 3. 有冲突 — 新人试播（trial）无 SphID/评分数据，不参与评分抢占，直接拒绝
    if (dto.bookingType === 'trial') {
      throw new ConflictException('该时段已被预约');
    }
    // 3.1 有冲突 — 仅周五 16:00-20:00 让步窗口内提交的预约才允许评分抢占，其余时间先到先得
    if (!isFridayOverrideWindow()) {
      throw new ConflictException('该时段已被预约');
    }

    // 在让步窗口内 — 按《主播分级评分表》实时评分比较
    // 综合得分 = 流水得分×40% + 签约得分×30% + 稳定性得分×15% + 守约得分×15%
    const sphIds = [
      dto.streamerSphId,
      ...conflicts.map((c) => c.streamerSphId),
    ];
    const lateRows = await this.db
      .select({ sphId: streamerScore.sphId, lateCount: streamerScore.lateCount })
      .from(streamerScore)
      .where(inArray(streamerScore.sphId, sphIds));
    const lateCountMap = new Map(
      lateRows.map((s) => [s.sphId, Number(s.lateCount ?? 0)]),
    );
    const scoreMap = await this.externalStreamer.getLiveScoreMap(
      sphIds,
      lateCountMap,
    );
    // 查不到数仓评分按 -1 分参与判定（业务方拍板）：既抢不动、也守不住，且与 0 分区分打点
    const hasNewScore = scoreMap.has(dto.streamerSphId);
    const newScore = scoreMap.get(dto.streamerSphId)?.score ?? MISSING_WAREHOUSE_SCORE;
    if (!hasNewScore) {
      this.logger.warn(`[置换判定] 新预约主播 ${dto.streamerSphId} 无数仓评分数据，按 ${MISSING_WAREHOUSE_SCORE} 分参与判定`);
    }

    // 预检快照仅用于锁前准入判定；落库与通知一律取锁内确认结果
    // 评分汇总与锁内复查共用 shared/replacement 的 summarizeOccupantScores
    const { scores: occupantScores } = summarizeOccupantScores(conflicts, (c) => {
      const hit = scoreMap.get(c.streamerSphId);
      if (hit === undefined) {
        this.logger.warn(`[置换判定] 占用方主播 ${c.streamerSphId} 无数仓评分数据，按 ${MISSING_WAREHOUSE_SCORE} 分参与判定`);
      }
      return hit?.score ?? MISSING_WAREHOUSE_SCORE;
    });

    const replaceDecision = resolveReplacementOutcome({
      newScore,
      occupantScores,
      duration,
      maxDurationHours: settings.replacementMaxDurationHours,
    });
    if (replaceDecision === 'reject_score') {
      // 无数仓数据的新预约恒走此分支：文案与真实原因一致，不再伪装成「评分不足」
      if (!hasNewScore) {
        throw new ConflictException('该主播暂无数仓评分数据，无法参与评分置换，请选择其他时段');
      }
      throw new ConflictException('评分不足，预约失败');
    }
    if (replaceDecision === 'reject_long_duration') {
      throw new ConflictException(`超长时段（>${settings.replacementMaxDurationHours}小时）不允许抢占替换，请直接提交预约待管理员审批`);
    }
    // 新预约胜出 — 替换现有、写入新预约、记录冲突日志（事务保证原子性，并在锁内复查 P0-1）
    const roomRow = await this.db
      .select({ name: liveRoom.name })
      .from(liveRoom)
      .where(eq(liveRoom.id, dto.roomId))
      .limit(1);
    const roomName = roomRow[0]?.name ?? '未知';
    const timeSlot = `${dto.startHour}:00-${dto.endHour}:00`;
    // 置换分支此前直接写请求体的运营名，等于给普通运营留了一条改写归属的旁路；
    // 现在与普通创建走同一份构造规则。
    const command = normalizeLiveBookingCommand(dto, {
      canSpecifyOperator: isAdminActor,
      actorName: userName,
      operatorFallback: '运营',
    });

    // 置换名单只认锁内确认结果：预检快照在「占用方恰好在拿锁前取消」场景下已陈旧，
    // 沿用会向已取消方发假置换通知、向管理员发假警报（时段已空时只应通知获胜方）
    let replacedConflictList: LiveOccupant[] = [];
    // 锁内确认的评分快照：管理员预警的败方与分数取这里，不用锁前预检快照
    const lockScoreCache = new Map<string, number>();
    let lockNewScoreCache: number | null = null;
    // 被置换直播预约的关联妆造（票 02）：在 claim 事务内收集，事务外补发通知
    const replacedLinkedMakeup: LinkedMakeupCancelled[] = [];
    const writeClaim = async ({
      executor: tx,
      occupants: lockConflicts,
    }: LiveClaimContext) => {
      // 维保校验放在锁内：锁外校验挡不住「校验通过后、拿锁之前维保被写入」
      await this.maintenance.assertLiveHoursOpen(
        dto.roomId,
        dto.bookingDate,
        dto.startHour,
        dto.endHour,
        tx,
      );
      // 锁内复查单天累计（含本次，剔除将被替换的场次）：同主播同日并发提交已串行化，避免绕过累计上限
      const dailyHoursForReplace = await this.getDailyBookedHours(
        (dto.streamerSphId ?? '').trim(),
        dto.streamerNickname.trim(),
        dto.bookingDate,
        lockConflicts.map((c) => c.id),
        tx,
      );
      if (dailyHoursForReplace + duration > 6) {
        throw new ConflictException(
          `该主播当日累计直播时长将超过6小时（已约 ${dailyHoursForReplace} 小时 + 本次 ${duration} 小时），不允许抢占替换，请提交普通预约走管理员审批`,
        );
      }
      // 锁内跨日复查最新占用者（P0-1 锁内复查）已由 claim 在锁内完成（forUpdate），
      // 占用者经 ctx 传入；此处不再重复查询。

      // 若锁内复查发现最新占用者，重新核验最高分
      if (lockConflicts.length > 0) {
        const lockSphIds = lockConflicts.map((c) => c.streamerSphId);
        const lockLateRows = await tx
          .select({ sphId: streamerScore.sphId, lateCount: streamerScore.lateCount })
          .from(streamerScore)
          .where(inArray(streamerScore.sphId, [dto.streamerSphId, ...lockSphIds]));
        const lockLateMap = new Map(lockLateRows.map((s) => [s.sphId, Number(s.lateCount ?? 0)]));
        const lockScoreMap = await this.externalStreamer.getLiveScoreMap(
          [dto.streamerSphId, ...lockSphIds],
          lockLateMap,
          undefined,
          // 锁内数仓查询：单次 5s 超时不重试，数仓变慢时快速失败释放锁与事务，
          // 不再把退避重试拖进房间锁内（候选命中 15 分钟评分缓存时零数仓 IO）
          { timeoutMs: 5000, retries: 0 },
        );
        // 锁内复查同样按 -1 分处理无数据方：与预检同口径，且与 0 分区分打点
        const hasLockNewScore = lockScoreMap.has(dto.streamerSphId);
        const lockNewScore = lockScoreMap.get(dto.streamerSphId)?.score ?? MISSING_WAREHOUSE_SCORE;
        const { scores: lockOccupantScores, maxScore: lockMaxScore, maxEntry: lockMaxConflict } =
          summarizeOccupantScores(
            lockConflicts,
            (c) => lockScoreMap.get(c.streamerSphId)?.score ?? MISSING_WAREHOUSE_SCORE,
          );
        if (!settings.enableScoreReplacement) {
          throw new ConflictException('高分置换已停用，该时段已被预约');
        }
        const lockDecision = resolveReplacementOutcome({
          newScore: lockNewScore,
          occupantScores: lockOccupantScores,
          duration,
          maxDurationHours: settings.replacementMaxDurationHours,
        });
        if (lockDecision !== 'replace') {
          if (lockDecision === 'reject_long_duration') {
            throw new ConflictException(`超长时段（>${settings.replacementMaxDurationHours}小时）不允许抢占替换，请直接提交预约待管理员审批`);
          }
          if (!hasLockNewScore) {
            throw new ConflictException('该主播暂无数仓评分数据，无法参与评分置换，请选择其他时段');
          }
          throw new ConflictException('该时段刚被更高分主播抢占，预约失败');
        }

        replacedConflictList = lockConflicts;
        lockNewScoreCache = lockNewScore;
        lockScoreCache.clear();
        for (const c of lockConflicts) {
          lockScoreCache.set(c.streamerSphId, lockScoreMap.get(c.streamerSphId)?.score ?? MISSING_WAREHOUSE_SCORE);
        }
        for (const c of lockConflicts) {
          await tx
            .update(liveBooking)
            .set({ status: 'replaced', updatedAt: new Date(), updatedBy: userId })
            .where(eq(liveBooking.id, c.id));
          // 级联取消关联妆造（票 02）：被置换直播预约的联动妆造一并失效，
          // 在 claim 事务内执行（随事务回滚）；通知在事务外按 bookedBy 补发
          replacedLinkedMakeup.push(
            ...(await cancelLinkedMakeupBookings(
              tx,
              c.id,
              '直播预约被更高分主播置换，连带取消',
              userId,
            )),
          );
        }
        if (lockMaxConflict) {
          await tx.insert(conflictLog).values({
            conflictType: 'streamer',
            roomName,
            bookingDate: dto.bookingDate,
            timeSlot,
            partyAName: lockMaxConflict.streamerNickname,
            partyAScore: String(lockMaxScore),
            partyBName: dto.streamerNickname,
            partyBScore: String(lockNewScore),
            winnerName: dto.streamerNickname,
            loserName: lockMaxConflict.streamerNickname,
            relatedStreamerA: lockMaxConflict.streamerSphId,
            relatedStreamerB: dto.streamerSphId,
          });
        }
      }

      const [inserted] = await tx
        .insert(liveBooking)
        .values(liveBookingInsertValues(command, 'confirmed' as LiveBookingStatus, userId))
        .returning({ id: liveBooking.id });

      return inserted.id;
    };
    const newId = await claim(
      this.db,
      {
        range: {
          roomId: dto.roomId,
          bookingDate: dto.bookingDate,
          startHour: dto.startHour,
          endHour: dto.endHour,
        },
        streamer: { sphId: dto.streamerSphId, nickname: dto.streamerNickname },
        // 置换分支刻意不传 busyMessage：占用者正是要比较并替换的对象，
        // 一见即抛会让它永远走不到「重新算分」那一步。
      },
      writeClaim,
    );

    // 发生置换：通知新预约人、被替换人，并向白名单管理员（管理员乙、管理员甲）发送置换提醒
    await this.enqueueStatusNotification(newId, '待预约', 'confirmed', [userId], {
      nickname: dto.streamerNickname,
      sphId: dto.streamerSphId ?? '',
    });
    for (const c of replacedConflictList) {
      if (c.bookedBy) {
        await this.enqueueStatusNotification(c.id, 'confirmed', 'replaced', [c.bookedBy], {
          nickname: c.streamerNickname,
          sphId: c.streamerSphId,
        });
        const slotLabel = `${String(c.startHour).padStart(2, '0')}:00-${String(c.endHour).padStart(2, '0')}:00`;
        await this.inAppNotification?.createSafe({
          userId: c.bookedBy,
          kind: 'booking_replaced',
          title: '预约已被高分主播置换',
          body: `${c.streamerNickname}（${c.bookingDate} ${slotLabel}，${roomName}）已被 ${dto.streamerNickname} 置换`,
          link: '/streamer-booking',
          relatedBookingId: c.id,
        });
      }
    }
    // ADR-0005：被置换的直播预约同样失效（本路径此前完全没有级联），逐条重新评估调试预约
    // 被置换直播预约的联动妆造通知（票 02）：发给原提交人（bookedBy），拼装单源
    await notifyMakeupCancelled(this.outboxService, replacedLinkedMakeup);
    for (const c of replacedConflictList) {
      await this.releaseDebugBookingsFor({
        nickname: c.streamerNickname,
        sphId: c.streamerSphId,
        date: c.bookingDate,
        reason: '对应的直播间预约已被更高分主播置换',
        userId,
      });
    }
    // 白名单管理员置换提醒（管理员乙、管理员甲）：败方与分数取锁内确认的真实对阵，
    // 不用锁前预检快照——时段已空等场景下快照与事实不符，仲裁依据失真。
    // 时段已空（锁内确认无被替换行）不发替换通知：获胜方通知已足够，败方「未知/0分」是假警报。
    if (replacedConflictList.length > 0) {
      const confirmedLoser = replacedConflictList.reduce((a, b) => {
        const scoreOf = (c: (typeof replacedConflictList)[number]): number => {
          const hit = lockScoreCache.get(c.streamerSphId);
          return hit ?? 0;
        };
        return scoreOf(b) > scoreOf(a) ? b : a;
      });
      await this.notifyAdminsOnReplacement({
        conflictType: '直播间',
        roomName,
        bookingDate: dto.bookingDate,
        timeSlot,
        winnerName: dto.streamerNickname,
        winnerSphId: dto.streamerSphId ?? '',
        winnerScore: lockNewScoreCache ?? newScore,
        loserName: confirmedLoser.streamerNickname,
        loserScore: lockScoreCache.get(confirmedLoser.streamerSphId) ?? 0,
        appointmentId: newId,
      });
    }

    // 被替换主播的责任运营提醒（姓名匹配运营名单，open_id 直连通道）
    await this.notifyOperatorsOnReplacement({
      roomName,
      winnerName: dto.streamerNickname,
      replacedBookings: replacedConflictList.map((c) => ({
        operatorName: c.operatorName,
        streamerNickname: c.streamerNickname,
        bookingDate: c.bookingDate,
        timeSlot: `${c.startHour}:00-${c.endHour}:00`,
      })),
    });

    return {
      status: 'confirmed',
      message: '评分优先，已替换低分预约',
      winnerNickname: dto.streamerNickname,
      replacedByScore: newScore,
    };
  }

  /**
   * POST /api/live-bookings/combined - 直播 + 妆造原子联动预约
   *
   * 单一事务同时写入 live_booking 与 makeup_booking，任一失败整体回滚。
   * 约束：单日期单时段、时长 2~6 小时、不做评分抢占（冲突直接报错）；
   * 妆造的「当天需先有直播预约」前置条件由本事务创建直播预约天然满足。
   * 通知入队在事务提交后执行（沿用 createBooking 的副作用边界）。
   */
  async createCombinedBooking(
    dto: CreateCombinedBookingBody,
    userId: string,
    userName = '',
  ): Promise<CreateCombinedBookingResponse> {
    if (!dto.roomId?.trim() || !dto.bookingDate?.trim()) {
      throw new BadRequestException('缺少必填字段');
    }
    const settings = this.settingsService
      ? await this.settingsService.getCurrentSettings()
      : DEFAULT_SYSTEM_SETTINGS;
    const isAdminActor = isAdminUserId(userId);

    if (dto.needMakeup && dto.makeupConfig && !settings.enableMakeupBooking) {
      throw new ForbiddenException('妆造预约模块已停用');
    }
    await this.assertRoomPermission(dto.roomId, userName, isAdminActor);
    if (!dto.streamerNickname?.trim()) {
      throw new BadRequestException('请填写主播昵称');
    }
    // 管理员豁免：预约窗口与「时段已过」（补录历史场次用；联动含妆造档位同步放开）
    assertLiveSlotBookable(
      {
        bookingDate: dto.bookingDate,
        startHour: dto.startHour,
        endHour: dto.endHour,
      },
      { requireWindowAndNotStarted: !isAdminActor, checkNotEqual: false, settings },
    );
    if (
      !isAdminActor &&
      isMakeupSlotStarted(dto.bookingDate, dto.makeupConfig?.slotIndex ?? -1)
    ) {
      throw new BadRequestException('该档位时段已过，不可预约');
    }
    await this.maintenance.assertLiveHoursOpen(dto.roomId, dto.bookingDate, dto.startHour, dto.endHour);
    const duration = assertLiveHoursNotEqual(dto.startHour, dto.endHour, {
      maxDurationHours: 6,
      maxDurationMessage: '超长时段（>6小时）需管理员审批，请单独预约直播间',
    });
    // 妆造联动配置校验
    const needMakeup = dto.needMakeup && !!dto.makeupConfig;
    if (dto.needMakeup && !dto.makeupConfig) {
      throw new BadRequestException('缺少妆造联动配置');
    }
    if (needMakeup && dto.bookingType === 'debug') {
      throw new BadRequestException('灯光调试彩排无需联动妆造');
    }
    // 直播间封禁校验 + 责任运营校验（与单独预约同规则）
    await this.assertNotLiveBanned(dto.streamerSphId ?? '', dto.streamerNickname ?? '');
    await this.assertOperatorRelationship(
      dto.streamerSphId ?? '',
      dto.streamerNickname ?? '',
      dto.bookingType,
      userId,
      userName,
    );
    // 账号可用性校验：与单独预约同规则
    await this.assertStreamerAccountUsable(
      dto.streamerSphId ?? '',
      dto.streamerNickname ?? '',
    );

    let makeupSlot: { index: number; name: string } | null = null;
    if (needMakeup && dto.makeupConfig) {
      const cfg = dto.makeupConfig;
      if (!cfg.makeupRoomId?.trim() || !cfg.artistName?.trim()) {
        throw new BadRequestException('妆造联动缺少化妆间或妆造师');
      }
      makeupSlot = MAKEUP_SLOTS.find((s) => s.index === cfg.slotIndex) ?? null;
      if (!makeupSlot) {
        throw new BadRequestException('无效的妆造档位序号');
      }
      // 妆造侧房间有效性（票 09，与单独预约同规则：共享 requireRoomBookable，
      // 判定与文案单源，不在此处内联第二份）
      await requireRoomBookable(this.db, makeupRoom, cfg.makeupRoomId, 'makeup');
      // 妆造档位窗口（票 22②）：与单独预约同口径——当日该主播**全部**非终态场次
      // （含本次提交场）的开播小时取并集，而非只看本次；主播身份匹配走共享函数
      // （真实 SphID 精确、占位值记录按昵称降级），试播按昵称 + trial 类型
      const keyNickname = (dto.streamerNickname ?? '').trim();
      const sameDayRows = await this.db
        .select({ startHour: liveBooking.startHour })
        .from(liveBooking)
        .where(
          and(
            dto.bookingType === 'trial'
              ? and(
                  eq(liveBooking.streamerNickname, keyNickname),
                  eq(liveBooking.bookingType, 'trial'),
                )
              : liveBookingStreamerIdentity(dto.streamerSphId, keyNickname),
            eq(liveBooking.bookingDate, dto.bookingDate),
            inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
          ),
        );
      const allowedSlotIndexes = allowedMakeupSlotsForLiveStarts([
        dto.startHour * 60,
        ...sameDayRows.map((row) => row.startHour * 60),
      ]);
      if (!allowedSlotIndexes.includes(makeupSlot.index)) {
        throw new BadRequestException(
          allowedSlotIndexes.length === 0
            ? `当日场次开播时间过早（${dto.startHour}:00），不存在开播前的妆造档位，无法联动妆造`
            : `妆造档位需与开播时间（${dto.startHour}:00）匹配，可选档位：${allowedSlotIndexes.map((i) => getMakeupSlotName(i)).join('、')}`,
        );
      }
      // 封禁校验（与妆造单独预约同规则：全历史累计折算违约 ≥4 禁止预约）
      await this.assertNotMakeupBanned(dto.streamerSphId ?? '', dto.streamerNickname ?? '');
      // 化妆间维保校验
      await this.maintenance.assertMakeupSlotOpen(cfg.makeupRoomId, dto.bookingDate, makeupSlot.index);
      // 化妆师调休/锁定校验
      await this.maintenance.assertMakeupArtistOpen(cfg.artistName, dto.bookingDate, makeupSlot.index);
    }

    // 冲突预检：联动流程不做评分抢占，存在跨日冲突直接拒绝（P0-2，抢占/置换走单独预约）
    const conflicts = await occupants(this.db, {
      roomId: dto.roomId,
      bookingDate: dto.bookingDate,
      startHour: dto.startHour,
      endHour: dto.endHour,
    });
    if (conflicts.length > 0) {
      throw new ConflictException('该时段已被预约；冲突抢占或评分置换请单独预约直播间');
    }

    // 决策1A（冒名防护）：普通运营强制取登录身份；管理员补录可指定「当时的运营名」（与单约同口径）
    const command = normalizeLiveBookingCommand(dto, {
      canSpecifyOperator: isAdminActor,
      actorName: userName,
      operatorFallback: '运营',
    });
    const operatorName = command.operatorName;
    const streamerSphId = command.streamerSphId;

    // 跨资源组合：妆造档位的锁键由**妆造占用接缝**推导（键属于资源，不属于调用方）。
    // 直播的 claim 通过 extraLockKeys 接收它，从而把两个资源放在同一次加锁里。
    const extraLockKeys =
      needMakeup && dto.makeupConfig
        ? makeupClaimLockKeys({
            roomId: dto.makeupConfig.makeupRoomId,
            bookingDate: dto.bookingDate,
            slotIndex: dto.makeupConfig.slotIndex,
          })
        : [];

    const writeClaim = async ({ executor: tx }: LiveClaimContext) => {
      // 维保校验放在锁内：锁外校验挡不住「校验通过后、拿锁之前维保被写入」
      await this.maintenance.assertLiveHoursOpen(
        dto.roomId,
        dto.bookingDate,
        dto.startHour,
        dto.endHour,
        tx,
      );
      // 锁内复查单天累计（含本次）：同主播同日并发提交已串行化，联动预约恒 confirmed，杜绝绕过累计上限
      const dailyHoursForCombined = await this.getDailyBookedHours(
        (dto.streamerSphId ?? '').trim(),
        dto.streamerNickname.trim(),
        dto.bookingDate,
        [],
        tx,
      );
      if (dailyHoursForCombined + duration > 6) {
        throw new BadRequestException(
          `该主播当日累计直播时长将超过6小时（已约 ${dailyHoursForCombined} 小时 + 本次 ${duration} 小时），需管理员审批，请单独预约直播间`,
        );
      }
      // 直播占用复查已由 claim 在锁内完成（forUpdate），时长 ≤6h 恒为 confirmed
      const [live] = await tx
        .insert(liveBooking)
        .values(liveBookingInsertValues(command, 'confirmed' as LiveBookingStatus, userId))
        .returning({ id: liveBooking.id });

      // 妆造：同一事务内复查档位占用后写入，关联直播预约 ID。
      // 档位占用的查询归妆造接缝（同一事务句柄传进去即可），不在此处手搓第二份。
      let makeupId: string | null = null;
      if (needMakeup && makeupSlot && dto.makeupConfig) {
        const slotTaken = await makeupOccupants(
          tx,
          {
            roomId: dto.makeupConfig.makeupRoomId,
            bookingDate: dto.bookingDate,
            slotIndex: makeupSlot.index,
          },
          { forUpdate: true },
        );
        if (slotTaken.length > 0) {
          throw new ConflictException('所选妆造档位刚被预约，请返回上一步更换档位或化妆间');
        }
        const [mb] = await tx
          .insert(makeupBooking)
          .values({
            roomId: dto.makeupConfig.makeupRoomId,
            bookingDate: dto.bookingDate,
            slotIndex: makeupSlot.index,
            slotName: makeupSlot.name,
            artistName: dto.makeupConfig.artistName.trim(),
            associatedSphId: streamerSphId,
            associatedNickname: dto.streamerNickname.trim(),
            operatorName,
            status: 'confirmed',
            bookedBy: userId,
            // 直播为新人试播时，联动妆造同为新人预约分类
            bookingType: dto.bookingType === 'trial' ? 'trial' : 'streamer',
            linkedLiveBookingId: live.id,
          })
          .returning({ id: makeupBooking.id });
        makeupId = mb.id;
      }
      return { liveId: live.id, makeupId };
    };
    const result = await claim(
      this.db,
      {
        range: {
          roomId: dto.roomId,
          bookingDate: dto.bookingDate,
          startHour: dto.startHour,
          endHour: dto.endHour,
        },
        streamer: { sphId: dto.streamerSphId, nickname: dto.streamerNickname },
        extraLockKeys,
        busyMessage: '该时段刚被预约，请刷新后重试',
      },
      writeClaim,
    );

    // 预约成功后自动建档：确保 streamer_score 中有该主播记录（考勤列表可见）
    await this.streamerScoreService.ensureExists(streamerSphId, dto.streamerNickname.trim(), operatorName);

    // 提交后副作用：通知（失败不回滚业务）
    const streamerInfo = { nickname: dto.streamerNickname.trim(), sphId: streamerSphId };
    await this.enqueueStatusNotification(result.liveId, '待预约', 'confirmed', [userId], streamerInfo);
    if (result.makeupId) {
      await this.enqueueStatusNotification(result.makeupId, '新建', '已确认', [userId], streamerInfo);
    }

    return {
      liveStatus: 'confirmed',
      makeupStatus: result.makeupId ? 'confirmed' : null,
      liveBookingId: result.liveId,
      makeupBookingId: result.makeupId ?? undefined,
      message: result.makeupId
        ? '直播间与妆造档位已同步预约成功'
        : '预约成功',
    };
  }

  /** 校验主播未被妆造封禁（与 MakeupBookingService 同规则：命中时先调 evaluateMakeupBan 自愈纠偏再复查） */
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

  /** 校验主播未被直播域封禁（自然月阶梯，实现见 shared/live-attendance.ts；管理员手动全站封禁另算；妆造域系统自动封禁不拦直播预约） */
  private async assertNotLiveBanned(
    sphId: string,
    nickname: string,
  ): Promise<void> {
    const rawSphId = (sphId ?? '').trim();
    // 排除通用占位符（'TRIAL' / 'NEW_STREAMER' / 'SPH_ADMIN'），避免所有新人试播被连坐封禁
    const keySphId = isPlaceholderSphId(rawSphId) ? '' : rawSphId;
    const keyNickname = (nickname ?? '').trim();
    if (!keySphId && !keyNickname) return;
    const streamerKey = keySphId ? `sph:${keySphId}` : `name:${keyNickname}`;

    // 1. 先查管理员手动全站封禁（排除妆造域系统自动封禁行）
    const banCheck = streamerMatchCondition(
      'sph_id',
      'nickname',
      keySphId,
      keyNickname,
    );
    try {
      const permanentBans = (await this.db.execute(sql`
        SELECT 1 FROM makeup_streamer_ban
        WHERE ${banCheck} AND COALESCE(banned_by, '') <> '系统自动'
        LIMIT 1
      `)) as unknown as Array<Record<string, unknown>>;
      if (permanentBans.length > 0) {
        throw new BadRequestException(
          '该主播已被管理员全站封禁，请联系管理员解除',
        );
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      this.logger.debug(`makeup_streamer_ban 手动封禁校验跳过：${err instanceof Error ? err.message : String(err)}`);
    }

    // 2. 自然月阶梯封禁：近两个自然月直播考勤记录聚合（妆造考勤不参与），豁免记录跳过
    const today = getBeijingDateStr();

    let records: MonthlyBanRecordInput[] = [];
    try {
      const liveRows =
        await this.liveAttendanceService.listMonthlyLiveAttendanceRecords({
          sphId: keySphId || undefined,
          nickname: keyNickname || undefined,
        });
      records = liveRows.map((r) => ({
        date: r.breachDate,
        verdict: r.verdict,
        waived: r.waived,
      }));
    } catch (err) {
      this.logger.debug(`attendance_log 考勤校验跳过：${err instanceof Error ? err.message : String(err)}`);
    }

    if (records.length === 0) return;

    const exemptRows = (await this.db.execute(sql`
      SELECT scope_key
      FROM ban_lift_record
      WHERE domain = 'live' AND streamer_key = ${streamerKey}
    `)) as unknown as Array<{ scope_key: string }>;
    const exemptedKeys = new Set(exemptRows.map((r) => r.scope_key));

    const activeBans = computeActiveMonthlyBans(records, today, exemptedKeys);
    if (activeBans.length > 0) {
      const worst = activeBans.reduce((a, b) => (b.unbanDate > a.unbanDate ? b : a));
      throw new BadRequestException(
        `该主播 ${worst.month} 月折算违约 ${worst.banScore} 分（违约 ${worst.breachCount} 次 + 迟到 ${worst.lateCount} 次折算，${worst.triggerDate} 起封），${worst.unbanDate} 前暂停直播间预约资格；如需提前解除请联系管理员`,
      );
    }
  }

  /**
   * 责任运营校验（公共实现见 server/common/responsible-operator）：
   * trial 不限制；签约主播仅责任运营或管理员可发起预约。
   */
  private async assertOperatorRelationship(
    sphId: string,
    nickname: string,
    bookingType: BookingType,
    userId: string,
    userName: string,
    /** 权限预演：管理员也按普通运营跑这条校验（暴露「非责任运营会被拦」） */
    treatAsNonAdmin = false,
  ): Promise<void> {
    await assertResponsibleOperator(this.db, sphId, nickname, {
      skip: bookingType === 'trial',
      userId,
      userName,
      resolveWarehouseOperator: (id: string) =>
        this.externalStreamer.getOperatorNameBySphId(id),
      treatAsNonAdmin,
    });
  }

  /**
   * 账号可用性校验：数仓同昵称可能挂着多个 platform_code，绑到从不有效开播的号上时，
   * 实时时长永远查不到 → 考勤恒判违约、排班实播恒为 0。
   * 数仓不可用时放行：预约不能因数仓抖动被堵。
   */
  private async assertStreamerAccountUsable(
    sphId: string,
    nickname: string,
  ): Promise<void> {
    const id = (sphId ?? '').trim();
    if (!id) return;
    const name = (nickname ?? '').trim();
    let accounts: Array<{ sphId: string; lastValidLive: string | null }>;
    try {
      accounts = await this.externalStreamer.getAccountLiveHistory(name);
    } catch (e) {
      this.logger.warn(
        `主播账号可用性校验跳过（数仓查询失败）：${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    const wrong = detectWrongAccount(accounts, id);
    if (!wrong) return;
    throw new BadRequestException(
      `主播「${name}」这个账号近 90 天没有有效开播记录，请改选有开播记录的账号 ${wrong.suggestedSphId}（最近开播 ${wrong.suggestedLiveDate}）`,
    );
  }

  /** GET /api/live-bookings/mine — 当前用户预约列表 */
  async getMyBookings(userId: string, status: string, userName = '') {
    // 运营/主播看"自己名下"：
    // - 匹配本人提交的记录（booked_by = 本人 userId）
    // - 或匹配本人名下的运营记录（operator_name = 当前用户名），兼容数据导入时 booked_by 为空的历史记录
    const ownerCond = userName
      ? or(eq(liveBooking.operatorName, userName), eq(liveBooking.bookedBy, userId))
      : eq(liveBooking.bookedBy, userId);
    const conditions: SQL[] = [ownerCond];
    if (status !== 'all') {
      conditions.push(eq(liveBooking.status, status));
    }
    // 默认仅返回近 90 天预约（历史数据保留，可按需扩展查询窗口）
    conditions.push(gte(liveBooking.bookingDate, dayjs().subtract(89, 'day').format('YYYY-MM-DD')));
    const bookings = await this.db
      .select({
        id: liveBooking.id,
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        streamerNickname: liveBooking.streamerNickname,
        streamerSphId: liveBooking.streamerSphId,
        operatorName: liveBooking.operatorName,
        status: liveBooking.status,
        bookingType: liveBooking.bookingType,
        cancelReason: liveBooking.cancelReason,
        roomName: liveRoom.name,
      })
      .from(liveBooking)
      .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
      .where(and(...conditions))
      .orderBy(desc(liveBooking.createdAt));

    // 被替换记录：通过 conflictLog 批量查询保留方信息
    // 匹配用 SphID（relatedStreamerA = 被替换者），避免同名主播串数据
    const replaced = bookings.filter((b) => b.status === 'replaced');
    const winnerMap = new Map<string, { winnerNickname: string; winnerScore: number }>();

    if (replaced.length > 0) {
      const loserSphIds = [...new Set(replaced.map((b) => b.streamerSphId).filter(Boolean))];
      const dates = [...new Set(replaced.map((b) => b.bookingDate))];
      const roomNames = [
        ...new Set(
          replaced
            .map((b) => b.roomName)
            .filter((v): v is string => Boolean(v)),
        ),
      ];
      const logs = await this.db
        .select()
        .from(conflictLog)
        .where(
          and(
            eq(conflictLog.conflictType, 'streamer'),
            inArray(conflictLog.relatedStreamerA, loserSphIds),
            inArray(conflictLog.bookingDate, dates),
            inArray(conflictLog.roomName, roomNames),
          ),
        )
        .orderBy(desc(conflictLog.createdAt));
      for (const b of replaced) {
        // 必须匹配到时段：同主播同日同房间可能有多个时段先后被置换，
        // 缺 timeSlot 条件会让两条 replaced 记录都命中最新一条日志（保留方张冠李戴）
        const expectedSlot = `${b.startHour}:00-${b.endHour}:00`;
        const log = logs.find(
          (l) =>
            l.relatedStreamerA === b.streamerSphId &&
            l.bookingDate === b.bookingDate &&
            l.roomName === b.roomName &&
            l.timeSlot === expectedSlot,
        );
        if (log) {
          const winScore =
            log.winnerName === log.partyBName
              ? Number(log.partyBScore ?? 0)
              : Number(log.partyAScore ?? 0);
          winnerMap.set(b.id, { winnerNickname: log.winnerName, winnerScore: winScore });
        }
      }
    }

    const items = bookings.map((b) => {
      const w = winnerMap.get(b.id);
      return {
        id: b.id,
        roomName: b.roomName ?? '未知房间',
        bookingDate: b.bookingDate,
        startHour: b.startHour,
        endHour: b.endHour,
        streamerNickname: b.streamerNickname,
        operatorName: b.operatorName,
        status: b.status as LiveBookingStatus,
        bookingType: b.bookingType ?? BOOKING_TYPE_FALLBACK,
        cancelReason: b.cancelReason,
        winnerNickname: w?.winnerNickname,
        winnerScore: w?.winnerScore,
      };
    });
    return { items };
  }

  /**
   * 房间有效性 + 可预约范围校验（三个创建入口共用的单一接缝）。
   *
   * - 房间**不存在** → 400：此前静默放行，直到 INSERT 撞外键 23503 变成无解释的 500
   *   （验收票 09 衍生）；
   * - 房间**已停用** → 400：此前「停用不可新建」只有前端下拉隐藏一道防线；
   * - **可预约范围**：房间绑定了数仓运营组时仅组内运营可约，组外 403 且文案从绑定组
   *   派生（绑定改了文案自动跟随）；未绑定 = 不限制，不查数仓（数仓故障不拖累
   *   未绑定房间的主流程）。判定本体收口在 `resolveRoomScope`（列表过滤共用同一函数，
   *   杜绝两处口径漂移）。房间名不参与任何权限判定——旧房间名正则 + 姓名白名单机制
   *   已整体删除，房间范围裁定见 docs/adr/0023-room-booking-scope-follows-warehouse-operator-groups.md。
   */
  private async assertRoomPermission(
    roomId: string,
    userName: string,
    isAdmin = false,
  ): Promise<void> {
    await requireRoomBookable(this.db, liveRoom, roomId, 'live');
    // 管理员豁免的是**范围**，不是房间有效性：停用/不存在的房间照样拒绝（上面已跑）。
    if (isAdmin) return;
    // 绑定直查库不建快照：守卫是低频写路径，直查保证绑定变更在下一次建单即生效
    const bindings = await this.db
      .select({ groupName: roomGroupBinding.groupName })
      .from(roomGroupBinding)
      .where(eq(roomGroupBinding.roomId, roomId));
    const boundGroups = bindings.map((b) => b.groupName);
    if (boundGroups.length === 0) return;
    const { map, available } =
      await this.externalStreamer.getOperatorGroupMembersCached();
    const decision = resolveRoomScope({
      boundGroups,
      operatorName: userName ?? '',
      groupMap: map,
      warehouseAvailable: available,
    });
    if (!decision.allowed) {
      // RoomScopeDecision 可辨识联合保证拒绝分支的 message 恒为 string,无兜底
      throw new ForbiddenException(decision.message);
    }
  }

  /**
   * 批量预约（多日期 + 同时段）
   * 冲突日期跳过（记录原因），成功几天算几天；非冲突日期独立处理评分择优。
   */
  async createBatchBookings(
    dto: CreateBatchLiveBookingBody,
    userId: string,
    userName = '',
  ): Promise<CreateBatchLiveBookingResponse> {
    if (!dto.roomId?.trim() || !Array.isArray(dto.bookingDates) || dto.bookingDates.length === 0) {
      throw new BadRequestException('缺少必填字段或未选择日期');
    }
    // 房间可预约范围校验：绑定组的直播间仅组内运营可约
    await this.assertRoomPermission(dto.roomId, userName, isAdminUserId(userId));
    assertValidLiveHourRange(dto.startHour, dto.endHour);
    if (!dto.streamerNickname?.trim()) {
      throw new BadRequestException('请填写主播昵称');
    }

    const timeSlots =
      Array.isArray(dto.timeSlots) && dto.timeSlots.length > 0
        ? dto.timeSlots
        : [{ startHour: dto.startHour, endHour: dto.endHour }];

    if (dto.bookingDates.length * timeSlots.length > 30) {
      throw new BadRequestException('单次批量预约最多支持 30 个时段，请分批提交');
    }

    const results: CreateBatchLiveBookingResponse['results'] = [];
    const skippedDates: CreateBatchLiveBookingResponse['skippedDates'] = [];

    for (const bookingDate of dto.bookingDates) {
      if (!isValidDateStr(bookingDate)) {
        skippedDates.push({ bookingDate, reason: '日期格式无效（应为合法日历日期）' });
        continue;
      }
      for (const slot of timeSlots) {
        try {
          const res = await this.createBooking(
            {
              roomId: dto.roomId,
              bookingDate,
              startHour: slot.startHour,
              endHour: slot.endHour,
              streamerNickname: dto.streamerNickname,
              streamerSphId: dto.streamerSphId,
              operatorName: dto.operatorName,
              bookingType: dto.bookingType,
            },
            userId,
            userName,
          );
          results.push({ bookingDate, status: res.status, message: res.message });
        } catch (e) {
          if (e instanceof ConflictException || e instanceof BadRequestException) {
            const reason = e instanceof ConflictException ? '该时段已被预约（冲突或评分不足）' : e.message;
            skippedDates.push({ bookingDate: `${bookingDate} ${slot.startHour}:00-${slot.endHour}:00`, reason });
          } else {
            // 未知错误：记录并跳过该日期，不中断其他日期
            skippedDates.push({
              bookingDate: `${bookingDate} ${slot.startHour}:00-${slot.endHour}:00`,
              reason: e instanceof Error ? e.message : '预约失败',
            });
          }
        }
      }
    }

    const totalAttempts = dto.bookingDates.length * timeSlots.length;
    return {
      total: totalAttempts,
      success: results.length,
      skipped: skippedDates.length,
      results,
      skippedDates,
    };
  }

  /** PATCH /api/live-bookings/:id/cancel - 取消预约（仅本人/本人名下运营的已确认预约可取消，必填取消原因） */
  async cancelBooking(id: string, userId: string, reason?: string, userName = '') {
    const cancelReason = (reason ?? '').trim();
    if (!cancelReason) {
      throw new BadRequestException('请填写取消原因');
    }
    // 先查询预约信息（用于归属校验、级联处理与爽约违约判定）
    const target = await this.db
      .select({
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        streamerNickname: liveBooking.streamerNickname,
        streamerSphId: liveBooking.streamerSphId,
        bookedBy: liveBooking.bookedBy,
        operatorName: liveBooking.operatorName,
        status: liveBooking.status,
        roomName: liveRoom.name,
      })
      .from(liveBooking)
      .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
      .where(eq(liveBooking.id, id))
      .limit(1);

    if (target.length === 0) {
      throw new NotFoundException('预约不存在');
    }

    // 统一取消决策（shared/cancellation-policy.ts；管理员清理已过预约不走本路径，
    // 见 CONTEXT.md 的「取消」词条与 docs/adr/0012）：
    // 用户侧路径无管理员分支（isAdmin 恒 false）；管理员清理已过预约走
    // admin-schedule 的强删入口（既有行为，不在本路径）。文案/异常类型保持原样。
    const isOwner = await isResponsibleBookingOwner(this.db, {
      bookedBy: target[0].bookedBy,
      operatorName: target[0].operatorName,
      sphId: target[0].streamerSphId,
      userId,
      userName,
    });
    const cancelDecision = resolveCancelDecision({
      exists: true,
      isActive: target[0].status === 'confirmed',
      isEnded: isLiveBookingEnded(
        target[0].bookingDate,
        target[0].startHour,
        target[0].endHour,
      ),
      isOwnerOrResponsible: isOwner,
      isAdmin: false,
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

    // 爽约判定：开播前不足 30 分钟取消写违约
    const isNoShow = isLiveCancelNoShow(target[0].bookingDate, target[0].startHour);

    /**
     * 取消的**全部写操作**在同一事务里完成：状态、违约考勤、级联妆造、两条通知入队、
     * 强制审计。此前除状态外都是事务外的独立语句，违约写入还被 try/catch 吞掉——
     * 结果会出现「预约已取消，但『已记录违约』是假的」以及「妆造已取消、通知没发」。
     *
     * 事务外只做调试资格重评（可重放补偿，兜底由调试确认时的判定承担，ADR-0005）。
     */
    const { linkedCancelled } = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(liveBooking)
        .set({
          status: 'cancelled',
          cancelReason,
          updatedAt: new Date(),
          updatedBy: userId,
        })
        .where(and(eq(liveBooking.id, id), eq(liveBooking.status, 'confirmed')))
        .returning({ id: liveBooking.id });
      if (updated.length === 0) {
        throw new ConflictException('预约状态已变化，请刷新后重试');
      }

      if (isNoShow) {
        await tx.execute(
          sql`INSERT INTO attendance_log (booking_id, verdict)
              VALUES (${id}, 'breach')
              ON CONFLICT (booking_id) DO UPDATE SET verdict = 'breach'`,
        );
      }

      // 级联取消：原子联动创建的妆造预约一并取消（共享 helper，判定与文案单源）
      const linked = await cancelLinkedMakeupBookings(
        tx,
        id,
        `直播预约已取消，连带取消（原因：${cancelReason}）`,
        userId,
      );

      await this.enqueueStatusNotification(
        id,
        'confirmed',
        'cancelled',
        [userId],
        { nickname: target[0].streamerNickname, sphId: target[0].streamerSphId },
        tx,
      );
      // 通知单源：收件人 = 原提交人 bookedBy，缺省回退当前操作人
      await notifyMakeupCancelled(this.outboxService, linked, userId, tx);

      // 强制留痕：写不进去就整体回滚，不允许"操作发生了但查无记录"
      await this.auditService.recordRequired(
        {
          bookingId: id,
          actorId: userId,
          actorName: userName || undefined,
          action: 'booking.cancel',
          beforeState: { status: 'confirmed' },
          afterState: {
            status: 'cancelled',
            isNoShow,
            cascadeMakeupCancelled: linked.length > 0,
          },
          reason: cancelReason,
        },
        tx,
      );

      return { linkedCancelled: linked };
    });

    if (isNoShow) {
      this.logger.warn(
        `[直播取消违约] 主播 ${target[0].streamerNickname} 开播前不足30分钟取消，已记录违约爽约`,
      );
    }

    // ADR-0005：直播预约取消后重新评估该主播当日的调试预约（资格不再成立则释放）
    await this.releaseDebugBookingsFor({
      nickname: target[0].streamerNickname,
      sphId: target[0].streamerSphId,
      date: target[0].bookingDate,
      reason: '对应的直播间预约已取消',
      userId,
      userName,
    });

    return {
      success: true,
      message: isNoShow
        ? '预约已取消（距离开播不足30分钟，已记录违约爽约）'
        : linkedCancelled.length > 0
          ? '预约已取消，联动妆造预约已一并取消'
          : '预约已取消',
      isNoShow,
      cascadeMakeupCancelled: linkedCancelled.length > 0,
    };
  }

  /**
   * 调试资格的**主动层**释放（ADR-0005）：直播间预约失效后，重新评估受影响的调试预约。
   *
   * 独立成方法是为了让多个失效入口共用同一段「构造入参 + 吞掉失败」的逻辑：
   * 释放是直播预约操作的**补偿性副作用**，绝不能让它把直播预约本身的结果搞失败
   * （失败时记错误日志；漏网的公平性由调试确认时的兜底判定保证）。
   *
   * 日期范围取前后一天：直播预约可能跨午夜，从而与**次日**的调试档期重叠。
   */
  private async releaseDebugBookingsFor(input: {
    nickname?: string | null;
    sphId?: string | null;
    date: string;
    reason: string;
    userId?: string;
    userName?: string;
  }): Promise<void> {
    await safeNotifyInvalidatedDebugBookings(
      {
        db: this.db,
        auditService: this.auditService,
        outboxService: this.outboxService,
        logger: this.logger,
      },
      { ...input, contextLabel: '不影响直播预约结果' },
    );
  }

  /** 同一主播单天已占用直播时长（confirmed + pending_approval；跨午夜场次计入开始日） */
  private async getDailyBookedHours(
    sphId: string,
    nickname: string,
    bookingDate: string,
    excludeIds: string[] = [],
    executor: PostgresJsDatabase | Parameters<Parameters<PostgresJsDatabase['transaction']>[0]>[0] = this.db,
  ): Promise<number> {
    const identityConds: SQL[] = [];
    if (sphId && sphId !== 'TRIAL' && sphId !== 'NEW_STREAMER') {
      identityConds.push(eq(liveBooking.streamerSphId, sphId));
    }
    if (nickname) {
      identityConds.push(eq(liveBooking.streamerNickname, nickname));
    }
    if (identityConds.length === 0) return 0;
    const conds: SQL[] = [
      eq(liveBooking.bookingDate, bookingDate),
      inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
      identityConds.length > 1 ? or(...identityConds) : identityConds[0],
    ];
    if (excludeIds.length > 0) {
      conds.push(notInArray(liveBooking.id, excludeIds));
    }
    const rows = await executor
      .select({ startHour: liveBooking.startHour, endHour: liveBooking.endHour })
      .from(liveBooking)
      .where(and(...conds));
    let total = 0;
    for (const r of rows) {
      total += durationHours(r.startHour, r.endHour);
    }
    return total;
  }

  /** 预约进入待审批状态时推送管理员（管理员甲、管理员乙）飞书通知，接收人用数字 user_id（open_id 会被插件 10003 拒收） */
  private async notifyAdminsOnPendingApproval(info: {
    appointmentId: string;
    streamerNickname: string;
    streamerSphId: string;
    bookingDate: string;
    timeSlot: string;
    totalHours: number;
  }): Promise<void> {
    const receivers = resolveAdminUserIds();
    if (receivers.length === 0) return;
    this.logger.log(
      `[审批提醒] 主播 [${info.streamerNickname}] ${info.bookingDate} ${info.timeSlot} 单天累计 ${info.totalHours} 小时，需管理员审批，已通知管理员 ${receivers.length} 人`,
    );
    await this.enqueueStatusNotification(
      info.appointmentId,
      '待预约',
      '单天累计超限，待管理员审批',
      receivers,
      { nickname: info.streamerNickname, sphId: info.streamerSphId },
    );
  }

  /** 状态变更通知入队（feishu.appointment_status，经 outbox 投递，失败由 worker 自动重试；接收人用数字 user_id） */
  private async enqueueStatusNotification(
    appointmentId: string,
    oldStatus: string,
    newStatus: string,
    receivers: string[],
    streamer?: { nickname: string; sphId: string },
    /** 事务执行器：传入时消息随事务提交/回滚（取消路径使用） */
    executor?: BookingExecutor,
  ): Promise<void> {
    await enqueueAppointmentStatusNotification(
      this.outboxService,
      { appointmentId, oldStatus, newStatus, receivers, streamer },
      executor,
    );
  }

  /**
   * 发生高分置换时同步通知白名单管理员（管理员乙、管理员甲）
   */
  private async notifyAdminsOnReplacement(info: {
    conflictType: string;
    roomName: string;
    bookingDate: string;
    timeSlot: string;
    winnerName: string;
    winnerSphId: string;
    winnerScore: number;
    loserName: string;
    loserScore: number;
    appointmentId: string;
  }): Promise<void> {
    // 管理员接收人复用妆造侧统一配置（默认管理员乙、管理员甲，env 可覆盖）
    const receivers = resolveReplacementAlertReceivers();
    this.logger.log(
      `[置换警报] ${info.conflictType} ${info.roomName} ${info.bookingDate} ${info.timeSlot}: 主播 [${info.winnerName}] (${info.winnerScore}分) 替换了 [${info.loserName}] (${info.loserScore}分)，已同步通知白名单管理员 ${receivers.length} 人`,
    );
    if (receivers.length === 0) {
      // 显式配置为空 = 业务侧关闭管理员置换通知
      return;
    }
    await this.enqueueStatusNotification(
      info.appointmentId,
      '已确认',
      '被高分替换',
      receivers,
      { nickname: info.winnerName, sphId: info.winnerSphId },
    );
  }

  /**
   * 置换后通知被替换主播的责任运营（姓名匹配运营名单；经 outbox Open API 通道投递，
   * 接收人为本应用视角 open_id，失败由 worker 自动重试不阻塞主流程）
   */
  private async notifyOperatorsOnReplacement(info: {
    roomName: string;
    winnerName: string;
    replacedBookings: Array<{
      operatorName: string;
      streamerNickname: string;
      bookingDate: string;
      timeSlot: string;
    }>;
  }): Promise<void> {
    const byOpenId = new Map<
      string,
      { name: string; bookings: typeof info.replacedBookings }
    >();
    for (const b of info.replacedBookings) {
      const openId = resolveOperatorOpenId(b.operatorName);
      if (!openId) continue;
      const entry = byOpenId.get(openId) ?? { name: b.operatorName, bookings: [] };
      entry.bookings.push(b);
      byOpenId.set(openId, entry);
    }
    if (byOpenId.size === 0) {
      const names = [...new Set(info.replacedBookings.map((b) => b.operatorName))].join('、');
      this.logger.log(`[置换警报] 责任运营（${names || '未知'}）不在运营通知名单内，跳过运营通知`);
      return;
    }
    for (const [openId, entry] of byOpenId) {
      const lines = entry.bookings.map(
        (b) =>
          `您负责的主播「${b.streamerNickname}」${b.bookingDate} ${b.timeSlot} ${info.roomName} 的预约已被「${info.winnerName}」的预约替换（对方评分更高）`,
      );
      const text = `【直播预约置换通知】\n${lines.join('\n')}\n请知悉并关注后续排期。`;
      await this.outboxService.enqueue(
        'feishu.openapi_text',
        { receiver_open_ids: [openId], text },
        { relatedBookingId: undefined },
      );
      this.logger.log(`[置换警报] 责任运营 ${entry.name} 置换通知已入队投递`);
    }
  }
}
