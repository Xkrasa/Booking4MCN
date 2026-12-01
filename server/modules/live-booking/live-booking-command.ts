import type { BookingType, LiveBookingStatus } from '@shared/api.interface';

/**
 * 直播预约的**落库构造接缝**。
 *
 * 存在理由：同一条 `live_booking` 有四个物理插入点（普通创建、评分置换、联动创建、
 * 管理员强制创建）。此前它们各自拼 values，规则随之漂移——最典型的是置换分支直接写
 * 请求体的 `operatorName`，绕过了「普通运营强制取登录身份」的冒名防护。
 *
 * 本模块只负责"值怎么算"，**不负责流程**：待审批判定、置换仲裁、加锁、联动妆造事务
 * 都留在各流程；`status` 也由流程传入，不在这里猜。
 *
 * 两处需要小心：
 * 1. `warehouseSphId` 与 `streamerSphId` 必须分开——数仓不认识 `NEW_STREAMER` / `TRIAL`
 *    / `SPH_ADMIN` 这些占位值，查询要用调用方原始输入；
 * 2. 运营名的取值规则只有一条：**管理员补录可指定，其余一律取登录身份**。这条规则
 *    写在这里，就不必在每个分支重复一遍（也不必依赖后来者记得重复）。
 */

export interface NormalizeLiveBookingInput {
  roomId: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId?: string | null;
  /** 请求体里的运营名：只有 canSpecifyOperator 为真时才可能被采用 */
  operatorName?: string | null;
  bookingType: BookingType;
}

export interface NormalizeLiveBookingContext {
  /** 是否允许使用请求体里的运营名（仅管理员补录/强制创建为真） */
  canSpecifyOperator: boolean;
  /** 登录用户名；普通运营的归属就是它 */
  actorName: string;
  /** 运营名全空时的兜底（普通创建为「运营」，强制创建为「管理员」） */
  operatorFallback: string;
  /** 缺 SphID 时落库的占位值；缺省按预约类型取 TRIAL / NEW_STREAMER */
  fallbackSphId?: string;
}

export interface NormalizedLiveBookingCommand {
  roomId: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  /** 落库用：占位值已写实，且必不为空（列是 NOT NULL） */
  streamerSphId: string;
  /** 数仓查询用：调用方原始输入，可能为空 */
  warehouseSphId: string;
  operatorName: string;
  bookingType: BookingType;
}

export function normalizeLiveBookingCommand(
  input: NormalizeLiveBookingInput,
  context: NormalizeLiveBookingContext,
): NormalizedLiveBookingCommand {
  const warehouseSphId = (input.streamerSphId ?? '').trim();
  const fallbackSphId =
    context.fallbackSphId ?? (input.bookingType === 'trial' ? 'TRIAL' : 'NEW_STREAMER');
  const requestedOperator = context.canSpecifyOperator ? (input.operatorName ?? '').trim() : '';
  const actorName = context.actorName.trim();

  return {
    roomId: input.roomId,
    bookingDate: input.bookingDate,
    startHour: input.startHour,
    endHour: input.endHour,
    streamerNickname: input.streamerNickname.trim(),
    streamerSphId: warehouseSphId || fallbackSphId,
    warehouseSphId,
    operatorName: requestedOperator || actorName || context.operatorFallback,
    bookingType: input.bookingType,
  };
}

/** 各插入点共用的 values 构造器；`status` 由流程决定 */
export function liveBookingInsertValues(
  command: NormalizedLiveBookingCommand,
  status: LiveBookingStatus,
  bookedBy: string | null,
) {
  return {
    roomId: command.roomId,
    bookingDate: command.bookingDate,
    startHour: command.startHour,
    endHour: command.endHour,
    streamerNickname: command.streamerNickname,
    streamerSphId: command.streamerSphId,
    operatorName: command.operatorName,
    status,
    bookingType: command.bookingType,
    bookedBy,
  };
}
