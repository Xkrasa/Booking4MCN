import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { isValidDateStr } from '@shared/booking-window';
import {
  DEBUG_SLOT_MINUTES,
  DEBUG_PRIORITY_WINDOW_MINUTES,
  type DebugMatchOccupancyPreview,
  type DebugMatchPreviewResponse,
} from '@shared/debug-booking';
import {
  adjudicateDebugSlot,
  resolveDebugLiveMatch,
  type DebugLiveMatchResult,
  type StreamerPrioritySnapshot,
} from '@server/common/debug-live-match';
import { occupants } from '@server/common/debug-occupancy';

/** 查询某调试师某档期当下占用方并给出预览裁决结论 */
export async function composeOccupancyPreview(
  db: PostgresJsDatabase,
  input: {
    incoming: StreamerPrioritySnapshot;
    technicianId: string;
    bookingDate: string;
    slotIndex: number;
  },
): Promise<DebugMatchOccupancyPreview | null> {
  const technicianId = input.technicianId.trim();
  if (!technicianId) return null;
  const [candidateOccupant] = await occupants(db, {
    technicianId,
    bookingDate: input.bookingDate,
    slotIndex: input.slotIndex,
  });
  const verdict = await adjudicateDebugSlot(db, {
    incoming: input.incoming,
    occupant: candidateOccupant ?? null,
  });
  if (!verdict) return null;
  return {
    streamerNickname: verdict.occupant.streamerNickname,
    operatorName: verdict.occupant.operatorName,
    occupantOffline: verdict.occupantSnapshot.offline,
    decision: verdict.decision === 'bump' ? 'bump' : 'blocked',
    // 与创建路径同一句话：预览说什么，提交时就报什么
    message: verdict.message,
  };
}

/** 纯拼装匹配预览响应（`previewDebugMatch` 与 `createDebugBooking(preview)` 共用，零重复查库） */
export function buildDebugMatchPreview(input: {
  match: DebugLiveMatchResult;
  occupancy: DebugMatchOccupancyPreview | null;
}): DebugMatchPreviewResponse {
  const { match, occupancy } = input;
  const { candidates, priority } = match;
  const parts = [
    candidates.length > 0
      ? `已匹配 ${candidates.length} 条同时段直播间预约`
      : '没有同时段直播间预约，可按线上调试提交',
    priority.onlineStreamer
      ? '该主播为线上主播（系统内无临近直播预约）'
      : priority.offline
        ? '该主播为线下主播（线下优先）'
        : `有直播预约但距档期超过 ${DEBUG_PRIORITY_WINDOW_MINUTES} 分钟（不享受线下优先）`,
  ];
  if (occupancy) parts.push(occupancy.message);

  return {
    candidates,
    onlineStreamer: priority.onlineStreamer,
    distanceMinutes: priority.distanceMinutes,
    offline: priority.offline,
    occupancy,
    message: parts.join('；'),
    // 兼容旧前端（该字段在 07 后移除）
    eligible: true,
    liveBookingId: candidates[0]?.id ?? null,
  };
}

/**
 * 匹配预览（线下凭证 ADR-0024 / 裁决表 ADR-0022 决策 3）：
 * 提交前回答「候选几个直播间、主播是不是线上、撞档会怎样」。
 *
 * 与创建路径共用 `resolveDebugLiveMatch` 与 `adjudicateDebugSlot`，
 * 保证「预览说能挤占」与「提交时真能挤占」同源，且单次请求只查 1 次 `live_booking`。
 */
export async function previewDebugMatch(
  deps: {
    db: PostgresJsDatabase;
  },
  input: {
    bookingDate: string;
    slotIndex: string | number;
    sphId?: string;
    nickname?: string;
    /** 选填：带上调试师才能预告撞档裁决（未选时只回答匹配部分） */
    technicianId?: string;
  },
): Promise<DebugMatchPreviewResponse> {
  const slotIndex = Number(input.slotIndex);
  if (!Number.isInteger(slotIndex) || !DEBUG_SLOT_MINUTES[slotIndex]) {
    throw new BadRequestException('无效的调试档期');
  }
  if (!isValidDateStr(input.bookingDate ?? '')) {
    throw new BadRequestException('日期格式无效（应为 YYYY-MM-DD）');
  }

  const match = await resolveDebugLiveMatch(deps.db, {
    bookingDate: input.bookingDate,
    slotIndex,
    sphId: input.sphId ?? '',
    nickname: input.nickname ?? '',
  });
  const technicianId = (input.technicianId ?? '').trim();
  const occupancy = technicianId
    ? await composeOccupancyPreview(deps.db, {
        incoming: match.priority,
        technicianId,
        bookingDate: input.bookingDate,
        slotIndex,
      })
    : null;

  return buildDebugMatchPreview({ match, occupancy });
}
