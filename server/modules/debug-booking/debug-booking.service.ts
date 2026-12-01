import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  ne,
  or,
  type SQL,
} from 'drizzle-orm';
import { debugBooking, liveBooking, liveRoom } from '@server/database/schema';
import { getBeijingDateStr } from '@shared/booking-window';
import {
  ACTIVE_DEBUG_BOOKING_STATUSES,
  ACTIVE_LIVE_BOOKING_STATUSES,
} from '@shared/booking-status';
import { isCancelDenied, resolveCancelDecision } from '@shared/cancellation-policy';
import { assertNever } from '@server/common/utils/assert-never';
import type { DebugBookingStatus } from '@shared/api.interface';
import {
  DEBUG_ATTRIBUTION_LABELS,
  DEBUG_FEEDBACK_HOLD_MESSAGE,
  DEBUG_SLOT_NOT_STARTED_CONFIRM_MESSAGE,
  DEBUG_SLOT_STARTED_CANCEL_MESSAGE,
  DEBUG_VERDICT_LABELS,
  isDebugFeedbackOverdue,
  isDebugFeedbackPending,
  isDebugLateWithinGrace,
  isDebugSlotStarted,
  isDebugged,
  requiresDebugFeedback,
  normalizeDebugTypes,
  type AdminDebugSlotBoardResponse,
  type AwaitingConfirmationResponse,
  type BatchToggleDebugSlotsBody,
  type BatchToggleDebugSlotsResponse,
  type CancelDebugBookingResponse,
  type CreateDebugBookingResponse,
  type DebugAttribution,
  type DebugCategory,
  type DebugConfirmationResponse,
  type DebugFeedbackGapItem,
  type DebugFeedbackGapsResponse,
  type DebugFeedbackGrade,
  type DebugFeedbackHoldResponse,
  type DebugFeedbackResponse,
  type DebugMatchPreviewResponse,
  type DebugNewbieCheckResponse,
  type DebugScheduleResponse,
  type DebugVerdict,
  type MyDebugBookingItem,
  type MyDebugBookingsResponse,
  type MyDebugScheduleResponse,
  type ToggleDebugSlotResponse,
} from '@shared/debug-booking';
import {
  CancelDebugBookingDto,
  ConfirmDebugBookingDto,
  CreateDebugBookingDto,
  FeedbackDebugBookingDto,
} from '@server/dto/debug-booking.dto';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import { isAdminUserId } from '@server/common/admin-ids';
import {
  resolveRoleDomainCode,
} from '@server/common/staff-registry';
import { isResponsibleBookingOwner } from '@server/common/responsible-operator';
import {
  findOverlappingLiveBooking,
} from '@server/common/debug-live-match';
import { createDebugBooking } from './debug-booking-create';
import { SystemSettingsService } from '@server/modules/system-settings/system-settings.service';
import { DEFAULT_SYSTEM_SETTINGS } from '@shared/system-settings';
import { checkDebugNewbie } from './debug-newbie';
import { previewDebugMatch } from './debug-preview';
import {
  getDebugSchedule,
  getMyDebugTechnicianSchedule,
  listDebugAwaitingConfirmation,
} from './debug-booking-board';
import {
  batchToggleAdminDebugSlots,
  getAdminDebugSlotBoard,
  toggleAdminDebugSlot,
} from './debug-slot-admin';
import { notifyDebugTechnicianCancelled } from './debug-booking-notify';
import { DebugBanService } from './debug-ban.service';

/** 「我的预约」默认查询窗口（与既有直播/妆造一致：近 90 天） */
const MY_BOOKING_WINDOW_DAYS = 89;

/** 查询窗口起点：北京时间「今天」往前 89 天（含今天即 90 天） */
function myBookingWindowStart(now = new Date()): string {
  const shifted = new Date(now.getTime() - MY_BOOKING_WINDOW_DAYS * 86400000);
  return getBeijingDateStr(shifted);
}

@Injectable()
export class DebugBookingService {
  private readonly logger = new Logger(DebugBookingService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly maintenance: RoomMaintenanceService,
    private readonly auditService: AuditService,
    private readonly outboxService: OutboxService,
    private readonly openIdResolver: FeishuOpenIdResolver,
    // 爽约封禁与申诉是独立子系统（本服务只做「查守卫」与「触发阶梯判定」两处调用）
    private readonly banService: DebugBanService,
    private readonly settingsService?: SystemSettingsService,
  ) {}

  /**
   * 调试档期视图（委托给读模型 `debug-booking-board`）。
   *
   * 行 = 在岗成员 ∪ 该日有预约的成员（ADR-0011）：名册是「今天谁在岗」的事实，
   * 不该回溯改写「那天谁在岗」的历史——停用成员的历史行一旦消失，已开始档期的
   * 格子也跟着消失，而档期板是本域唯一的清理入口（§1.2 的脏数据残留会原样复现）。
   */
  async getSchedule(date: string): Promise<DebugScheduleResponse> {
    return getDebugSchedule(
      { db: this.db, maintenance: this.maintenance },
      date,
    );
  }

  /** 调试师本人的按日排班（只返回自己一行） */
  async getMySchedule(
    userId: string,
    date: string,
  ): Promise<MyDebugScheduleResponse> {
    const technicianId = resolveRoleDomainCode(userId, 'debug_technician');
    if (!technicianId) return { date, technician: null };
    return getMyDebugTechnicianSchedule(
      { db: this.db, maintenance: this.maintenance },
      date,
      technicianId,
    );
  }

  /** 管理端：时段管控档期板（全量在职调试师 × 9 档） */
  async getAdminSlotBoard(date: string): Promise<AdminDebugSlotBoardResponse> {
    return getAdminDebugSlotBoard(
      { db: this.db, maintenance: this.maintenance },
      date,
    );
  }

  /** 管理端：切换单个档位的开放状态 */
  async toggleSlot(
    input: { date: string; technicianId: string; slotIndex: number },
    actor: { userId: string; userName: string },
  ): Promise<ToggleDebugSlotResponse> {
    return toggleAdminDebugSlot(
      { db: this.db, maintenance: this.maintenance },
      input,
      actor,
    );
  }

  /** 管理端：批量开放或关闭多个调试师档位 */
  async batchToggleSlots(
    input: BatchToggleDebugSlotsBody,
    actor: { userId: string; userName: string },
  ): Promise<BatchToggleDebugSlotsResponse> {
    return batchToggleAdminDebugSlots(
      { db: this.db, maintenance: this.maintenance },
      input,
      actor,
    );
  }

  /**
   * 我的调试预约。
   * 归属口径与既有直播/妆造一致：本人提交（booked_by = userId）或本人名下
   * （operator_name = 当前用户名，兼容 booked_by 为空的历史记录）。
   */
  async getMyBookings(
    userId: string,
    status: string,
    userName = '',
  ): Promise<MyDebugBookingsResponse> {
    // 归属口径按角色切换（同一个「我的」入口，两种视角）：
    // - 调试师：分派给**本人**的任务（工单 12 的确认台用它取数）；
    // - 其它角色：本人预约或本人名下运营的预约。
    // 两者共用同一套出参与排序，因此不必新增接口、也不会出现两处字段漂移。
    const technicianId = resolveRoleDomainCode(userId, 'debug_technician');
    const ownerCond = technicianId
      ? eq(debugBooking.technicianId, technicianId)
      : userName
        ? or(
            eq(debugBooking.operatorName, userName),
            eq(debugBooking.bookedBy, userId),
          )
        : eq(debugBooking.bookedBy, userId);

    const conditions: SQL[] = [ownerCond];
    if (status && status !== 'all') {
      conditions.push(eq(debugBooking.status, status));
    }
    conditions.push(gte(debugBooking.bookingDate, myBookingWindowStart()));

    const rows = await this.db
      .select({
        id: debugBooking.id,
        bookingDate: debugBooking.bookingDate,
        technicianId: debugBooking.technicianId,
        technicianName: debugBooking.technicianName,
        slotIndex: debugBooking.slotIndex,
        slotName: debugBooking.slotName,
        streamerNickname: debugBooking.streamerNickname,
        streamerSphId: debugBooking.streamerSphId,
        isNewbie: debugBooking.isNewbie,
        streamerCategory: debugBooking.streamerCategory,
        debugTypes: debugBooking.debugTypes,
        debugOtherNote: debugBooking.debugOtherNote,
        operatorName: debugBooking.operatorName,
        status: debugBooking.status,
        verdict: debugBooking.verdict,
        attribution: debugBooking.attribution,
        attributionNote: debugBooking.attributionNote,
        lateMinutes: debugBooking.lateMinutes,
        beforeImage: debugBooking.beforeImage,
        feedbackImage: debugBooking.feedbackImage,
        feedbackGrade: debugBooking.feedbackGrade,
        feedbackComment: debugBooking.feedbackComment,
        feedbackAt: debugBooking.feedbackAt,
        cancelReason: debugBooking.cancelReason,
        isOnlineStreamer: debugBooking.isOnlineStreamer,
        linkedLiveBookingId: debugBooking.linkedLiveBookingId,
      })
      .from(debugBooking)
      .where(and(...conditions))
      // 按日期与档位排列（工单 12 的确认台要求）；同日内档位从晚到早，最近的在最上面
      .orderBy(
        desc(debugBooking.bookingDate),
        desc(debugBooking.slotIndex),
        desc(debugBooking.createdAt),
      );

    // 直播间名：调试预约只存了直播预约 id（不做外键），这里按需回读房间名；
    // 查询失败或预约已被删时返回 null（不阻断列表）——「看不到房间」比「整页报错」可接受。
    const linkedIds = [
      ...new Set(
        rows
          .map((row) => row.linkedLiveBookingId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const roomNameByLiveBookingId = new Map<string, string>();
    if (linkedIds.length > 0) {
      const linkedRows = await this.db
        .select({ id: liveBooking.id, roomId: liveBooking.roomId })
        .from(liveBooking)
        .where(
          and(
            inArray(liveBooking.id, linkedIds),
            // 关联的直播预约一旦失效（取消/被置换），房间名不再有意义：
            // 显示出来会把调试师指向一个已经不开播的房间（ADR-0022 决策 5）
            inArray(liveBooking.status, [...ACTIVE_LIVE_BOOKING_STATUSES]),
          ),
        );
      const roomIds = [...new Set(linkedRows.map((r) => r.roomId))];
      const rooms =
        roomIds.length > 0
          ? await this.db
              .select({ id: liveRoom.id, name: liveRoom.name })
              .from(liveRoom)
              .where(inArray(liveRoom.id, roomIds))
          : [];
      const roomNameById = new Map(rooms.map((r) => [r.id, r.name]));
      for (const linked of linkedRows) {
        const name = roomNameById.get(linked.roomId);
        if (name) roomNameByLiveBookingId.set(linked.id, name);
      }
    }

    const items: MyDebugBookingItem[] = rows.map((row) => ({
      id: row.id,
      bookingDate: row.bookingDate,
      technicianId: row.technicianId,
      technicianName: row.technicianName,
      slotIndex: row.slotIndex,
      slotName: row.slotName,
      streamerNickname: row.streamerNickname,
      streamerSphId: row.streamerSphId,
      isNewbie: row.isNewbie,
      isOnlineStreamer: row.isOnlineStreamer,
      // 以下四个字段在库里是自由字符串，出口处收窄为域联合（DB 边界的正当断言）
      streamerCategory: row.streamerCategory as DebugCategory,
      debugTypes: normalizeDebugTypes(row.debugTypes),
      debugOtherNote: row.debugOtherNote,
      operatorName: row.operatorName,
      status: row.status as DebugBookingStatus,
      verdict: row.verdict as DebugVerdict | null,
      attribution: row.attribution as DebugAttribution | null,
      attributionNote: row.attributionNote,
      lateMinutes: row.lateMinutes,
      beforeImage: row.beforeImage,
      feedbackImage: row.feedbackImage,
      feedbackGrade: row.feedbackGrade as DebugFeedbackGrade | null,
      feedbackComment: row.feedbackComment,
      feedbackAt: row.feedbackAt ? new Date(row.feedbackAt).toISOString() : null,
      cancelReason: row.cancelReason,
      liveRoomName: row.linkedLiveBookingId
        ? (roomNameByLiveBookingId.get(row.linkedLiveBookingId) ?? null)
        : null,
    }));

    return { items };
  }

  /** 匹配预览（委托给 `debug-preview`；参数与实现见那边） */
  async previewMatch(input: {
    bookingDate: string;
    slotIndex: string | number;
    sphId?: string;
    nickname?: string;
    /** 选填：带上调试师才能预告撞档裁决（未选时只回答匹配部分） */
    technicianId?: string;
  }): Promise<DebugMatchPreviewResponse> {
    return previewDebugMatch({ db: this.db }, input);
  }

  /**
   * 取消调试预约（运营与管理员共用入口，按角色分支）。
   *
   * 顺序上**时间守卫先于归属校验**：
   * - 运营：仅档期**开始前**可取消；已开始或已过一律拒绝。
   *   否则"事后补一个取消"就能让 `status` 脱离占用态，把爽约彻底洗掉（八(二) 的判定前提就是"未取消"）。
   * - 管理员：**豁免时间限制**，可强制取消已开始／已过去的档期，用于清理异常记录与平账（记审计）。
   *   这条出口是必须的——若取消路径把已过时段一刀切封死，连管理员都无法清理，
   *   会导致历史脏数据永久残留在排班视图里（见 `docs/adr/0012-admin-cleanup-goes-through-force-delete.md`）。
   *
   * 取消即终态：档期占用随之释放；不写任何爽约记录、不产生反馈义务、不触发反馈挂起。
   */
  async cancelBooking(
    id: string,
    dto: CancelDebugBookingDto,
    requester: { userId: string; userName: string },
  ): Promise<CancelDebugBookingResponse> {
    const reason = (dto.reason ?? '').trim();
    if (!reason) {
      throw new BadRequestException('请填写取消原因');
    }

    const rows = await this.db
      .select({
        bookingDate: debugBooking.bookingDate,
        slotIndex: debugBooking.slotIndex,
        streamerNickname: debugBooking.streamerNickname,
        streamerSphId: debugBooking.streamerSphId,
        bookedBy: debugBooking.bookedBy,
        operatorName: debugBooking.operatorName,
        technicianId: debugBooking.technicianId,
        technicianName: debugBooking.technicianName,
        linkedLiveBookingId: debugBooking.linkedLiveBookingId,
        status: debugBooking.status,
        verdict: debugBooking.verdict,
      })
      .from(debugBooking)
      .where(eq(debugBooking.id, id))
      .limit(1);

    if (rows.length === 0) {
      throw new NotFoundException('预约不存在');
    }
    const target = rows[0];

    // 票 01（验收裁定）：已确认履约结果（verdict 非空）的档期不可经取消路径撤销——
    // 爽约计数与反馈挂起均只数非终态预约，取消会把已确认的事实无痕抹掉，
    // 与 ADR-0003「判罚建立在已确认事实上」相悖。管理员同样被拒：
    // 更正走补录/申诉通道，不走取消。
    if (target.verdict) {
      throw new BadRequestException(
        '该档期已完成调试确认，不可取消；如需更正请联系管理员走补录或申诉通道',
      );
    }

    // 统一取消决策（shared/cancellation-policy.ts；裁定见 docs/adr/0012）：
    // 本域管理员豁免「已开始」守卫与归属校验（既有行为，经三域行为盘点确认），
    // 豁免由调用方传 isEnded=false + isOwnerOrResponsible=true 表达，纯函数不感知域。
    // 注意：接线后归属查询在决策前无条件执行（接线前时间守卫可短路它）；
    // 被拒请求会多一次数仓查询，且该查询自身故障会把确定的 400 拒绝变 500。
    // 上方「时间守卫先于归属校验」指报错文案优先级，由决策函数内部顺序保证。
    // 处置：该存量权衡**暂留**，等实测出现影响再动。
    const isAdmin = isAdminUserId(requester.userId);
    const isOwner = isAdmin
      ? true
      : await isResponsibleBookingOwner(this.db, {
          bookedBy: target.bookedBy,
          operatorName: target.operatorName,
          sphId: target.streamerSphId,
          userId: requester.userId,
          userName: requester.userName,
        });
    const cancelDecision = resolveCancelDecision({
      exists: true,
      isActive: target.status === 'confirmed',
      isEnded: isAdmin ? false : isDebugSlotStarted(target.bookingDate, target.slotIndex),
      isOwnerOrResponsible: isOwner,
      isAdmin,
    });
    if (isCancelDenied(cancelDecision)) {
      switch (cancelDecision.reason) {
        case 'wrong_status':
          throw new BadRequestException('当前预约状态不可取消');
        case 'slot_ended':
          throw new BadRequestException(DEBUG_SLOT_STARTED_CANCEL_MESSAGE);
        case 'no_permission':
          throw new ForbiddenException('无权取消他人预约');
        case 'not_found':
          // 调用方已前置 NotFound，决策函数不会返回该分支
          throw new BadRequestException('预约已前置校验存在，该分支不可达');
        default:
          // exhaustive check：共享层新增 reason 时此处编译期变红
          throw assertNever(cancelDecision.reason);
      }
    }

    const finalReason = isAdmin ? `管理员强制取消：${reason}` : reason;

    const updated = await this.db
      .update(debugBooking)
      .set({
        status: 'cancelled',
        cancelReason: finalReason,
        updatedAt: new Date(),
        updatedBy: requester.userId,
      })
      .where(
        and(
          eq(debugBooking.id, id),
          eq(debugBooking.status, 'confirmed'),
          isNull(debugBooking.verdict),
        ),
      )
      .returning({ id: debugBooking.id });

    if (updated.length === 0) {
      // 并发下被抢先取消：幂等拒绝而非 500
      throw new ConflictException('预约状态已变化，请刷新后重试');
    }

    await this.auditService.record({
      bookingId: id,
      actorId: requester.userId,
      actorName: requester.userName || undefined,
      action: 'booking.cancel',
      beforeState: { status: 'confirmed' },
      afterState: { status: 'cancelled' },
      reason: finalReason,
    });

    await notifyDebugTechnicianCancelled(
      {
        auditService: this.auditService,
        outboxService: this.outboxService,
        openIdResolver: this.openIdResolver,
      },
      {
        bookingId: id,
        technicianId: target.technicianId,
        technicianName: target.technicianName,
        bookingDate: target.bookingDate,
        slotIndex: target.slotIndex,
        nickname: target.streamerNickname,
        actorName: requester.userName || '管理员',
        reason: finalReason,
        kind: 'cancelled',
      },
    );

    return {
      id,
      status: 'cancelled',
      message: isAdmin ? '已强制取消' : '已取消',
    };
  }

  /**
   * 调试确认：档期结束后由调试师**本人**作出，管理员可补录／更正。
   *
   * 这是 ADR-0003（判罚以已确认的事实为依据）与 ADR-0004（未调试必须归类责任归属）的落地点：
   * - `已调试`（正常／迟到）→ 产生 24 小时反馈义务，**不计爽约**（迟到亦然，与分钟数无关）；
   * - `未调试` + `主播未到场` → 计 1 次爽约（次数由封禁阶梯读取本行事实算出，本方法不累加）；
   * - `未调试` + `调试师未到场`／`不可抗力` → 不计爽约，转「待补约」；
   * - `未调试` + `其他` → 默认不计爽约，待管理员裁定。
   *
   * 结果写进 `verdict` / `attribution`，**与 `status` 正交**——绝不写进 status。
   */
  async confirmBooking(
    id: string,
    dto: ConfirmDebugBookingDto,
    requester: { userId: string; userName: string },
  ): Promise<DebugConfirmationResponse> {
    const rows = await this.db
      .select({
        bookingDate: debugBooking.bookingDate,
        slotIndex: debugBooking.slotIndex,
        technicianId: debugBooking.technicianId,
        technicianName: debugBooking.technicianName,
        streamerNickname: debugBooking.streamerNickname,
        streamerSphId: debugBooking.streamerSphId,
        operatorName: debugBooking.operatorName,
        status: debugBooking.status,
        verdict: debugBooking.verdict,
        attribution: debugBooking.attribution,
        linkedLiveBookingId: debugBooking.linkedLiveBookingId,
      })
      .from(debugBooking)
      .where(eq(debugBooking.id, id))
      .limit(1);

    if (rows.length === 0) {
      throw new NotFoundException('预约不存在');
    }
    const target = rows[0];

    const isAdmin = isAdminUserId(requester.userId);

    // 1. 权限：调试师**本人**（按名册的域内标识比对，不拿库里的展示名比登录姓名）或管理员补录
    if (!isAdmin) {
      const technicianId = resolveRoleDomainCode(requester.userId, 'debug_technician');
      if (!technicianId) {
        throw new ForbiddenException('仅调试师可进行调试确认');
      }
      if (technicianId !== target.technicianId) {
        throw new ForbiddenException('仅该档期的调试师本人可确认');
      }
    }

    // 2. 状态与时机
    if (target.status !== 'confirmed') {
      throw new BadRequestException('该档期已取消，无法确认');
    }
    if (target.verdict && !isAdmin) {
      // 调试师侧一次性：阻断"事后改口"把已记录的爽约洗掉，更正统一走管理员补录通道
      throw new BadRequestException(
        '该档期已完成调试确认，如需更正请联系管理员',
      );
    }
    // 确认时机：档期**开始**即可确认（不再等到结束）。
    // 调试师到场后就能提交结果，避免“结束了才让确认”导致的滞后与集中补录。
    if (!isDebugSlotStarted(target.bookingDate, target.slotIndex)) {
      throw new BadRequestException(DEBUG_SLOT_NOT_STARTED_CONFIRM_MESSAGE);
    }

    // 3. 条件必填校验
    const patch = this.resolveConfirmation(dto);

    // 3.5 兜底层（ADR-0022 决策 6）：只有「本来为某场直播而约」的单才享受豁免；主动层在"档期已开始后才失效"
    //     （以及历史数据、竞态）时会漏网。此时"主播未到场"不该由运营承担——
    //     他之所以约这场调试，前提是那一刻该有直播。自动归入不可抗力，不计爽约。
    if (
      patch.verdict === 'undebugged' &&
      patch.attribution === 'streamer_absent' &&
      // 只有「本来为某场直播而约」的单才享受豁免（ADR-0022 决策 6）：
      // 无关联的单（线上主播，或没关联直播的线下主播）不豁免——
      // 否则「不关联直播」就是把爽约洗成不可抗力的通用后门。
      Boolean(target.linkedLiveBookingId)
    ) {
      const stillEligible = await findOverlappingLiveBooking(this.db, {
        bookingDate: target.bookingDate,
        slotIndex: target.slotIndex,
        sphId: target.streamerSphId,
        nickname: target.streamerNickname,
      });
      if (!stillEligible) {
        patch.attribution = 'force_majeure';
        patch.attributionNote = [
          '系统判定：对应的直播间预约已失效，自动归入不可抗力（不计爽约）',
          patch.attributionNote ? `调试师备注：${patch.attributionNote}` : '',
        ]
          .filter(Boolean)
          .join('；');
        this.logger.warn(
          `[调试确认] ${target.bookingDate} 第${target.slotIndex}档（${target.streamerNickname}）：` +
            '直播间预约已失效，原归属「主播未到场」自动归入不可抗力',
        );
      }
    }

    const guard: SQL[] = [
      eq(debugBooking.id, id),
      eq(debugBooking.status, 'confirmed'),
    ];
    if (!isAdmin) {
      // 并发保护：已被确认过就不要再覆盖
      guard.push(isNull(debugBooking.verdict));
    }

    const updated = await this.db
      .update(debugBooking)
      .set({
        verdict: patch.verdict,
        attribution: patch.attribution,
        attributionNote: patch.attributionNote,
        lateMinutes: patch.lateMinutes,
        onsiteImage: patch.onsiteImage,
        debuggerConfirmedAt: new Date(),
        debuggerConfirmedBy: requester.userName || requester.userId,
        updatedAt: new Date(),
        updatedBy: requester.userId,
      })
      .where(and(...guard))
      .returning({ id: debugBooking.id });

    if (updated.length === 0) {
      throw new ConflictException('预约状态已变化，请刷新后重试');
    }

    await this.auditService.record({
      bookingId: id,
      actorId: requester.userId,
      actorName: requester.userName || undefined,
      action: 'booking.update',
      beforeState: { verdict: target.verdict, attribution: target.attribution },
      afterState: {
        verdict: patch.verdict,
        attribution: patch.attribution,
        attributionNote: patch.attributionNote,
        lateMinutes: patch.lateMinutes,
      },
      reason: isAdmin ? '管理员补录调试确认' : '调试师调试确认',
    });

    this.logger.log(
      `[调试确认] ${target.technicianName} 确认 ${target.bookingDate} 第${target.slotIndex}档` +
        `（${target.streamerNickname}）：${DEBUG_VERDICT_LABELS[patch.verdict]}` +
        (patch.attribution
          ? ` / ${DEBUG_ATTRIBUTION_LABELS[patch.attribution]}`
          : ''),
    );

    // 封禁阶梯触发：**只有**「未调试 + 主播未到场」才计数，且只在首次命中阈值时新建封禁。
    // 触发失败不得影响调试确认本身——确认已经落库，这里是它的后续记账；
    // 若此处失败，下一次爽约确认会重新触发（累计数由数据派生，不会漏账）。
    let banTriggered: DebugConfirmationResponse['banTriggered'] = null;
    if (patch.verdict === 'undebugged' && patch.attribution === 'streamer_absent') {
      try {
        banTriggered = await this.banService.evaluateNoShowBan(
          target.operatorName ?? '',
          id,
          { userId: requester.userId, userName: requester.userName },
        );
      } catch (error) {
        this.logger.error(
          `[调试封禁] 运营 ${target.operatorName} 的封禁阶梯触发失败，不影响本次确认`,
          error as Error,
        );
      }
    }

    return {
      id,
      verdict: patch.verdict,
      attribution: patch.attribution,
      feedbackRequired: isDebugged(patch.verdict),
      banTriggered,
      message: this.describeConfirmation(patch),
    };
  }

  /**
   * 待确认列表（委托给读模型 `debug-booking-board`）。
   *
   * ⚠️ 只做可见性与提示，**不计爽约、也不触发封禁**——未确认的档期不产生反馈义务（ADR-0003）。
   * 未结束的档期不进列表：它们只是「还没到确认时点」，不是遗漏。
   */
  async listAwaitingConfirmation(): Promise<AwaitingConfirmationResponse> {
    return listDebugAwaitingConfirmation({
      db: this.db,
      maintenance: this.maintenance,
    });
  }

  /**
   * 校验并归一化调试确认载荷。
   *
   * - `已调试` 必须有现场图片（四(六)）；
   * - `未调试` 必须有责任归属，归属为「其他」必须有文字说明（ADR-0004：把需求里的"原因选填"
   *   收紧为"归属必选"——否则调试师未到场／不可抗力的自动豁免无从落地）；
   * - 与结果无关的字段一律清空，避免脏数据在"已调试"的行上残留责任归属。
   */
  private resolveConfirmation(dto: ConfirmDebugBookingDto): {
    verdict: DebugVerdict;
    attribution: DebugAttribution | null;
    attributionNote: string | null;
    lateMinutes: number | null;
    onsiteImage: string | null;
  } {
    const onsiteImage = dto.onsiteImage?.trim() || null;

    if (dto.verdict === 'normal') {
      if (!onsiteImage) {
        throw new BadRequestException('已调试必须上传现场图片');
      }
      return {
        verdict: 'normal',
        attribution: null,
        attributionNote: null,
        lateMinutes: null,
        onsiteImage,
      };
    }

    if (dto.verdict === 'late') {
      return {
        verdict: 'late',
        attribution: null,
        attributionNote: null,
        lateMinutes: dto.lateMinutes ?? null,
        onsiteImage,
      };
    }

    if (!dto.attribution) {
      throw new BadRequestException('未调试必须选择责任归属');
    }
    const attributionNote = dto.attributionNote?.trim() || null;
    if (dto.attribution === 'other' && !attributionNote) {
      throw new BadRequestException('责任归属选择「其他」时必须填写说明');
    }

    return {
      verdict: 'undebugged',
      attribution: dto.attribution,
      attributionNote,
      lateMinutes: null,
      // 未发生调试，现场图片无意义
      onsiteImage: null,
    };
  }

  /** 调试确认的结果说明（把"计不计爽约"直接写在返回文案里，避免调用方各自解释） */
  private describeConfirmation(patch: {
    verdict: DebugVerdict;
    attribution: DebugAttribution | null;
    lateMinutes: number | null;
  }): string {
    if (patch.verdict === 'normal') {
      return '调试确认完成：已调试';
    }
    if (patch.verdict === 'late') {
      const scope = isDebugLateWithinGrace(patch.lateMinutes)
        ? '宽限区间'
        : '已完成调试';
      return patch.lateMinutes === null
        ? `调试确认完成：迟到（${scope}，不计爽约）`
        : `调试确认完成：迟到 ${patch.lateMinutes} 分钟（${scope}，不计爽约）`;
    }
    const label = patch.attribution
      ? DEBUG_ATTRIBUTION_LABELS[patch.attribution]
      : '未调试';
    if (patch.attribution === 'streamer_absent') {
      return `调试确认完成：未调试——${label}（计 1 次爽约）`;
    }
    if (patch.attribution === 'other') {
      return `调试确认完成：未调试——${label}（暂不计爽约，待管理员裁定）`;
    }
    return `调试确认完成：未调试——${label}（不计爽约，转待补约）`;
  }

  /**
  /** 新人判定预检（委托给 `debug-newbie`） */
  async checkNewbie(
    bookingDate: string,
    nickname: string,
  ): Promise<DebugNewbieCheckResponse> {
    return checkDebugNewbie(this.db, bookingDate, nickname);
  }

  /**
   * 创建调试预约。
   *
   * 校验链（**顺序即优先级**：同时命中多条时，报错的一定是更靠前的那条）：
   *   0. 载荷自洽（调试前照片必填 → 选「其他」必须填备注）与资源自洽（调试师存在且当日在岗、档期合法）——纯内存
   *   1. 预约窗口（本周，或已开放的下周）
   *   2. 档期未开始
   *   3. 档期未被暂停
   *   4. 运营未被反馈挂起
   *   5. 运营未被爽约封禁
   *   6. 调试资格成立（身份豁免见 6 的说明）
   *   6.1 本次调试对应的直播间已确定（多候选必选，单选自动关联）
   *   6.5 「新人主播」人群门禁（选该人群时，该主播当日必须确有试播排班）
   *   7. 档期未被占用 —— 先到先得，进程内锁内复查后写入
   *
   * 注意：本路径**不使用数据库事务**（`architecture.md` 约定不在正常路径扩散事务）；
   * 并发安全依赖既有的进程内键锁 + 锁内复查，与直播/妆造同源。
   */
  /** 创建（委托给 `debug-booking-create`；校验链与挤占接线见那边） */
  async createBooking(
    dto: CreateDebugBookingDto,
    requester: { userId: string; userName: string },
  ): Promise<CreateDebugBookingResponse> {
    const settings = this.settingsService
      ? await this.settingsService.getCurrentSettings()
      : DEFAULT_SYSTEM_SETTINGS;
    if (!settings.enableDebugBooking) {
      throw new ForbiddenException('调试预约模块已停用，不能新建预约');
    }
    return createDebugBooking(
      {
        db: this.db,
        maintenance: this.maintenance,
        auditService: this.auditService,
        outboxService: this.outboxService,
        openIdResolver: this.openIdResolver,
        banService: this.banService,
        assertNotFeedbackHeld: (operatorName) =>
          this.assertNotFeedbackHeld(operatorName),
        settings,
      },
      dto,
      requester,
    );
  }
  /**
   * 反馈挂起：只要运营名下存在「非终态且未确认未调试、但尚未上传反馈」的调试预约，
   * 即禁止新建下一条调试预约（不论调试师是否已确认，也不限档期是否已结束）。
   *
   * 判定为**读取时派生**，不依赖定时任务：上传反馈（或调试师确认为未调试 / 取消预约）后立即解除。
   */
  private async inspectFeedbackHold(operatorName: string): Promise<{
    held: boolean;
    gapCount: number;
  }> {
    if (!operatorName.trim()) return { held: false, gapCount: 0 };

    const rows = await this.db
      .select({
        bookingDate: debugBooking.bookingDate,
        slotIndex: debugBooking.slotIndex,
        status: debugBooking.status,
        verdict: debugBooking.verdict,
        feedbackImage: debugBooking.feedbackImage,
        feedbackGrade: debugBooking.feedbackGrade,
      })
      .from(debugBooking)
      .where(
        and(
          eq(debugBooking.operatorName, operatorName),
          inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
          // 只有已确认「未调试」不需要反馈；待确认（null）与已调试（normal/late）均须先传反馈
          or(isNull(debugBooking.verdict), ne(debugBooking.verdict, 'undebugged')),
        ),
      );

    const gapCount = rows.filter((row) =>
      isDebugFeedbackPending({
        status: row.status ?? 'confirmed',
        verdict: (row.verdict ?? null) as DebugVerdict | null,
        feedbackImage: row.feedbackImage,
        feedbackGrade: row.feedbackGrade,
      }),
    ).length;

    return { held: gapCount > 0, gapCount };
  }

  /** 挂起守卫：供创建路径调用（提示文案与预检共用同一句话） */
  private async assertNotFeedbackHeld(operatorName: string): Promise<void> {
    const { held } = await this.inspectFeedbackHold(operatorName);
    if (held) {
      throw new BadRequestException(DEBUG_FEEDBACK_HOLD_MESSAGE);
    }
  }

  /**
   * 反馈挂起预检（运营侧）：让前端在填表前就能告知"传完当前待反馈调试单后才能再约"。
   *
   * 有意**不并入** `previewMatch`：那个接口回答「匹配到几个直播间、能否挤占」（主播维度），
   * 而挂起是**运营维度**的准入限制，两者概念不同（见 CONTEXT.md「反馈挂起」）。
   */
  async getFeedbackHold(operatorName: string): Promise<DebugFeedbackHoldResponse> {
    const { held, gapCount } = await this.inspectFeedbackHold(operatorName);
    return {
      held,
      gapCount,
      message: held
        ? `您有 ${gapCount} 条尚未上传反馈的调试预约，请先上传反馈后再预约下一条`
        : '反馈齐全，预约资格正常',
    };
  }

  /**
   * 管理端：反馈缺失清单（已调试、超 24 小时仍缺反馈的档期）。
   *
   * 与运营侧挂起判定**同源**：同一个 `isDebugFeedbackOverdue`，且**同样不设时间窗口**。
   *
   * 这里曾误加 30 天回看窗口，是个真实缺陷：窗口让「清单」比「挂起」窄，
   * 于是运营被一条 30 天前的旧缺口挂起时，管理员在清单里**什么都看不到**——
   * 挂起发生了，解释却没有。清单的存在意义就是回答"他为什么约不了"，窄于挂起即失去意义。
   * 若将来确需限制条数，只能分页，不能加时间窗口。
   */
  async listFeedbackGaps(): Promise<DebugFeedbackGapsResponse> {
    const rows = await this.db
      .select({
        id: debugBooking.id,
        bookingDate: debugBooking.bookingDate,
        slotIndex: debugBooking.slotIndex,
        slotName: debugBooking.slotName,
        streamerNickname: debugBooking.streamerNickname,
        technicianName: debugBooking.technicianName,
        operatorName: debugBooking.operatorName,
        verdict: debugBooking.verdict,
        feedbackImage: debugBooking.feedbackImage,
        feedbackGrade: debugBooking.feedbackGrade,
      })
      .from(debugBooking)
      .where(
        and(
          inArray(debugBooking.status, [...ACTIVE_DEBUG_BOOKING_STATUSES]),
          // 只有「已调试」才产生反馈义务
          inArray(debugBooking.verdict, ['normal', 'late']),
        ),
      )
      .orderBy(
        desc(debugBooking.bookingDate),
        desc(debugBooking.slotIndex),
      );

    const nowMs = Date.now();
    const items: DebugFeedbackGapItem[] = [];
    for (const row of rows) {
      const overdue = isDebugFeedbackOverdue(
        {
          bookingDate: row.bookingDate,
          slotIndex: row.slotIndex,
          verdict: row.verdict as DebugVerdict,
          feedbackImage: row.feedbackImage,
          feedbackGrade: row.feedbackGrade,
        },
        nowMs,
      );
      if (!overdue) continue;
      items.push({
        id: row.id,
        bookingDate: row.bookingDate,
        slotIndex: row.slotIndex,
        slotName: row.slotName,
        streamerNickname: row.streamerNickname,
        technicianName: row.technicianName,
        operatorName: row.operatorName,
      });
    }

    return {
      items,
      operatorCount: new Set(items.map((item) => item.operatorName)).size,
    };
  }

  /**
   * 上传调试反馈（运营侧；管理员可代传以解除挂起）。
   *
   * - 只有 `已调试`（正常／迟到）的档期才有反馈义务，`未调试` 一律拒绝（八(九) 的义务前提）；
   * - 照片与评价必填，建议选填；
   * - **不设逾期拒绝**：超 24 小时后仍可补传，补传即解除挂起（"补传后恢复"）；
   * - 可重复提交（补传即修改）。
   */
  async submitFeedback(
    id: string,
    dto: FeedbackDebugBookingDto,
    requester: { userId: string; userName: string },
  ): Promise<DebugFeedbackResponse> {
    const feedbackImage = dto.feedbackImage?.trim() ?? '';
    if (!feedbackImage) {
      throw new BadRequestException('请上传调试后照片');
    }

    const rows = await this.db
      .select({
        bookingDate: debugBooking.bookingDate,
        slotIndex: debugBooking.slotIndex,
        streamerNickname: debugBooking.streamerNickname,
        streamerSphId: debugBooking.streamerSphId,
        bookedBy: debugBooking.bookedBy,
        operatorName: debugBooking.operatorName,
        status: debugBooking.status,
        verdict: debugBooking.verdict,
      })
      .from(debugBooking)
      .where(eq(debugBooking.id, id))
      .limit(1);

    if (rows.length === 0) {
      throw new NotFoundException('预约不存在');
    }
    const target = rows[0];

    const isAdmin = isAdminUserId(requester.userId);
    if (!isAdmin) {
      const isOwner = await isResponsibleBookingOwner(this.db, {
        bookedBy: target.bookedBy,
        operatorName: target.operatorName,
        sphId: target.streamerSphId,
        userId: requester.userId,
        userName: requester.userName,
      });
      if (!isOwner) {
        throw new ForbiddenException('无权上传他人预约的反馈');
      }
    }

    if (target.status !== 'confirmed') {
      throw new BadRequestException('该档期已取消，无需上传反馈');
    }
    if (!requiresDebugFeedback(target.verdict as DebugVerdict | null)) {
      // 仅已确认「未调试」无需反馈；待确认（null）与已调试均允许运营直接上传反馈
      throw new BadRequestException('该档期已确认未调试，无需上传反馈');
    }

    const feedbackComment = dto.feedbackComment?.trim() || null;

    const updated = await this.db
      .update(debugBooking)
      .set({
        feedbackImage,
        feedbackGrade: dto.feedbackGrade,
        feedbackComment,
        feedbackAt: new Date(),
        updatedAt: new Date(),
        updatedBy: requester.userId,
      })
      .where(
        and(eq(debugBooking.id, id), eq(debugBooking.status, 'confirmed')),
      )
      .returning({ id: debugBooking.id });

    if (updated.length === 0) {
      throw new ConflictException('预约状态已变化，请刷新后重试');
    }

    await this.auditService.record({
      bookingId: id,
      actorId: requester.userId,
      actorName: requester.userName || undefined,
      action: 'booking.update',
      beforeState: { feedbackAt: '提交前' },
      afterState: {
        feedbackGrade: dto.feedbackGrade,
        hasComment: Boolean(feedbackComment),
      },
      reason: isAdmin ? '管理员代传调试反馈' : '运营上传调试反馈',
    });

    // 补传后是否已完全解除挂起——名下若还有别的缺口，本次补传不会解除
    const hold = await this.inspectFeedbackHold(target.operatorName);

    return {
      id,
      stillHeld: hold.held,
      message: hold.held
        ? `反馈已提交；名下仍有 ${hold.gapCount} 条缺反馈的档期，全部补传后预约资格自动恢复`
        : '反馈已提交，调试预约资格已恢复',
    };
  }

  /** 预约成功通知（出箱 + 幂等键，经飞书 OpenAPI 文本通道发给预约运营） */

}
