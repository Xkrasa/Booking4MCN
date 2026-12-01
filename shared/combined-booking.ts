import type { BookingType, LiveBookingStatus } from '@shared/api.interface';

/**
 * 直播 + 妆造原子联动预约：单一事务同时写入 live_booking 与 makeup_booking，
 * 任一失败整体回滚，消除「直播间约成功、推荐档位却被抢走」的中间态。
 *
 * 约束（业务语义）：
 * - 仅支持单日期、单时段、时长 1~6 小时（>6h 走管理员审批流，不与妆造联动）；
 * - 联动流程不做评分抢占：时段或档位被占直接报错，抢占/置换请单独预约；
 * - 直播预约取消时，联动创建的妆造预约级联取消；
 * - 周五高分置换只作用于直播预约，联动妆造保留（运营可按需手动取消）。
 */
export interface CreateCombinedBookingBody {
  roomId: string;
  bookingDate: string; // YYYY-MM-DD
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId?: string;
  operatorName?: string;
  bookingType: BookingType;
  /** 是否连带预约妆造档位 */
  needMakeup: boolean;
  makeupConfig?: {
    makeupRoomId: string;
    /** 档位序号 1-5 */
    slotIndex: number;
    artistName: string;
  };
}

export interface CreateCombinedBookingResponse {
  liveStatus: LiveBookingStatus;
  /** 连带妆造预约状态（未连带时为 null） */
  makeupStatus: 'confirmed' | null;
  liveBookingId: string;
  makeupBookingId?: string;
  message: string;
}

/**
 * 联动妆造的适用性判定（前后端共用）：
 * - debug（灯光调试彩排）无需妆造；
 * - 批量（多日期）/ 多时段无法确定妆造档位，不支持联动；
 * - 时长必须为 2~6 小时（>6h 走审批流）。
 */
export function canPairMakeupWithLive(input: {
  bookingType: BookingType;
  dateCount: number;
  intervalCount: number;
  durationHours: number;
}): { ok: boolean; reason?: string } {
  if (input.bookingType === 'debug') {
    return { ok: false, reason: '灯光调试彩排无需联动妆造' };
  }
  if (input.dateCount !== 1) {
    return { ok: false, reason: '批量（多日期）预约暂不支持联动妆造，可提交后到妆造页单独预约' };
  }
  if (input.intervalCount !== 1) {
    return { ok: false, reason: '多时段预约暂不支持联动妆造，可提交后到妆造页单独预约' };
  }
  if (input.durationHours < 1) {
    return { ok: false, reason: '预约时段至少需要 1 小时' };
  }
  if (input.durationHours > 6) {
    return { ok: false, reason: '超长时段（>6 小时）需管理员审批，请单独预约直播间' };
  }
  return { ok: true };
}
