import type { WarehouseSyncDatasetInfo } from '@shared/streamer-score';
import type { MaintenanceBlock } from '@shared/room-maintenance';

export type StreamerStatusVerdict = 'normal' | 'late' | 'breach';

export interface ScheduleCell {
  roomId: string;
  bookingId: string | null;
  streamerNickname: string | null;
  /** 预约运营姓名（卡片展示用） */
  operatorName: string | null;
  /** 运营所属小组（来自数仓 group_department_name） */
  operatorGroup?: string | null;
  /** 组长姓名（由组名匹配组长名单推导） */
  groupLeader?: string | null;
  compositeScore: number | null;
  monthlyRevenue: number | null;
  status: string | null;
  /** 该小时格是否被管理员关闭（不可预约） */
  closed?: boolean;
  associatedStreamer?: string | null;
  /** 预约分类：streamer | trial | debug（直播/妆造通用，卡片类型徽标用） */
  bookingType?: string | null;
  /** 妆造效果图 URL（妆造师填写） */
  makeupEffectImage?: string | null;
  /** 上镜效果图 URL（运营填写） */
  onscreenImage?: string | null;
  /** 妆造考勤状态：on_time | late | absent */
  attendanceStatus?: string | null;
  /** 妆造反馈描述 */
  makeupEffect?: string | null;
  /** 主播履约状态：normal(正常绿灯) | late(迟到黄灯) | breach(违约红灯) */
  streamerStatus?: StreamerStatusVerdict | null;
  /** 主播履约状态原因详情（用于 Tooltip 展示） */
  streamerStatusReason?: string | null;
  /** 管理员人工标注的考勤原因（#15，选填；空表示未标注，展示回退派生文案） */
  attendanceReason?: string | null;
  /** 主播排班当天实播流水（外部 dwd 表，T+1 结算次日回填，当天/未来为空） */
  actualRevenue?: number | null;
  /** 主播排班当天实播时长（小时，外部 dwd 表，T+1 结算次日回填） */
  actualDuration?: number | null;
  /** 预约起始小时（用于跨时段卡片合并 rowSpan） */
  startHour?: number;
  /** 预约结束小时（用于跨时段卡片合并 rowSpan） */
  endHour?: number;
}

export interface ScheduleTimeSlot {
  label: string;
  bookings: ScheduleCell[];
}

export interface ScheduleRoomItem {
  id: string;
  name: string;
  /** 未传或 true 表示在用；false 表示已停用（历史排班/维保保真行） */
  active?: boolean;
  /** 设备/场景标签 */
  tags?: string[];
}

export interface ScheduleResponse {
  rooms: ScheduleRoomItem[];
  timeSlots: ScheduleTimeSlot[];
}

/**
 * 排班总览的**房间下拉**专用响应：默认返回启用中房间；传入 weekStart 时额外并入该周
 * 有历史预约或维保记录的已停用房间（ADR-0011），不含评分、流水与履约。
 */
export interface ScheduleRoomsResponse {
  rooms: ScheduleRoomItem[];
}

/** 周范围排班：1 个请求覆盖 7 天格子与维保，替代逐日扇出 */
export interface WeeklyScheduleRangeResponse {
  startDate: string;
  dates: string[];
  dailySchedule: Record<string, ScheduleResponse>;
  maintenanceByDate: Record<string, MaintenanceBlock[]>;
  /** 数据降级标志：请求失败走 HTTP 错误码；这里标记的是 HTTP 200 下的部分维度不可用 */
  degraded: { metrics: boolean; maintenance: boolean };
}

export interface StreamerSearchItem {
  bookingId: string;
  roomId: string;
  roomName: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId: string;
  status: string;
}

export interface PendingApprovalItem {
  id: string;
  streamerNickname: string;
  roomName: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  duration: number;
  operatorName: string;
}

export interface SyncInfoResponse {
  lastSyncTime: string | null;
  datasets: WarehouseSyncDatasetInfo[];
}

export interface SyncRoomsResponse {
  success: boolean;
  updatedCount: number;
  message: string;
}

export interface SyncScheduleResponse {
  success: boolean;
  lastSyncTime: string;
  message: string;
}

export type CancelLogDomainFilter = 'all' | 'live' | 'makeup' | 'debug';
export type CancelLogDateBy = 'cancelledAt' | 'bookingDate';

/** 取消记录（数据系统 · 取消记录面板，主源业务表 cancel_reason） */
export interface CancelLogItem {
  id: string;
  domain: 'live' | 'makeup' | 'debug';
  /** 预约日期 YYYY-MM-DD */
  date: string;
  /** 直播 HH:00-HH:00 / 妆造或调试档位名 */
  slot: string;
  roomName: string;
  streamerNickname: string;
  operatorName: string | null;
  /** 发起人（booked_by，预约创建者） */
  bookedBy: string | null;
  /** 记录时间（updatedAt ISO） */
  recordedAt: string | null;
  cancelReason: string | null;
}

export interface CancelLogListResponse {
  items: CancelLogItem[];
  total: number;
  page: number;
  pageSize: number;
}

