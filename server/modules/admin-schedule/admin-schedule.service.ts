import {
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import {
  liveBooking,
  liveRoom,
  makeupBooking,
} from '@server/database/schema';
import { eq, notInArray, and } from 'drizzle-orm';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { OutboxService } from '@server/modules/notification/outbox.service';
import { InAppNotificationService } from '@server/modules/notification/in-app-notification.service';
import { AuditService } from '@server/modules/audit/audit.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import type {
  CancelLogDateBy,
  CancelLogDomainFilter,
  CancelLogListResponse,
  PendingApprovalItem,
  ScheduleResponse,
  ScheduleRoomsResponse,
  StreamerSearchItem,
  SyncInfoResponse,
  WeeklyScheduleRangeResponse,
} from '@shared/admin-schedule';
import type { BanLiftRecordListResponse } from '@shared/ban-waiver';
import { ForceUpdateScheduleDto } from '@server/dto/booking.dto';
import { claim, type LiveClaimContext } from '@server/common/live-occupancy';
import {
  liveBookingInsertValues,
  normalizeLiveBookingCommand,
} from '@server/modules/live-booking/live-booking-command';
import type { BookingExecutor } from '@server/common/booking-lock';
import { safeNotifyInvalidatedDebugBookings } from '@server/common/live-invalidation-cascade';
import { assertLiveSlotBookable } from '@server/common/live-slot-validation';
import { BOOKING_TYPE_FALLBACK } from '@shared/booking-type-labels';
import {
  cancelLinkedMakeupBookings,
  notifyMakeupCancelled,
  type LinkedMakeupCancelled,
} from '@server/common/linked-makeup-cascade';
import { enqueueAppointmentStatusNotification } from '@server/common/booking-status-notify';
import type {
  ConflictLog,
  ApprovalAction,
} from '@shared/api.interface';
import {
  getDailyScheduleQuery,
  getWeeklyScheduleQuery,
  listScheduleRoomsQuery,
  searchStreamerBookingsQuery,
  type ScheduleGridQueryDeps,
} from './schedule-grid-query';
import {
  getConflictsQuery,
  getPendingApprovalsQuery,
  getSyncInfoQuery,
  listBanLiftRecordsQuery,
  listCancelLogsQuery,
} from './admin-panel-query';

@Injectable()
export class AdminScheduleService {
  private readonly logger = new Logger(AdminScheduleService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly externalStreamer: ExternalStreamerService,
    private readonly outboxService: OutboxService,
    private readonly auditService: AuditService,
    private readonly maintenance: RoomMaintenanceService,
    @Optional() private readonly inAppNotification?: InAppNotificationService,
  ) {}

  private get gridQueryDeps(): ScheduleGridQueryDeps {
    return {
      db: this.db,
      externalStreamer: this.externalStreamer,
      maintenance: this.maintenance,
      logger: this.logger,
    };
  }

  /** 主播搜索：当前周全部直播间内，按昵称模糊包含 / SphID 精确查主播的直播预约 */
  async searchStreamerBookings(
    weekStart: string | undefined,
    keyword: string | undefined,
  ): Promise<StreamerSearchItem[]> {
    return searchStreamerBookingsQuery(this.db, weekStart, keyword);
  }

  async getSchedule(
    date: string | undefined,
    type: 'streamer' | 'makeup',
    roomIds?: string[],
  ): Promise<ScheduleResponse> {
    return getDailyScheduleQuery(this.gridQueryDeps, date, type, roomIds);
  }

  /** 房间下拉：默认返回启用中房间；传 weekStart 时并入该周有预约或维保记录的已停用房 */
  async listRooms(
    type: 'streamer' | 'makeup',
    weekStart?: string,
  ): Promise<ScheduleRoomsResponse> {
    return listScheduleRoomsQuery(
      this.db,
      type,
      weekStart ? { weekStart, maintenance: this.maintenance } : undefined,
    );
  }

  /** 周聚合接口：主库 1 次范围读 + 数仓 1 次范围聚合，替代逐日扇出 */
  async getWeeklySchedule(
    startDate: string | undefined,
    type: 'streamer' | 'makeup',
    roomIds?: string[],
  ): Promise<WeeklyScheduleRangeResponse> {
    return getWeeklyScheduleQuery(this.gridQueryDeps, startDate, type, roomIds);
  }

  async getConflicts(
    page: number,
    pageSize: number,
    requester?: { userId?: string; userName?: string; roles?: string[] },
  ): Promise<{ items: ConflictLog[]; total: number }> {
    return getConflictsQuery(this.db, page, pageSize, requester);
  }

  async getPendingApprovals(): Promise<{ items: PendingApprovalItem[] }> {
    return getPendingApprovalsQuery(this.db);
  }

  /** PATCH /api/admin/approvals/:id - 审批（批准前复检时段冲突并通知提交人） */
  async approveBooking(
    id: string,
    action: ApprovalAction,
    userId: string,
    operatorName = '',
    reason = '',
  ): Promise<{ success: boolean; message: string }> {
    const rows = await this.db
      .select({
        id: liveBooking.id,
        roomId: liveBooking.roomId,
        bookingDate: liveBooking.bookingDate,
        startHour: liveBooking.startHour,
        endHour: liveBooking.endHour,
        bookedBy: liveBooking.bookedBy,
        status: liveBooking.status,
        streamerNickname: liveBooking.streamerNickname,
        streamerSphId: liveBooking.streamerSphId,
        operatorName: liveBooking.operatorName,
        bookingType: liveBooking.bookingType,
        roomName: liveRoom.name,
      })
      .from(liveBooking)
      .leftJoin(liveRoom, eq(liveBooking.roomId, liveRoom.id))
      .where(eq(liveBooking.id, id))
      .limit(1);
    if (rows.length === 0) {
      throw new NotFoundException('预约不存在');
    }
    const booking = rows[0];
    if (booking.status !== 'pending_approval') {
      throw new BadRequestException('该预约不处于待审批状态');
    }

    // 批准/驳回：两者都带「仍为待审批」状态条件写入——并发一批准一驳回时
    // 只有一个能成功，另一方按并发冲突拒绝；两侧副作用只在胜出分支执行。
    // 批准会写入 confirmed，必须在锁内复检冲突，防止审批与其他预约并发形成重叠；
    // 驳回同样进状态守卫，不再无锁直写；驳回时补写 cancelReason 供取消记录面板追溯。
    const rejectReason = reason
      ? `审批驳回：${reason}`
      : '审批驳回';
    const newStatus = action === 'approve' ? 'confirmed' : 'cancelled';

    let updated: Array<{ id: string }>;
    if (action === 'approve') {
      updated = await claim(
        this.db,
        {
          range: {
            roomId: booking.roomId,
            bookingDate: booking.bookingDate,
            startHour: booking.startHour,
            endHour: booking.endHour,
          },
          streamer: {
            sphId: booking.streamerSphId,
            nickname: booking.streamerNickname,
          },
          excludeId: booking.id,
          busyMessage:
            '批准失败：该时段已被其他预约占用（已确认或待审批），请先驳回或让当事人取消冲突预约',
        },
        ({ executor: tx }) =>
          // 占用复检已由 claim 在锁内完成（跨日精准检测、FOR UPDATE、排除自身）；占用口径见 ADR-0001
          tx
            .update(liveBooking)
            .set({
              status: newStatus,
              updatedAt: new Date(),
              updatedBy: userId,
            })
            .where(and(eq(liveBooking.id, id), eq(liveBooking.status, 'pending_approval')))
            .returning({ id: liveBooking.id }),
      );
    } else {
      updated = await this.db
        .update(liveBooking)
        .set({
          status: newStatus,
          cancelReason: rejectReason,
          updatedAt: new Date(),
          updatedBy: userId,
        })
        .where(and(eq(liveBooking.id, id), eq(liveBooking.status, 'pending_approval')))
        .returning({ id: liveBooking.id });
    }

    if (updated.length === 0) {
      throw new ConflictException('该预约已被处理（状态已变化），请刷新后重试');
    }

    this.logger.log('审批完成: 预约 ' + id + ' -> ' + newStatus);

    // ADR-0005：驳回等于该直播预约失效（此前长期处于待审批、也算在册），
    // 依据它建立起来的调试关联不再成立，需重评估并通报运营（ADR-0022：不再取消）。
    if (action !== 'approve') {
      await this.releaseDebugBookingsFor({
        nickname: booking.streamerNickname,
        sphId: booking.streamerSphId,
        date: booking.bookingDate,
        reason: '对应的直播间预约审批被驳回',
        userId,
        userName: operatorName,
      });
    }

    // 审批留痕：approvals/:id 路由（PATCH 但 URL 不匹配 schedule/:id 模式）无法被
    // AuditInterceptor 覆盖，须在事务成功后显式记录；审计写失败不回滚审批结果
    try {
      await this.auditService.record({
        bookingId: id,
        actorId: userId || 'unknown',
        actorName: operatorName || undefined,
        action: action === 'approve' ? 'booking.update' : 'booking.cancel',
        beforeState: { status: 'pending_approval' },
        afterState: { status: newStatus },
        reason: reason || undefined,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `审计记录写入失败（不影响审批结果）：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // 通知提交人审批结果（经 outbox 投递，失败自动重试，不阻塞主流程）
    if (booking.bookedBy) {
      await enqueueAppointmentStatusNotification(this.outboxService, {
        appointmentId: id,
        oldStatus: 'pending_approval',
        newStatus: action === 'approve' ? 'confirmed' : '已驳回',
        receivers: [booking.bookedBy],
        streamer: {
          nickname: booking.streamerNickname,
          sphId: booking.streamerSphId,
        },
      });
      const slotLabel = `${String(booking.startHour).padStart(2, '0')}:00-${String(booking.endHour).padStart(2, '0')}:00`;
      await this.inAppNotification?.createSafe({
        userId: booking.bookedBy,
        kind: action === 'approve' ? 'booking_approved' : 'booking_rejected',
        title: action === 'approve' ? '预约已批准' : '预约已驳回',
        body:
          action === 'approve'
            ? `${booking.streamerNickname}（${booking.bookingDate} ${slotLabel}）的直播间预约已获批准`
            : `${booking.streamerNickname}（${booking.bookingDate} ${slotLabel}）的直播间预约已被驳回${reason ? `：${reason}` : ''}`,
        link: '/streamer-booking',
        relatedBookingId: id,
      });
    }

    return {
      success: true,
      message: action === 'approve' ? '已批准预约' : '已驳回预约',
    };
  }

  async getSyncInfo(): Promise<SyncInfoResponse> {
    return getSyncInfoQuery(this.db);
  }

  // ===== 管理员强制编辑/删除排班 =====

  /**
   * 调试预约的**失效通报**（ADR-0022）：直播间预约被管理员改时段／强制取消／审批驳回后，
   * 重新评估受影响的调试预约。
   *
   * 与直播侧同名方法同一取向：释放是补偿性副作用，失败只记日志，不影响管理动作本身的结果；
   * 漏网的公平性由调试确认时的兜底判定保证。日期范围取前后一天以覆盖跨午夜。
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
      { ...input, contextLabel: '不影响管理动作结果' },
    );
  }

  /**
   * 锁内维保与关闭冲突校验：复用 RoomMaintenanceService 跨午夜拆段与跨多日三段裁剪，
   * 命中时抛出 409 ConflictException（与管理端强制排班/改时段接口契约保持一致）。
   */
  private async assertNoMaintenanceConflict(
    tx: BookingExecutor,
    roomId: string,
    bookingDate: string,
    startHour: number,
    endHour: number,
  ): Promise<void> {
    const hit = await this.maintenance.findLiveHoursOverlap(
      roomId,
      bookingDate,
      startHour,
      endHour,
      tx,
    );
    if (hit) {
      throw new ConflictException(
        `该时段直播间处于维保/关闭状态（原因：${hit.block.reason || '维保中'}），无法排班`,
      );
    }
  }

  /** 管理员强制修改一条直播预约（房间/日期/时段/主播/状态），带冲突复检 */
  async updateBooking(
    id: string,
    body: ForceUpdateScheduleDto,
    userId: string,
    operator: string,
  ): Promise<{ success: boolean; message: string }> {
    const existing = await this.db
      .select()
      .from(liveBooking)
      .where(eq(liveBooking.id, id))
      .limit(1);
    if (existing.length === 0) {
      throw new NotFoundException('预约记录不存在');
    }
    const cur = existing[0];

    const roomId = body.roomId ?? cur.roomId;
    const bookingDate = body.bookingDate ?? cur.bookingDate;
    const startHour = body.startHour ?? cur.startHour;
    const endHour = body.endHour ?? cur.endHour;
    const bookingType = body.bookingType ?? (cur.bookingType as 'streamer' | 'trial' | 'debug');

    assertLiveSlotBookable({ bookingDate, startHour, endHour });
    const room = await this.db
      .select({ id: liveRoom.id })
      .from(liveRoom)
      .where(eq(liveRoom.id, roomId))
      .limit(1);
    if (room.length === 0) {
      throw new NotFoundException('直播间不存在');
    }

    // 状态迁移表（2026-09-21 业务方拍板：改签接口确实都可以改）：
    // 任意状态之间允许流转，含终态之间的调整；唯独「终态复活为非终态」拒绝——
    // 已取消/被替换的预约不可经此路径复活为已确认/待审批（绕过审批与强删语义）。
    // 未知字面量已由 DTO 枚举拦截，此处再按迁移表复核，防止绕过校验的直调。
    // 经此路径写入 cancelled 必须带取消原因（取消记录面板不出现空原因行）。
    if (body.status !== undefined) {
      const terminal = ['cancelled', 'replaced'];
      const revivesTerminal =
        terminal.includes(cur.status) && !terminal.includes(body.status);
      if (revivesTerminal) {
        throw new BadRequestException('终态预约不可经改时段复活，请走审批或强删端点');
      }
      if (body.status === 'cancelled' && !body.cancelReason?.trim()) {
        throw new BadRequestException('经改时段取消预约必须填写取消原因');
      }
    }

    const patch: Partial<typeof liveBooking.$inferInsert> = {
      roomId,
      bookingDate,
      startHour,
      endHour,
      bookingType,
      updatedAt: new Date(),
      updatedBy: userId || operator,
    };
    if (body.streamerNickname !== undefined) patch.streamerNickname = body.streamerNickname;
    if (body.streamerSphId !== undefined) patch.streamerSphId = body.streamerSphId;
    if (body.operatorName !== undefined) patch.operatorName = body.operatorName;
    if (body.status !== undefined) patch.status = body.status as typeof liveBooking.$inferInsert.status;
    // 经改时段写入 cancelled 时，取消原因随补丁落库（必填已在上游校验）
    if (body.status === 'cancelled') patch.cancelReason = body.cancelReason?.trim();

    // 级联收敛：只有房间/日期/起止小时真正变化时才连带取消关联妆造；
    // 纯文字修改（运营名/昵称）不触发，避免档位无故丢失与原因失真。
    const bookingRangeChanged =
      roomId !== cur.roomId ||
      bookingDate !== cur.bookingDate ||
      startHour !== cur.startHour ||
      endHour !== cur.endHour;

    // 级联取消的关联妆造行（在 claim 事务内收集，事务外通知）
    let linkedCancelled: LinkedMakeupCancelled[] = [];
    await claim(
      this.db,
      {
        range: { roomId, bookingDate, startHour, endHour },
        streamer: {
          sphId: patch.streamerSphId ?? cur.streamerSphId,
          nickname: patch.streamerNickname ?? cur.streamerNickname,
        },
        excludeId: id,
        // 改签：原时段一并进锁键。只锁新时段的话，两条交错的改签请求
        // 理论上能把两条预约挪成重叠。
        previousRange: {
          roomId: cur.roomId,
          bookingDate: cur.bookingDate,
          startHour: cur.startHour,
          endHour: cur.endHour,
        },
        // 占用拒绝只在时段真正变化时给出：日期/时段/房间均未变化的保存（纯状态、
        // 考勤归属、文字调整）不可能制造新重叠，锁内复检发现的只会是**本就存在**的
        // 共存（如脏数据残留）——拒绝它救不了重叠，只会把无关编辑劫持成 409
        // （2026-11-20 线上实案：验收夹具与在册预约共存，改考勤归属状态被误拦）。
        // 锁本身保留：串行化语义不变，占用者由 write 回调自行处置（此处忽略）。
        ...(bookingRangeChanged
          ? { busyMessage: '调整后的时段与其他预约冲突，请更换时段或房间' }
          : {}),
      },
      async ({ executor: tx }: LiveClaimContext) => {
        // 校验维保与关闭冲突（拆段逐日判定，共用实现见 assertNoMaintenanceConflict）
        await this.assertNoMaintenanceConflict(tx, roomId, bookingDate, startHour, endHour);

        // 占用复检已由 claim 在锁内完成（排除自身、FOR UPDATE）；
      // 占用口径 = 非终态（已确认 + 待审批），见 ADR-0001
      // 乐观状态守卫：自读出到落库之间状态可能被并发变更（如用户恰在此刻取消），
      // 无守卫会对已取消的预约「改期成功」——全库其余写路径均带同款守卫
      const updated = await tx
        .update(liveBooking)
        .set(patch)
        .where(and(eq(liveBooking.id, id), eq(liveBooking.status, cur.status)))
        .returning({ id: liveBooking.id });
      if (updated.length === 0) {
        throw new ConflictException('该预约状态刚被其他操作变更（如已被取消），请刷新后重试');
      }
      // 级联取消关联妆造（票 02）在 claim 事务内（review P1-1.2：避免半提交）——
      // 原妆造档位按原开播时刻的 2h 窗口选取，时段变更后窗口口径已不可靠；
      // 纯文字修改不触发（bookingRangeChanged 为 false 时跳过）。
      if (bookingRangeChanged) {
        linkedCancelled = await cancelLinkedMakeupBookings(
          tx,
          id,
          '直播预约已被管理员调整时段，连带取消',
          userId || operator,
        );
      }
      },
    );

    // ADR-0022：改时段会让该主播原先对应的调试关联失效（只通报，不取消）。
    // 原日期与新日期都要重评估——改时段也算"换了一天"。
    // 实际换主播时，原主播身份同步释放：只用新身份重评估会漏掉原主播名下
    // 据原预约建立的调试预约，原主播按约到场将被误记违约。
    const identityChanged =
      (patch.streamerNickname ?? cur.streamerNickname) !== cur.streamerNickname ||
      (patch.streamerSphId ?? cur.streamerSphId) !== cur.streamerSphId;
    const releaseTargets = new Set([cur.bookingDate, bookingDate]);
    for (const date of releaseTargets) {
      await this.releaseDebugBookingsFor({
        nickname: patch.streamerNickname ?? cur.streamerNickname,
        sphId: patch.streamerSphId ?? cur.streamerSphId,
        date,
        reason: '对应的直播间预约已被管理员调整时段',
        userId,
        userName: operator,
      });
      if (identityChanged) {
        await this.releaseDebugBookingsFor({
          nickname: cur.streamerNickname,
          sphId: cur.streamerSphId,
          date,
          reason: '对应的直播间预约已被管理员调整时段（原主播资格同步释放）',
          userId,
          userName: operator,
        });
      }
    }
    await notifyMakeupCancelled(this.outboxService, linkedCancelled);

    // 审计留痕（#12）：改时段是高风险管理动作，记录**变更前后对照**，而非仅请求体。
    // 本端点因此不再挂 AuditInterceptor（它只能拿到 afterState，且会造成双行审计）；
    // 审计写失败不回滚改时段结果（与 approvals / force-create 的口径一致）。
    try {
      await this.auditService.record({
        bookingId: id,
        actorId: userId || 'unknown',
        actorName: operator || undefined,
        action: 'booking.update',
        beforeState: {
          roomId: cur.roomId,
          bookingDate: cur.bookingDate,
          startHour: cur.startHour,
          endHour: cur.endHour,
          streamerNickname: cur.streamerNickname,
          status: cur.status,
        },
        afterState: {
          roomId,
          bookingDate,
          startHour,
          endHour,
          streamerNickname: patch.streamerNickname ?? cur.streamerNickname,
          status: patch.status ?? cur.status,
          ...(patch.status === 'cancelled' ? { cancelReason: patch.cancelReason } : {}),
        },
      });
    } catch (err) {
      this.logger.warn(
        `改时段审计写入失败（不影响更新结果）：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return { success: true, message: '排班已更新' };
  }

  /** 管理员强制删除一条直播预约 */
  async deleteBooking(
    id: string,
    userId: string,
    operator: string,
  ): Promise<{ success: boolean; message: string }> {
    // 直播状态变更与关联妆造级联同事务（review P1-1.2：避免半提交）
    // 状态前置：已终态预约不再复写取消原因——用户取消原因与置换事实不丢失；
    // 审计只在真实状态变化时记录（无变化即 409，不写空转审计）。
    let removed: Array<{
      bookingDate: string;
      streamerNickname: string;
      streamerSphId: string | null;
      bookedBy: string | null;
    }> = [];
    let linkedCancelled: LinkedMakeupCancelled[] = [];
    await this.db.transaction(async (tx) => {
      const current = await tx
        .select({
          status: liveBooking.status,
          cancelReason: liveBooking.cancelReason,
        })
        .from(liveBooking)
        .where(eq(liveBooking.id, id))
        .limit(1);
      if (current.length === 0) {
        throw new NotFoundException('预约记录不存在');
      }
      if (current[0].status === 'cancelled' || current[0].status === 'replaced') {
        throw new ConflictException('该预约已处于终态，不可重复强删');
      }
      const deleted = await tx
        .update(liveBooking)
        .set({
          status: 'cancelled',
          cancelReason: current[0].cancelReason || '管理员强制取消',
          updatedAt: new Date(),
          updatedBy: userId || operator,
        })
        .where(and(eq(liveBooking.id, id), notInArray(liveBooking.status, ['cancelled', 'replaced'])))
        .returning({ id: liveBooking.id });
      if (deleted.length === 0) {
        throw new ConflictException('该预约已被处理（状态已变化），请刷新后重试');
      }
      removed = await tx
        .select({
          bookingDate: liveBooking.bookingDate,
          streamerNickname: liveBooking.streamerNickname,
          streamerSphId: liveBooking.streamerSphId,
          bookedBy: liveBooking.bookedBy,
        })
        .from(liveBooking)
        .where(eq(liveBooking.id, id))
        .limit(1);
      // 级联取消关联妆造（票 02：强删路径此前缺失），在事务内
      linkedCancelled = await cancelLinkedMakeupBookings(
        tx,
        id,
        '直播预约已被管理员强制取消，连带取消',
        userId || operator,
      );
    });

    // ADR-0005：管理员强制取消同样是直播预约失效，联动重评估调试预约（补偿性副作用在事务外）
    if (removed.length > 0) {
      await this.releaseDebugBookingsFor({
        nickname: removed[0].streamerNickname,
        sphId: removed[0].streamerSphId,
        date: removed[0].bookingDate,
        reason: '对应的直播间预约已被管理员强制取消',
        userId,
        userName: operator,
      });
      if (removed[0].bookedBy && removed[0].bookedBy !== userId) {
        await this.inAppNotification?.createSafe({
          userId: removed[0].bookedBy,
          kind: 'booking_cancelled',
          title: '预约已被管理员取消',
          body: `${removed[0].streamerNickname}（${removed[0].bookingDate}）的直播间预约已被管理员强制取消`,
          link: '/streamer-booking',
          relatedBookingId: id,
        });
      }
    }
    await notifyMakeupCancelled(this.outboxService, linkedCancelled);

    return { success: true, message: '排班已删除（标记为取消）' };
  }

  /**
   * 管理员强制删除一条化妆预约（无已过/状态前置）。
   * 异常数据清理的兜底入口（物理清理、绕过取消流程级联），同时也是管理员清理
   * **已过**妆造预约的入口——用户侧取消路径对「已过」对所有人拒绝（含管理员）。
   * 见 controller 端点注释与 docs/adr/0012-admin-cleanup-goes-through-force-delete.md。
   */
  async deleteMakeupBooking(
    id: string,
    userId: string,
    operator: string,
    reason?: string,
  ): Promise<{ success: boolean; message: string }> {
    const trimmedReason = reason?.trim();
    const deleted = await this.db
      .update(makeupBooking)
      .set({
        status: 'cancelled',
        cancelReason: trimmedReason || '管理员强制取消',
        updatedAt: new Date(),
        updatedBy: userId || operator,
      })
      .where(eq(makeupBooking.id, id))
      .returning({ id: makeupBooking.id });
    if (deleted.length === 0) {
      throw new NotFoundException('预约记录不存在');
    }
    return { success: true, message: '化妆预约已删除（标记为取消）' };
  }

  /** 管理员强制创建排班（支持直接排入，无视周五窗口） */
  async forceCreateBooking(
    body: {
      roomId: string;
      bookingDate: string;
      startHour: number;
      endHour: number;
      streamerNickname: string;
      streamerSphId?: string;
      operatorName?: string;
      bookingType?: 'streamer' | 'trial' | 'debug';
    },
    userId: string,
    operator: string,
  ): Promise<{ success: boolean; message: string; id: string }> {
    const { roomId, bookingDate, startHour, endHour, streamerNickname } = body;
    if (!roomId || !bookingDate || !streamerNickname) {
      throw new BadRequestException('缺少必填字段（房间、日期、主播昵称）');
    }
    // 基础时段校验（与用户端/编辑入口保持一致，避免强制创建写入非法时段）
    assertLiveSlotBookable({ bookingDate, startHour, endHour });
    const room = await this.db
      .select({ id: liveRoom.id, name: liveRoom.name })
      .from(liveRoom)
      .where(eq(liveRoom.id, roomId))
      .limit(1);
    if (room.length === 0) {
      throw new NotFoundException('直播间不存在');
    }

    const bookingType = body.bookingType ?? BOOKING_TYPE_FALLBACK;
    // 强制创建与三处常规写入共用同一份构造规则，但保留它自己的语义：
    // 缺 SphID 落 `SPH_ADMIN`（不是 NEW_STREAMER）、运营名缺省「管理员」、状态恒 confirmed。
    const command = normalizeLiveBookingCommand(
      {
        roomId,
        bookingDate,
        startHour,
        endHour,
        streamerNickname,
        streamerSphId: body.streamerSphId,
        operatorName: body.operatorName,
        bookingType,
      },
      {
        canSpecifyOperator: true,
        actorName: operator,
        operatorFallback: '管理员',
        fallbackSphId: bookingType === 'trial' ? 'TRIAL' : 'SPH_ADMIN',
      },
    );
    const sphId = command.streamerSphId;
    const op = command.operatorName;

    // 锁内冲突复检 + 插入同事务：强制创建也不能静默制造双占，
    // 存在冲突时返回 409，由管理员先处理冲突再强制插入。
    const [inserted] = await claim(
      this.db,
      {
        range: { roomId, bookingDate, startHour, endHour },
        streamer: { sphId, nickname: streamerNickname },
        busyMessage:
          '该时段已被其他预约占用（已确认或待审批），请先处理冲突再强制插入',
      },
      async ({ executor: tx }: LiveClaimContext) => {
        // 校验维保与关闭冲突（拆段逐日判定，共用实现见 assertNoMaintenanceConflict）
        await this.assertNoMaintenanceConflict(tx, roomId, bookingDate, startHour, endHour);

        // 占用复检已由 claim 在锁内完成（FOR UPDATE），此处只剩维保校验与写入
      return tx
        .insert(liveBooking)
        .values(liveBookingInsertValues(command, 'confirmed', userId))
        .returning({ id: liveBooking.id });
      },
    );

    // 审计留痕：force-create 为 POST，无法被 AuditInterceptor 覆盖，此处显式记录；
    // 审计写失败不回滚强制创建结果
    try {
      await this.auditService.record({
        bookingId: inserted.id,
        actorId: userId || 'unknown',
        actorName: op,
        action: 'booking.create',
        afterState: {
          roomId,
          bookingDate,
          startHour,
          endHour,
          streamerNickname: streamerNickname.trim(),
          bookingType,
          status: 'confirmed',
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `审计记录写入失败（不影响强制创建结果）：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return { success: true, message: '管理员排班已强制创建', id: inserted.id };
  }

  /** 取消记录（数据系统面板） */
  async listCancelLogs(query: {
    startDate: string;
    endDate: string;
    page: number;
    pageSize: number;
    domain?: CancelLogDomainFilter;
    dateBy?: CancelLogDateBy;
    includeDebug?: boolean;
  }): Promise<CancelLogListResponse> {
    return listCancelLogsQuery(this.db, query);
  }

  /** 解封与豁免记录（数据与系统管理面板） */
  async listBanLiftRecords(domain?: string): Promise<BanLiftRecordListResponse> {
    return listBanLiftRecordsQuery(this.db, domain);
  }
}

