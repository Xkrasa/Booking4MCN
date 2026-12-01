import { Logger } from '@nestjs/common';
import type { DebugOccupant } from '@server/common/debug-occupancy';
import { resolveOperatorOpenId } from '@server/common/operator-notify';
import { ADMIN_NOTIFY_OPEN_IDS } from '@server/common/admin-ids';
import type { AuditService } from '@server/modules/audit/audit.service';
import type { OutboxService } from '@server/modules/notification/outbox.service';
import { resolveDebugTechnicianStaff } from '@server/common/staff-registry';
import type { FeishuOpenIdResolver } from '@server/modules/notification/feishu-open-id-resolver';
import {
  DEBUG_SLOT_BUMPED_REASON,
  getDebugSlotName,
} from '@shared/debug-booking';

/**
 * 调试域的对外通知（ADR-0022 决策 4）。
 *
 * 为什么外移：这三段都只在**事务之外**执行（通知若放进事务，回滚后消息可能已经发出，
 * 反而制造不一致），却原来是服务类里的私有方法，让一个装着创建/取消/确认/看板的
 * 大文件继续变胖。抽成普通函数、deps 显式传入，与 `debug-booking-invalidation` 同形。
 *
 * 共同纪律：
 * - 找不到收件人时**不能沉默**——挤占已经把别人的预约取消了，没有第二条信号告诉他；
 * - 通知失败不回滚业务（业务已落库，消息可由重放补上），但要留 error 级痕迹。
 */
export interface DebugNotifyDeps {
  auditService: AuditService;
  outboxService: OutboxService;
  openIdResolver: FeishuOpenIdResolver;
}

const logger = new Logger('DebugBookingNotify');

/** 预约成功通知（出箱 + 幂等键，经飞书 OpenAPI 文本通道发给预约运营） */
export async function notifyDebugBookingCreated(
  deps: DebugNotifyDeps,
  input: {
    bookingId: string;
    operatorName: string;
    technicianName: string;
    bookingDate: string;
    slotName: string;
    nickname: string;
    traceId: string;
  },
): Promise<void> {
  const openId = resolveOperatorOpenId(input.operatorName);
  if (!openId) {
    logger.warn(
      `[调试预约] 运营 ${input.operatorName} 未配置 open_id，预约成功通知已跳过`,
    );
    return;
  }
  const text = [
    '直播间效果调试预约已确认：',
    `日期：${input.bookingDate}`,
    `档期：${input.slotName}（${input.technicianName}）`,
    `主播：${input.nickname}`,
    '请准时到场。',
  ].join('\n');

  await deps.outboxService.enqueueText([openId], text, {
    idempotencyKey: input.traceId,
    relatedBookingId: input.bookingId,
  });
}

/**
 * 被挤占的预约善后（ADR-0022 决策 4）：审计 + 通知对方运营。
 *
 * 通知失败也不影响已成立的挤占（挤占已落库，消息可由重放补上）。
 */
export async function notifyBumpedOccupant(
  deps: DebugNotifyDeps,
  input: {
    occupant: DebugOccupant;
    actor: { userId: string; userName: string };
    newcomerOperatorName: string;
  },
): Promise<void> {
  const occupant = input.occupant;
  await deps.auditService.record({
    bookingId: occupant.id,
    actorId: input.actor.userId,
    actorName: input.actor.userName,
    action: 'booking.cancel',
    beforeState: { status: 'confirmed' },
    afterState: { status: 'cancelled', bumped: true },
    reason: DEBUG_SLOT_BUMPED_REASON,
    traceId: `debug_booking_bumped:${occupant.id}`,
  });

  await notifyDebugTechnicianCancelled(deps, {
    bookingId: occupant.id,
    technicianId: occupant.technicianId,
    bookingDate: occupant.bookingDate,
    slotIndex: occupant.slotIndex,
    nickname: occupant.streamerNickname,
    actorName: input.newcomerOperatorName,
    reason: DEBUG_SLOT_BUMPED_REASON,
    kind: 'bumped',
  });

  try {
    const openId = resolveOperatorOpenId(occupant.operatorName);
    if (!openId) {
      // 预约已经取消了，通知却发不出去 = **静默丢失**：运营到场才发现档期没了。
      // 挤占本身照旧成立（不为一个配置缺口去惩罚线下主播），但必须有人知道：
      // error 级让它进每日错误日报，同时向管理员出箱一条人工兜底消息。
      logger.error(
        `[调试档期挤占] 运营 ${occupant.operatorName} 未配置 open_id，已取消其预约但未能通知：` +
          `${occupant.bookingDate} 第${occupant.slotIndex}档 ${occupant.streamerNickname}` +
          `（被挤占单 ${occupant.id}）`,
      );
      await notifyAdminsUnreachableBump(deps, occupant, input.newcomerOperatorName);
      return;
    }
    const text = [
      '您有一条调试预约已被线下主播优先占用：',
      `日期：${occupant.bookingDate}`,
      `档期：第${occupant.slotIndex}档`,
      `主播：${occupant.streamerNickname}`,
      `操作人：${input.newcomerOperatorName}`,
      '该预约不计违约、不计爽约；如仍需调试，请另选档期重新预约。',
    ].join('\n');
    await deps.outboxService.enqueueText([openId], text, {
      idempotencyKey: `debug_booking_bumped:${occupant.id}`,
      relatedBookingId: occupant.id,
    });
  } catch (error) {
    logger.error('[调试档期挤占] 通知发送失败', error as Error);
  }
}

/**
 * 「挤占已执行、但被挤占方的运营没有可达通道」时的人工兜底。
 *
 * 只在 `resolveOperatorOpenId` 查不到收件人时调用。运营名来自数仓或手填，
 * 与 `OPERATOR_OPEN_ID_MAP` 不同步时就会走到这里——**不能沉默**。
 *
 * 幂等键按「被挤占单 + 收件角色」区分：与发给运营的那条互不覆盖，重放也不会重复打扰。
 */
/**
 * 调试师通知的统一投递：名册 open_id 优先，缺失时落 error 日志并向管理员出箱人工兜底。
 *
 * 单独抽出来，是因为「新建」「取消」「挤占」三条消息都必须遵守同一条纪律：
 * 配置缺口不能变成静默丢失。兜底消息带前缀，管理员一眼知道该转告谁。
 */
async function enqueueTechnicianText(
  deps: DebugNotifyDeps,
  input: {
    technicianId: string;
    technicianName?: string;
    bookingId: string;
    idempotencyKey: string;
    lines: string[];
  },
): Promise<void> {
  const staff = resolveDebugTechnicianStaff(input.technicianId);
  const technicianName =
    staff?.name || input.technicianName || input.technicianId;
  const resolved = await deps.openIdResolver.resolveStaffOpenId({
    name: technicianName,
    userId: staff?.userId ?? '',
    openId: staff?.openId ?? null,
  });
  const openId = resolved.openId?.trim();
  const body = input.lines.join('\n');

  if (openId) {
    const res = await deps.outboxService.enqueueText([openId], body, {
      idempotencyKey: input.idempotencyKey,
      relatedBookingId: input.bookingId,
    });
    if (!res.inserted && res.error) {
      const reason =
        res.error instanceof Error ? res.error.message : String(res.error);
      logger.error(
        `[调试通知] 调试师 ${technicianName} 入队失败（${input.idempotencyKey}）：${reason}`,
      );
    }
    return;
  }

  logger.error(
    `[调试通知] 调试师 ${technicianName}（${input.technicianId}）未配置飞书 open_id，` +
      `消息转管理员兜底（${input.idempotencyKey}）`,
  );
  if (ADMIN_NOTIFY_OPEN_IDS.length === 0) return;
  await deps.outboxService.enqueueText(
    ADMIN_NOTIFY_OPEN_IDS,
    [
      `调试师 ${technicianName} 未配置飞书通知 open_id，请人工转告：`,
      body,
    ].join('\n'),
    {
      idempotencyKey: `${input.idempotencyKey}:admin`,
      relatedBookingId: input.bookingId,
    },
  );
}

/** 新调试预约 → 通知该档期的调试师（含直播间，避免到场后找不到房间） */
export async function notifyDebugTechnicianCreated(
  deps: DebugNotifyDeps,
  input: {
    bookingId: string;
    technicianId: string;
    technicianName: string;
    bookingDate: string;
    slotName: string;
    nickname: string;
    operatorName: string;
    liveRoomName: string | null;
  },
): Promise<void> {
  await enqueueTechnicianText(deps, {
    technicianId: input.technicianId,
    technicianName: input.technicianName,
    bookingId: input.bookingId,
    idempotencyKey: `debug_booking_created_technician:${input.bookingId}`,
    lines: [
      '您有新的调试预约：',
      `日期：${input.bookingDate}`,
      `档期：${input.slotName}`,
      `主播：${input.nickname}`,
      `运营：${input.operatorName}`,
      input.liveRoomName
        ? `直播间：${input.liveRoomName}`
        : '直播间：线上调试 / 未关联直播间',
      '请提前 15 分钟到场准备；档期开始后可在「调试预约 → 我的调试任务」提交到场确认。',
    ],
  });
}

/** 预约被取消 / 被挤占 → 通知该档期的调试师「无需到场」 */
export async function notifyDebugTechnicianCancelled(
  deps: DebugNotifyDeps,
  input: {
    bookingId: string;
    technicianId: string;
    technicianName?: string;
    bookingDate: string;
    slotIndex: number;
    nickname: string;
    actorName: string;
    reason: string;
    kind: 'cancelled' | 'bumped';
  },
): Promise<void> {
  const title =
    input.kind === 'bumped'
      ? '您有一条调试预约已被线下主播优先占用：'
      : '您有一条调试预约已取消：';
  await enqueueTechnicianText(deps, {
    technicianId: input.technicianId,
    technicianName: input.technicianName,
    bookingId: input.bookingId,
    idempotencyKey:
      input.kind === 'bumped'
        ? `debug_booking_bumped_technician:${input.bookingId}`
        : `debug_booking_cancelled_technician:${input.bookingId}`,
    lines: [
      title,
      `日期：${input.bookingDate}`,
      `档期：${getDebugSlotName(input.slotIndex)}`,
      `主播：${input.nickname}`,
      `操作人：${input.actorName}`,
      `原因：${input.reason}`,
      '该档期无需到场；如仍需调试，请等待运营重新预约。',
    ],
  });
}

async function notifyAdminsUnreachableBump(
  deps: DebugNotifyDeps,
  occupant: DebugOccupant,
  newcomerOperatorName: string,
): Promise<void> {
  if (ADMIN_NOTIFY_OPEN_IDS.length === 0) return;
  const text = [
    '调试档期已被线下主播优先占用，但没能通知到被挤占方的运营，请人工告知：',
    `日期：${occupant.bookingDate}`,
    `档期：第${occupant.slotIndex}档`,
    `主播：${occupant.streamerNickname}`,
    `运营：${occupant.operatorName}（未配置 open_id）`,
    `操作人：${newcomerOperatorName}`,
    `被挤占单：${occupant.id}`,
    '该预约已取消且不计违约；如运营仍需调试，请协助重新预约。',
  ].join('\n');
  await deps.outboxService.enqueueText(ADMIN_NOTIFY_OPEN_IDS, text, {
    idempotencyKey: `debug_booking_bumped:${occupant.id}:admin`,
    relatedBookingId: occupant.id,
  });
}
