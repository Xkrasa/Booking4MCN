/* 前后端共享的类型写在这里 */

export type LiveBookingStatus = 'confirmed' | 'cancelled' | 'replaced' | 'pending_approval';

export type MakeupBookingStatus = 'confirmed' | 'cancelled' | 'replaced';

export type DebugBookingStatus = 'confirmed' | 'cancelled';

export type BookingType = 'streamer' | 'trial' | 'debug';

export type AttendanceStatus = 'on_time' | 'late' | 'absent';

export type ConflictType = 'streamer' | 'makeup';

export type Grade = 'S' | 'A' | 'B' | 'C';

export type ApprovalAction = 'approve' | 'reject';

export type SyncType = 'streamer' | 'makeup' | 'all';

/* ============ 数据库表对应接口 ============ */

/** 主播评分表 streamer_score */
export interface StreamerScore {
  id: string;
  nickname: string;
  sphId: string;
  operator: string;
  deductionRate: number;
  monthlyRevenue: number;
  compositeScore: number;
  grade: Grade;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** 直播间表 live_room */
export interface LiveRoom {
  id: string;
  name: string;
  floor: string | null;
  tags?: string[];
  sortOrder: number;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** 化妆间表 makeup_room */
export interface MakeupRoom {
  id: string;
  name: string;
  tags?: string[];
  sortOrder: number;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** 直播间预约表 live_booking */
export interface LiveBooking {
  id: string;
  roomId: string;
  /** 关联直播间名称（JOIN 查询时填充） */
  roomName?: string;
  bookingDate: string;
  startHour: number;
  endHour: number;
  streamerNickname: string;
  streamerSphId: string;
  operatorName: string;
  status: LiveBookingStatus;
  bookingType: BookingType;
  bookedBy: string | null;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** 妆造师预约表 makeup_booking */
export interface MakeupBooking {
  id: string;
  roomId: string;
  /** 关联化妆间名称（JOIN 查询时填充） */
  roomName?: string;
  bookingDate: string;
  slotIndex: number;
  slotName: string;
  artistName: string;
  associatedSphId: string;
  operatorName: string;
  status: MakeupBookingStatus;
  makeupEffect: string | null;
  attendanceStatus: AttendanceStatus | null;
  bookedBy: string | null;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** 冲突日志表 conflict_log */
export interface ConflictLog {
  id: string;
  conflictType: ConflictType;
  roomName: string;
  bookingDate: string;
  timeSlot: string;
  partyAName: string;
  partyAScore: number | null;
  partyBName: string;
  partyBScore: number | null;
  winnerName: string;
  loserName: string;
  relatedStreamerA: string | null;
  relatedStreamerB: string | null;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}
