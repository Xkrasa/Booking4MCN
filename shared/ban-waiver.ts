/**
 * 单场违约豁免（#5）与解封记录（#5「留存解除封禁的原因」）的共享契约。
 *
 * 豁免语义：把一场违约考勤记录标记为「已豁免」——该场不计入封禁累计，
 * 但记录本身永久保留（不删行、不改 verdict）；豁免后封禁自动重算：
 * - 妆造（全历史折算分 ≥4 永久封禁）：重算 <4 时既有纠偏机制清除系统自动封禁行；
 * - 直播（自然月阶梯，派生计算）：重算不达标则封禁自然消失。
 *
 * 计分排除在服务端各自的计分查询里实现（妆造 getMakeupBreachScore、
 * 直播 getBannedStreamers 的记录聚合）；本文件只承载跨域共用的请求/响应形状。
 */

export interface AttendanceWaiverRequest {
  /** 待豁免的考勤记录对应的预约 id（一次可提交多场，同属一个主播） */
  bookingIds: string[];
  /** 豁免原因（必填：这是「标明解除原因」的落点） */
  reason: string;
  /** 聊天记录沟通图 URL（选填，非强制） */
  imageUrl?: string;
}

export interface AttendanceWaiverResponse {
  success: boolean;
  message: string;
  /** 本次实际豁免的场次数 */
  waivedCount: number;
  /** 豁免后该主播的封禁是否已自动解除（重算后不达阈值） */
  banLifted: boolean;
}

/** 解封与豁免记录（整 ban_lift_record 的整人解封 + 两域考勤行上的单场豁免） */
export interface BanLiftRecordItem {
  /** 记录标识：ban_lift_record.id 或 `<bookingId>` 派生 */
  id: string;
  domain: 'live' | 'makeup';
  /** unban = 整人解封；waive = 单场豁免 */
  kind: 'unban' | 'waive';
  nickname: string;
  sphId: string;
  /** 解除/豁免范围的展示标签（折算分 N / YYYY-MM 月阶梯 N 天 / 场次日期 + 档期） */
  scopeLabel: string;
  /** 解除/豁免原因 */
  reason: string;
  /** 聊天记录图（仅单场豁免可能有） */
  imageUrl?: string | null;
  /** 操作人姓名 */
  operatorName: string;
  createdAt: string;
}

export interface BanLiftRecordListResponse {
  items: BanLiftRecordItem[];
}
