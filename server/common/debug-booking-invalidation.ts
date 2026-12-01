import { Logger } from '@nestjs/common';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { PostgresJsDatabase } from '@server/platform';
import { debugBooking } from '@server/database/schema';
import { DEBUG_AUTO_RELEASE_REASON, isDebugSlotStarted } from '@shared/debug-booking';
import { isPlaceholderSphId } from '@shared/live-booking';
import { isValidDateStr } from '@shared/booking-window';
import type { AuditService } from '@server/modules/audit/audit.service';
import type { OutboxService } from '@server/modules/notification/outbox.service';
import { findOverlappingLiveBooking } from './debug-live-match';
import { resolveOperatorOpenId } from './operator-notify';
import { streamerMatchCondition } from './streamer-match';

/**
 * 直播间预约失效后的**通报层**（ADR-0022 决策 5）。
 *
 * 旧行为（ADR-0005，已废弃）：直播预约失效 → 重新评估 → 资格不成立就**自动取消**调试预约。
 * 现在：调试师也承接线上主播，主播当天没有直播并不等于不需要调试，所以
 * **不再取消**、也**不改写 `linked_live_booking_id`**（那列是「这条调试原本为何存在」的
 * 追溯事实）。这条函数只做一件事：把「房间失效了」告诉运营，让调试师改走线上/等房间。
 *
 * 仍然保留的判定条件：已开始的档期不碰（已进入履约），已有履约判定的不碰（别污染历史），
 * 且只有「该主播在该档期时段内已经没有任何在册直播预约」才通报。
 *
 * 为什么是普通函数而不是注入 `DebugBookingService`：调用方是直播预约与管理员排班两个服务，
 * 注入会改动它们的构造签名；这里所需的依赖只有 db / outbox 两件（audit 供离册释放复用）。
 */
const logger = new Logger('DebugBookingInvalidation');

export interface DebugReleaseDeps {
  db: PostgresJsDatabase;
  auditService: AuditService;
  outboxService: OutboxService;
}

export interface DebugReleaseInput {
  /** 受影响主播的昵称（仅昵称的历史记录也需匹配） */
  nickname?: string | null;
  /** 受影响主播的 SPH ID；占位值（新人试播）会被归零，只按昵称匹配 */
  sphId?: string | null;
  /**
   * 需要重评估的调试预约日期。跨午夜场景下直播预约可能落在调试档期的**前一天**，
   * 因此调用方应传入含前后一天的日期集合（`getSurroundingDates`）。
   */
  affectedDates: string[];
  /** 触发原因（写入取消原因与通知文案，用于区分是取消、置换还是改时段） */
  reason: string;
  actor?: { userId: string; userName?: string };
}

export interface InvalidatedDebugBooking {
  id: string;
  bookingDate: string;
  slotName: string;
  streamerNickname: string;
  operatorName: string;
}

/**
 * 重新评估直播间失效受影响的调试预约，并**只通报**受影响运营。
 *
 * 不改状态、不改写 `linked_live_booking_id`：房间失效不等于这场调试不需要了（ADR-0022 决策 5）。
 * 档期已开始或有履约判定的不碰；仍有另一条在册直播预约的也不通报。
 *
 * 为什么是普通函数而不是注入 `DebugBookingService`：调用方是直播预约与管理员排班两个服务，
 * 注入会改动它们的构造签名；这里所需的依赖只有 db / outbox 两件（audit 供离册释放复用）。
 */
export async function notifyInvalidatedDebugBookings(
  deps: DebugReleaseDeps,
  input: DebugReleaseInput,
): Promise<InvalidatedDebugBooking[]> {
  const nickname = (input.nickname ?? '').trim();
  const sphId = isPlaceholderSphId(input.sphId)
    ? ''
    : (input.sphId ?? '').trim();
  const dates = (input.affectedDates ?? []).filter((date) =>
    isValidDateStr(date ?? ''),
  );
  if ((!nickname && !sphId) || dates.length === 0) return [];

  const candidates = await deps.db
    .select({
      id: debugBooking.id,
      bookingDate: debugBooking.bookingDate,
      slotIndex: debugBooking.slotIndex,
      slotName: debugBooking.slotName,
      streamerNickname: debugBooking.streamerNickname,
      operatorName: debugBooking.operatorName,
    })
    .from(debugBooking)
    .where(
      and(
        inArray(debugBooking.bookingDate, dates),
        eq(debugBooking.status, 'confirmed'),
        // 已有履约判定的不碰
        isNull(debugBooking.verdict),
        streamerMatchCondition(
          'streamer_sph_id',
          'streamer_nickname',
          sphId,
          nickname,
        ),
      ),
    );

  const invalidated: InvalidatedDebugBooking[] = [];

  for (const row of candidates) {
    // 已开始的档期不释放：它已进入履约过程，公平性由调试确认的兜底层保证
    if (isDebugSlotStarted(row.bookingDate, row.slotIndex)) continue;

    // 重评估：该主播在该档期时段内是否**仍有**在册直播预约
    const stillEligible = await findOverlappingLiveBooking(deps.db, {
      bookingDate: row.bookingDate,
      slotIndex: row.slotIndex,
      sphId,
      nickname: row.streamerNickname || nickname,
    });
    if (stillEligible) continue;

    // 不改状态、不改写关联：只把「房间失效了」告诉运营（ADR-0022 决策 5）。
    invalidated.push({
      id: row.id,
      bookingDate: row.bookingDate,
      slotName: row.slotName,
      streamerNickname: row.streamerNickname,
      operatorName: row.operatorName,
    });

    logger.warn(
      `[调试预约直播间失效] ${row.bookingDate} ${row.slotName}（${row.streamerNickname} / ${row.operatorName}）：${input.reason}`
    );

    await enqueueLiveInvalidatedNotice(deps, {
      id: row.id,
      bookingDate: row.bookingDate,
      slotName: row.slotName,
      streamerNickname: row.streamerNickname,
      operatorName: row.operatorName,
      reason: input.reason,
    });
  }

  return invalidated;
}

/**
 * 调试师**离册**（停用其 `debug_technician` 角色，或停用这个人）时，释放其名下未来的预约。
 *
 * 为什么必须做：预约窗口是「本周随时可约、下周本周五 16:00 开放」。一名调试师在离职日 D 停用时，
 * D-7 的那个周五就已经有人能约到 D+3 的档期——那条预约落在他的在岗期之后。停用后他的档期不再
 * 生成、档期板上也不再出现他那一行（除非该日确有预约），于是那条预约会变成**看不见的孤儿**：
 * 运营按约到现场，没人调试，而管理员在唯一的清理入口里找不到它。
 *
 * 复用与资格释放**同一条**通路（同一个取消原因前缀、同一套审计与通知、同一个按预约维度的幂等键），
 * 而不是新写一份「释放」：两条实现迟早会漂移。
 *
 * 与资格释放的差别只有筛选条件——这里按**调试师**筛，不按主播；并且不做「资格是否仍成立」的
 * 重评估（人都不在了，资格成立与否都不改变结论）。
 */
export interface ReleaseByTechnicianInput {
  /** 调试师的域内标识（`debug_booking.technician_id`） */
  technicianId: string;
  /** 触发原因（写入取消原因与通知文案），如「调试师已离册」 */
  reason: string;
  actor?: { userId: string; userName?: string };
  /** 注入「现在」，便于用例固定时钟 */
  nowMs?: number;
}

export async function releaseDebugBookingsOfTechnician(
  deps: DebugReleaseDeps,
  input: ReleaseByTechnicianInput,
): Promise<InvalidatedDebugBooking[]> {
  const technicianId = (input.technicianId ?? '').trim();
  if (!technicianId) return [];

  const candidates = await deps.db
    .select({
      id: debugBooking.id,
      bookingDate: debugBooking.bookingDate,
      slotIndex: debugBooking.slotIndex,
      slotName: debugBooking.slotName,
      streamerNickname: debugBooking.streamerNickname,
      operatorName: debugBooking.operatorName,
    })
    .from(debugBooking)
    .where(
      and(
        eq(debugBooking.technicianId, technicianId),
        eq(debugBooking.status, 'confirmed'),
        // 已有履约判定的不碰（历史事实不改写）
        isNull(debugBooking.verdict),
      ),
    );

  const released: InvalidatedDebugBooking[] = [];

  for (const row of candidates) {
    // 已开始的档期不释放：它已进入履约过程，由调试确认的兜底层负责免责
    if (isDebugSlotStarted(row.bookingDate, row.slotIndex, input.nowMs)) continue;

    const cancelReason = `${DEBUG_AUTO_RELEASE_REASON}（${input.reason}）`;
    const updated = await deps.db
      .update(debugBooking)
      .set({
        status: 'cancelled',
        cancelReason,
        updatedAt: new Date(),
        updatedBy: input.actor?.userId ?? 'system',
      })
      .where(
        and(
          eq(debugBooking.id, row.id),
          eq(debugBooking.status, 'confirmed'),
          isNull(debugBooking.verdict),
        ),
      )
      .returning({ id: debugBooking.id });

    // 并发下已被抢先处理（取消或已确认），跳过
    if (updated.length === 0) continue;

    released.push({
      id: row.id,
      bookingDate: row.bookingDate,
      slotName: row.slotName,
      streamerNickname: row.streamerNickname,
      operatorName: row.operatorName,
    });

    logger.warn(
      `[调试预约自动释放] ${row.bookingDate} ${row.slotName}（${row.streamerNickname} / ${row.operatorName}）：${input.reason}`,
    );

    await deps.auditService.record({
      bookingId: row.id,
      actorId: input.actor?.userId ?? 'system',
      actorName: input.actor?.userName,
      action: 'booking.cancel',
      beforeState: { status: 'confirmed' },
      afterState: { status: 'cancelled', autoReleased: true, reason: 'technician_off_roster' },
      reason: cancelReason,
    });

    await enqueueTechnicianReleaseNotice(deps, {
      id: row.id,
      bookingDate: row.bookingDate,
      slotName: row.slotName,
      streamerNickname: row.streamerNickname,
      operatorName: row.operatorName,
      reason: input.reason,
    });
  }

  return released;
}

/**
 * 直播预约失效后的通报（ADR-0022：调试预约仍有效，不取消）。
 * 幂等键按预约维度固定，重复触发不会重复打扰。
 */
async function enqueueLiveInvalidatedNotice(
  deps: DebugReleaseDeps,
  item: {
    id: string;
    bookingDate: string;
    slotName: string;
    streamerNickname: string;
    operatorName: string;
    reason: string;
  },
): Promise<void> {
  try {
    const openId = resolveOperatorOpenId(item.operatorName);
    if (!openId) {
      logger.warn(
        `[调试预约直播间失效] 运营 ${item.operatorName} 未配置 open_id，通知已跳过`,
      );
      return;
    }

    const text = [
      '您有一条调试预约的关联直播间已失效：',
      `日期：${item.bookingDate}`,
      `档期：${item.slotName}`,
      `主播：${item.streamerNickname}`,
      `原因：${item.reason}`,
      '本场调试仍有效，将转为线上调试或等房间确定；如不再需要请自行取消。',
    ].join('\n');

    await deps.outboxService.enqueueText([openId], text, {
      idempotencyKey: `debug_booking_live_invalidated:${item.id}`,
      relatedBookingId: item.id,
    });
  } catch (error) {
    // 通知失败不得影响预约本身（预约未被改动，消息可由重放补上）
    logger.error('[调试预约直播间失效] 通知发送失败', error as Error);
  }
}

/**
 * 调试师离册/停用导致的自动取消通知（预约已置为 cancelled，提醒运营改约其他调试师）。
 * 与直播失效通报使用独立文案与独立幂等键，避免文案矛盾或互相吞并。
 */
async function enqueueTechnicianReleaseNotice(
  deps: DebugReleaseDeps,
  item: {
    id: string;
    bookingDate: string;
    slotName: string;
    streamerNickname: string;
    operatorName: string;
    reason: string;
  },
): Promise<void> {
  try {
    const openId = resolveOperatorOpenId(item.operatorName);
    if (!openId) {
      logger.warn(
        `[调试预约自动释放] 运营 ${item.operatorName} 未配置 open_id，通知已跳过`,
      );
      return;
    }

    const text = [
      '您有一条调试预约因调试师变动已自动取消：',
      `日期：${item.bookingDate}`,
      `档期：${item.slotName}`,
      `主播：${item.streamerNickname}`,
      `原因：${item.reason}`,
      '请重新预约其他调试师的档期。',
    ].join('\n');

    await deps.outboxService.enqueueText([openId], text, {
      idempotencyKey: `debug_booking_technician_released:${item.id}`,
      relatedBookingId: item.id,
    });
  } catch (error) {
    logger.error('[调试预约自动释放] 通知发送失败', error as Error);
  }
}
