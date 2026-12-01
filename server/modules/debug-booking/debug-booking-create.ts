import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { and, eq } from 'drizzle-orm';
import { debugBooking } from '@server/database/schema';
import { isAdminUserId } from '@server/common/admin-ids';
import { isValidDateStr } from '@shared/booking-window';
import { isDateBookableBySettings, type SystemSettings } from '@shared/system-settings';
import {
  DEBUG_BEFORE_IMAGE_REQUIRED_MESSAGE,
  DEBUG_BOOKING_OUT_OF_WINDOW_MESSAGE,
  DEBUG_LIVE_ROOM_MISMATCH_MESSAGE,
  DEBUG_LIVE_ROOM_REQUIRED_MESSAGE,
  DEBUG_OTHER_NOTE_REQUIRED_MESSAGE,
  DEBUG_NEWBIE_CATEGORY,
  DEBUG_NEWBIE_CATEGORY_DENIED_MESSAGE,
  DEBUG_SLOT_BUMPED_REASON,
  findDebugTechnicianById,
  DEBUG_SLOTS,
  DEBUG_SLOT_TAKEN_MESSAGE,
  debugRestDayMessage,
  hasRequiredOtherNote,
  isDebugSlotStarted,
  isDebugWorkingDay,
  type CreateDebugBookingResponse,
} from '@shared/debug-booking';
import {
  adjudicateDebugSlot,
  isNewbieStreamerOnDate,
  resolveDebugLiveMatch,
} from '@server/common/debug-live-match';
import { claim, type DebugClaimContext, type DebugOccupant } from '@server/common/debug-occupancy';
import { listDebugRoster } from '@server/common/staff-registry';
import {
  buildDebugMatchPreview,
  composeOccupancyPreview,
} from './debug-preview';
import {
  notifyBumpedOccupant,
  notifyDebugBookingCreated,
  notifyDebugTechnicianCreated,
} from './debug-booking-notify';
import { isDebugSlotOpened } from './debug-slot-opening';
import type { DebugBookingService } from './debug-booking.service';
import type { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import type { CreateDebugBookingDto } from '@server/dto/debug-booking.dto';

/**
 * 调试预约的创建流程（六步校验链 + 挤占接线）。
 *
 * 为什么独立成文件：这一段是「能否约、约到谁、要不要挤占」的全部编排，
 * 与看板、待确认、反馈、封禁这些旁路没有共享状态；留在原服务里把写路径顶到了硬上限之上。
 *
 * `assertNotFeedbackHeld` 是服务上已有的判定（底层 `inspectFeedbackHold` 还被反馈面板
 * 与确认路径用），这里只借、不搬。预演直接调模块 `previewDebugMatch`，
 * 与真实提交的撞档判定共用同一份实现。
 */
export interface DebugCreateDeps {
  db: PostgresJsDatabase;
  maintenance: DebugBookingService['maintenance'];
  auditService: DebugBookingService['auditService'];
  outboxService: DebugBookingService['outboxService'];
  openIdResolver: FeishuOpenIdResolver;
  banService: DebugBookingService['banService'];
  /** 反馈挂起守卫（与 `getFeedbackHold` 同一份判定） */
  assertNotFeedbackHeld: (operatorName: string) => Promise<void>;
  settings: SystemSettings;
}
export async function createDebugBooking(
  deps: DebugCreateDeps,
  dto: CreateDebugBookingDto,
  requester: { userId: string; userName: string },
): Promise<CreateDebugBookingResponse> {
  const nickname = dto.streamerNickname.trim();
  // 主体身份**只取登录身份**：请求体不再提供运营名，因此「挂起/封禁查的是谁」不可被调用方指定。
  // 落库归属、审计归属与通知收件人也同源于此（判据：ADR-0003「避免冤罚运营」）。
  const operatorName = requester.userName || '运营';
  const slotIndex = Number(dto.slotIndex);
  // 身份判定：
  // - 管理员：调试资格（主播须有前置直播间预约）豁免，用于测试或特殊场景；
  //   豁免后仍会尽量关联同时段直播预约（用于给调试师显示直播间）。
  // - 只具备调试预约权限的角色（如线上调试组长）：同样豁免资格——他们约的主播
  //   未必在系统里有同时段直播间预约。判据取「能否创建直播/妆造预约」这一能力，
  //   而不是角色名：业务条件就是「只给他开放了调试预约的功能」。
  // - 预演：管理员带 preview=true 时以「普通运营」身份跑完整校验链但不落库。
  //   非管理员携带 preview 一律忽略。
  const requestIsAdmin = isAdminUserId(requester.userId);
  const isPreview = dto.preview === true && requestIsAdmin;

  // 0. 载荷与资源自洽
  // 调试前照片必填：领域文案刻意留在服务层（与「请上传调试后照片」同款），
  // 因为它是运营在创建时提交的调试前基线，缺图会让这条记录永久失去对照价值。
  if (!dto.beforeImage?.trim()) {
    throw new BadRequestException(DEBUG_BEFORE_IMAGE_REQUIRED_MESSAGE);
  }
  if (
    !hasRequiredOtherNote({
      debugTypes: dto.debugTypes,
      debugOtherNote: dto.debugOtherNote,
    })
  ) {
    throw new BadRequestException(DEBUG_OTHER_NOTE_REQUIRED_MESSAGE);
  }
  const roster = listDebugRoster();
  const technician = findDebugTechnicianById(roster, dto.technicianId);
  if (!technician) {
    throw new BadRequestException('无效的调试师');
  }
  const slotName = DEBUG_SLOTS.find((s) => s.index === slotIndex)?.name;
  if (!slotName) {
    throw new BadRequestException('无效的调试档期');
  }
  // 1. 日期格式与预约窗口
  if (!isValidDateStr(dto.bookingDate)) {
    throw new BadRequestException('日期格式应为合法的 YYYY-MM-DD');
  }
  if (!isDateBookableBySettings(dto.bookingDate, deps.settings)) {
    throw new BadRequestException(DEBUG_BOOKING_OUT_OF_WINDOW_MESSAGE);
  }

  // 2. 档期未开始
  if (isDebugSlotStarted(dto.bookingDate, slotIndex)) {
    throw new BadRequestException('该档期已开始，不可预约');
  }

  // 2.5 在岗规则：工作日全员在岗；周末默认休息，只有管理员逐档加开的档位可约。
  // 「加开」是档位级事实，不能只看人——同一个周六，可能只开了第 3 档。
  // 放在窗口/开始时间之后：日期本身不可约时，先告诉用户真正的原因。
  if (!isDebugWorkingDay(dto.bookingDate)) {
    const opened = await isDebugSlotOpened(
      deps.db,
      dto.bookingDate,
      technician.id,
      slotIndex,
    );
    if (!opened) {
      throw new BadRequestException(
        debugRestDayMessage(technician.name, dto.bookingDate),
      );
    }
  }

  // 3. 档期未被暂停
  await deps.maintenance.assertDebugSlotOpen(
    technician.id,
    dto.bookingDate,
    slotIndex,
  );

  // 4. 运营未被反馈挂起
  await deps.assertNotFeedbackHeld(operatorName);

  // 5. 运营未被爽约封禁
  await deps.banService.assertNotBanned(operatorName);

  // 6. 单次查库同时拿到本次调试的候选直播间（带 roomName）与优先快照（ADR-0022/0024）。
  //    候选 = 与档期时段**重叠**的在册直播预约；没有候选也允许提交（留空）。
  const liveMatch = await resolveDebugLiveMatch(deps.db, {
    bookingDate: dto.bookingDate,
    slotIndex,
    sphId: dto.streamerSphId ?? '',
    nickname,
  });
  const candidateBookings = liveMatch.candidates;
  const prioritySnapshot = liveMatch.priority;

  // 直播间必须让调试师知道去哪个房间（ADR-0019）：
  // - 指定了 id → 必须落在候选里（防止前端缓存/并发改时段后关联到错的房间）；
  // - 未指定且只有一条 → 自动关联；
  // - 未指定且多条 → 拒绝，要求运营明确选一条；
  // - 一条都没有 → 留空（线上主播，或当天确实没有直播）。
  const requestedLiveBookingId = dto.liveBookingId?.trim() || '';
  const chosenLiveBooking = requestedLiveBookingId
    ? (candidateBookings.find((b) => b.id === requestedLiveBookingId) ?? null)
    : candidateBookings.length === 1
      ? candidateBookings[0]
      : null;
  if (requestedLiveBookingId && !chosenLiveBooking) {
    throw new BadRequestException(DEBUG_LIVE_ROOM_MISMATCH_MESSAGE);
  }
  if (!chosenLiveBooking && candidateBookings.length > 1) {
    throw new BadRequestException(DEBUG_LIVE_ROOM_REQUIRED_MESSAGE);
  }

  // 6.5 新人判定与人群门禁：isNewbie 记录**客观事实**（当日是否有试播排班），
  //     与所选人群相互独立；只有确为新人才能选「新人主播」。
  const isNewbie = await isNewbieStreamerOnDate(
    deps.db,
    dto.bookingDate,
    nickname,
  );
  if (dto.streamerCategory === DEBUG_NEWBIE_CATEGORY && !isNewbie) {
    throw new BadRequestException(DEBUG_NEWBIE_CATEGORY_DENIED_MESSAGE);
  }

  // 预演：校验链跑完后复用已算好的 liveMatch 报告结论（含撞档裁决），零重复查库、不落库
  if (isPreview) {
    const occupancy = await composeOccupancyPreview(deps.db, {
      incoming: prioritySnapshot,
      technicianId: technician.id,
      bookingDate: dto.bookingDate,
      slotIndex,
    });
    const preview = buildDebugMatchPreview({ match: liveMatch, occupancy });
    return {
      id: '',
      preview: true,
      status: 'confirmed',
      message: `（预演）${preview.message}`,
    };
  }

  // 7. 档期归谁：线下优先，其余先到先得（ADR-0022 决策 3）。
  //    空档位只锁不事务；锁内复查到占用时接缝已开事务，因此「取消占用 + 插入新单」是原子的。
  let bumpedOccupant: DebugOccupant | null = null;
  const writeClaim = async ({
    executor,
    occupants: locked,
    reject,
  }: DebugClaimContext) => {
    const occupant = locked[0] ?? null;
    // 占用方的凭证**实时**算（`is_online_streamer` 只是展示快照，不参与裁决）；
    // 锁内传事务句柄，判定与预览共用同一份裁决实现（凭证只查本库，无外部 IO）。
    const verdict = await adjudicateDebugSlot(
      executor as PostgresJsDatabase,
      { incoming: prioritySnapshot, occupant },
    );
    if (verdict) {
      const { decision, occupant: taken } = verdict;
      if (decision !== 'bump' && decision !== 'take') {
        reject(verdict.message);
      }
      if (decision === 'bump') {
        // 先取消占用方（乐观前置：只在仍为 confirmed 时生效），失败即视为已被抢先
        const cancelled = await executor
          .update(debugBooking)
          .set({
            status: 'cancelled',
            cancelReason: DEBUG_SLOT_BUMPED_REASON,
            updatedAt: new Date(),
            updatedBy: requester.userId,
          })
          .where(
            and(
              eq(debugBooking.id, taken.id),
              eq(debugBooking.status, 'confirmed'),
            ),
          )
          .returning({ id: debugBooking.id });
        if (cancelled.length === 0) reject(DEBUG_SLOT_TAKEN_MESSAGE);
        bumpedOccupant = taken;
      }
    }
    const inserted = await executor
        .insert(debugBooking)
        .values({
          bookingDate: dto.bookingDate,
          technicianId: technician.id,
          technicianName: technician.name,
          slotIndex,
          slotName,
          streamerNickname: nickname,
          streamerSphId: dto.streamerSphId?.trim() || null,
          isNewbie,
          streamerCategory: dto.streamerCategory,
          debugTypes: dto.debugTypes,
          debugOtherNote: dto.debugOtherNote?.trim() || null,
          beforeImage: dto.beforeImage.trim(),
          operatorName,
          status: 'confirmed',
          bookedBy: requester.userId,
          // 数仓形态快照：只用于展示（true=线上 / false=线下 / null=未判定）
          isOnlineStreamer: prioritySnapshot.onlineStreamer,
          // 本次调试对应的直播间：多候选中运营选的那一条；无候选时为空
          linkedLiveBookingId: chosenLiveBooking?.id ?? null,
        })
        .returning({ id: debugBooking.id });

    return inserted[0]?.id ?? '';
  };
  const bookingId = await claim(
    deps.db,
    {
      range: {
        technicianId: technician.id,
        bookingDate: dto.bookingDate,
        slotIndex,
      },
    },
    writeClaim,
  );

  // 被挤占的预约：审计与通知在事务外补发（通知失败不回滚已成立的挤占）
  if (bumpedOccupant) {
    await notifyBumpedOccupant(
      {
        auditService: deps.auditService,
        outboxService: deps.outboxService,
        openIdResolver: deps.openIdResolver,
      },
      {
        occupant: bumpedOccupant,
        actor: requester,
        newcomerOperatorName: operatorName,
      },
    );
  }

  const traceId = `debug_booking_created:${bookingId}`;
  await deps.auditService.record({
    bookingId,
    actorId: requester.userId,
    actorName: requester.userName,
    action: 'booking.create',
    afterState: {
      bookingDate: dto.bookingDate,
      technicianId: technician.id,
      slotIndex,
      streamerNickname: nickname,
      streamerCategory: dto.streamerCategory,
      debugTypes: dto.debugTypes,
      operatorName,
      isNewbie,
      isOnlineStreamer: prioritySnapshot.onlineStreamer,
      linkedLiveBookingId: chosenLiveBooking?.id ?? null,
    },
    traceId,
  });
  await notifyDebugBookingCreated(
    {
      auditService: deps.auditService,
      outboxService: deps.outboxService,
      openIdResolver: deps.openIdResolver,
    },
    {
      bookingId,
      operatorName,
      technicianName: technician.name,
      bookingDate: dto.bookingDate,
      slotName,
      nickname,
      traceId,
    },
  );

  // 直播间名称已在第 6 步 LEFT JOIN live_room 一并取回，直接透传给调试师通知
  const liveRoomName: string | null = chosenLiveBooking?.roomName ?? null;
  await notifyDebugTechnicianCreated(
    {
      auditService: deps.auditService,
      outboxService: deps.outboxService,
      openIdResolver: deps.openIdResolver,
    },
    {
      bookingId,
      technicianId: technician.id,
      technicianName: technician.name,
      bookingDate: dto.bookingDate,
      slotName,
      nickname,
      operatorName,
      liveRoomName,
    },
  );

  return { id: bookingId, status: 'confirmed', message: '预约成功' };
}
