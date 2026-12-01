import {
  IsString,
  IsInt,
  IsEnum,
  IsOptional,
  IsArray,
  IsBoolean,
  IsNumber,
  IsDateString,
  IsIn,
  IsUUID,
  Matches,
  Min,
  Max,
  MaxLength,
  ArrayMaxSize,
  ArrayNotEmpty,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MAKEUP_ARTIST_OPTIONS } from '@shared/makeup-booking';

const DATE_YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DATE_YMD_MSG = '日期格式应为 YYYY-MM-DD';

/** 直播预约类型 */
export enum BookingTypeEnum {
  streamer = 'streamer',
  trial = 'trial',
  debug = 'debug',
}
/** DTO 属性类型：保持与 @shared/api.interface 的 BookingType 联合类型一致 */
type BookingTypeValue = 'streamer' | 'trial' | 'debug';

export class CreateLiveBookingDto {
  @IsString()
  roomId!: string;

  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  bookingDate!: string;

  @IsInt()
  @Min(0)
  @Max(23)
  startHour!: number;

  @IsInt()
  @Min(1)
  @Max(24)
  endHour!: number;

  @IsString()
  streamerNickname!: string;

  @IsString()
  @IsOptional()
  streamerSphId?: string;

  @IsString()
  @IsOptional()
  operatorName?: string;

  @IsEnum(BookingTypeEnum)
  bookingType!: BookingTypeValue;

  /**
   * 权限预演（仅对管理员生效）：以「普通运营」身份跑完整校验链但不落库。
   * 显式声明才能穿过入参白名单；非管理员携带会被忽略。
   */
  @IsBoolean()
  @IsOptional()
  preview?: boolean;
}

/** 单时段（小时粒度） */
export class TimeSlotDto {
  @IsInt()
  @Min(0)
  @Max(23)
  startHour!: number;

  @IsInt()
  @Min(1)
  @Max(24)
  endHour!: number;
}

export class CreateBatchLiveBookingDto {
  @IsString()
  roomId!: string;

  @IsArray()
  @ArrayMaxSize(14)
  @IsDateString({}, { each: true })
  @Matches(DATE_YMD_REGEX, { each: true, message: DATE_YMD_MSG })
  bookingDates!: string[];

  @IsInt()
  @Min(0)
  @Max(23)
  startHour!: number;

  @IsInt()
  @Min(1)
  @Max(24)
  endHour!: number;

  @IsString()
  streamerNickname!: string;

  @IsString()
  @IsOptional()
  streamerSphId?: string;

  @IsString()
  @IsOptional()
  operatorName?: string;

  @IsEnum(BookingTypeEnum)
  bookingType!: BookingTypeValue;

  /** 可选多时段列表（上限 30：bookingDates×timeSlots 笛卡尔积串行走完整创建流程，不设上限即单请求 DoS） */
  @IsArray()
  @ArrayMaxSize(30)
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => TimeSlotDto)
  timeSlots?: TimeSlotDto[];
}

export enum MakeupBookingTypeEnum {
  streamer = 'streamer',
  trial = 'trial',
  short_video = 'short_video',
}

export class CreateMakeupBookingDto {
  @IsString()
  roomId!: string;

  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  bookingDate!: string;

  @IsInt()
  @Min(1)
  @Max(5)
  slotIndex!: number;

  @IsString()
  @IsIn(MAKEUP_ARTIST_OPTIONS, { message: '不支持的妆造师工位' })
  artistName!: string;

  @IsString()
  @IsOptional()
  associatedSphId?: string;

  @IsString()
  @IsOptional()
  associatedNickname?: string;

  @IsOptional()
  @IsEnum(MakeupBookingTypeEnum)
  bookingType?: 'streamer' | 'trial' | 'short_video';

  @IsString()
  @IsOptional()
  operatorName?: string;

  /**
   * 权限预演（仅对管理员生效）：以「普通运营」身份跑完整校验链但不落库。
   * 显式声明才能穿过入参白名单；非管理员携带会被忽略。
   */
  @IsBoolean()
  @IsOptional()
  preview?: boolean;
}

/**
 * 管理员改时段可写入的状态（2026-09-21 业务方拍板：改签接口确实都可以改——
 * 房间/日期/时段/主播/状态全量可改，含终态之间的流转；终态复活仍由服务层迁移表拦截）。
 */
export enum ForceUpdateStatusEnum {
  confirmed = 'confirmed',
  pending_approval = 'pending_approval',
  cancelled = 'cancelled',
  replaced = 'replaced',
}

export class ForceUpdateScheduleDto {
  @IsString()
  @IsOptional()
  roomId?: string;

  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  @IsOptional()
  bookingDate?: string;

  @IsInt()
  @Min(0)
  @Max(23)
  @IsOptional()
  startHour?: number;

  @IsInt()
  @Min(1)
  @Max(24)
  @IsOptional()
  endHour?: number;

  @IsString()
  @IsOptional()
  streamerNickname?: string;

  @IsString()
  @IsOptional()
  streamerSphId?: string;

  @IsString()
  @IsOptional()
  operatorName?: string;

  @IsEnum(ForceUpdateStatusEnum)
  @IsOptional()
  status?: ForceUpdateStatusEnum;

  @IsString()
  @IsOptional()
  cancelReason?: string;

  @IsEnum(BookingTypeEnum)
  @IsOptional()
  bookingType?: BookingTypeValue;
}

export class ForceCreateScheduleDto {
  @IsString()
  roomId!: string;

  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  bookingDate!: string;

  @IsInt()
  @Min(0)
  @Max(23)
  startHour!: number;

  @IsInt()
  @Min(1)
  @Max(24)
  endHour!: number;

  @IsString()
  streamerNickname!: string;

  @IsString()
  @IsOptional()
  streamerSphId?: string;

  @IsString()
  @IsOptional()
  operatorName?: string;

  @IsEnum(BookingTypeEnum)
  @IsOptional()
  bookingType?: BookingTypeValue;
}

/** 取消预约：必须填写取消原因 */
export class CancelBookingDto {
  @IsString()
  reason!: string;
}

/** 联动妆造配置（原子联动预约内嵌） */
export class CombinedMakeupConfigDto {
  @IsString()
  makeupRoomId!: string;

  @IsInt()
  @Min(1)
  @Max(5)
  slotIndex!: number;

  @IsString()
  @IsIn(MAKEUP_ARTIST_OPTIONS, { message: '不支持的妆造师工位' })
  artistName!: string;
}

/** 直播 + 妆造原子联动预约（单一事务，任一失败整体回滚） */
export class CreateCombinedBookingDto {
  @IsString()
  roomId!: string;

  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  bookingDate!: string;

  @IsInt()
  @Min(0)
  @Max(23)
  startHour!: number;

  @IsInt()
  @Min(1)
  @Max(24)
  endHour!: number;

  @IsString()
  streamerNickname!: string;

  @IsString()
  @IsOptional()
  streamerSphId?: string;

  @IsString()
  @IsOptional()
  operatorName?: string;

  @IsEnum(BookingTypeEnum)
  bookingType!: BookingTypeValue;

  @IsBoolean()
  needMakeup!: boolean;

  @ValidateNested()
  @Type(() => CombinedMakeupConfigDto)
  @IsOptional()
  makeupConfig?: CombinedMakeupConfigDto;
}

/** 录入妆造师考勤：预约 + 实际到岗时间 + 人工原因（#15，选填） */
export class RecordMakeupAttendanceDto {
  @IsString()
  bookingId!: string;

  /** 实际到岗时间 HH:mm */
  @IsString()
  @Matches(/^(\d{1,2}):(\d{2})$/, { message: '到岗时间格式应为 HH:mm' })
  arriveTime!: string;

  /** 管理员人工标注的迟到/违约原因（选填） */
  @IsString()
  @IsOptional()
  reason?: string;
}

/** 考勤状态 */
export enum AttendanceStatusEnum {
  on_time = 'on_time',
  late = 'late',
  absent = 'absent',
}

/** 更新妆效（妆造师/运营反馈） */
export class UpdateMakeupEffectDto {
  @IsString()
  @IsOptional()
  makeupEffect?: string;

  @IsEnum(AttendanceStatusEnum)
  @IsOptional()
  attendanceStatus?: 'on_time' | 'late' | 'absent';

  @IsString()
  @IsOptional()
  makeupEffectImage?: string;

  @IsString()
  @IsOptional()
  onscreenImage?: string;
}

/** 评分导入单项 */
export class ImportScoresItemDto {
  @IsString()
  nickname!: string;

  @IsString()
  sphId!: string;

  @IsString()
  operator!: string;

  @IsNumber()
  @IsOptional()
  compositeScore?: number;

  @IsNumber()
  deductionRate!: number;

  @IsNumber()
  monthlyRevenue!: number;

  @IsNumber()
  @IsOptional()
  lateCount?: number;

  @IsNumber()
  @IsOptional()
  onTimeCount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  grade?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  gradeChangedReason?: string;
}

export class ImportScoresBodyDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ImportScoresItemDto)
  items!: ImportScoresItemDto[];
}

export enum ApprovalActionEnum {
  approve = 'approve',
  reject = 'reject',
}

/** 管理员审批超长预约 */
export class ApproveBookingDto {
  @IsEnum(ApprovalActionEnum)
  action!: 'approve' | 'reject';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export enum LiveAttendanceVerdictInputEnum {
  on_time = 'on_time',
  late = 'late',
  breach = 'breach',
  absent = 'absent',
}

/** 管理员修改直播考勤判定或人工原因 */
export class UpdateLiveAttendanceDto {
  @IsOptional()
  @IsEnum(LiveAttendanceVerdictInputEnum)
  verdict?: 'on_time' | 'late' | 'breach' | 'absent';

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

/** 管理员解除某主播指定自然月阶梯封禁 */
export class UnbanMonthlyDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sphId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  nickname?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: 'month 格式应为 YYYY-MM' })
  month?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  banDays?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** 单场违约豁免（直播 / 妆造共用） */
export class AttendanceWaiverDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  bookingIds!: string[];

  @IsString()
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  imageUrl?: string;
}

/** 管理员手动永久封禁主播 */
export class ManualBanDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sphId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  nickname?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
