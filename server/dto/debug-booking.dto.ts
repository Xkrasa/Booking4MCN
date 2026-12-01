import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

const DATE_YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DATE_YMD_MSG = '日期格式应为 YYYY-MM-DD';
import type {
  DebugAttribution,
  DebugCategory,
  DebugFeedbackGrade,
  DebugType,
  DebugVerdict,
} from '@shared/debug-booking';

/** 调试类型（可并行多选） */
export enum DebugTypeEnum {
  beauty = 'beauty',
  lighting = 'lighting',
  sound = 'sound',
  other = 'other',
}

/** 调试人群（单选、三选一互斥） */
export enum DebugCategoryEnum {
  dance = 'dance',
  beauty = 'beauty',
  newbie = 'newbie',
}

/** 创建调试预约（每次提交只对应一个场次） */
export class CreateDebugBookingDto {
  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  bookingDate!: string;

  @IsString()
  technicianId!: string;

  @IsInt()
  @Min(1)
  @Max(9)
  slotIndex!: number;

  @IsString()
  streamerNickname!: string;

  /** 可空：新人主播允许手填昵称、不强制匹配系统内主播 */
  @IsString()
  @IsOptional()
  streamerSphId?: string;

  @IsEnum(DebugCategoryEnum)
  streamerCategory!: DebugCategory;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsEnum(DebugTypeEnum, { each: true })
  debugTypes!: DebugType[];

  /** 调试前照片（必填）：运营在创建时提交，记录调试开始前的状态 */
  @IsString()
  @IsNotEmpty()
  beforeImage!: string;

  @IsString()
  @IsOptional()
  debugOtherNote?: string;

  /**
   * 本次调试对应的直播间预约 id。
   * 同时段多条候选时必填；一条时后端自动关联；零条时仅豁免角色可留空。
   */
  @IsString()
  @IsOptional()
  liveBookingId?: string;

  /**
   * 权限预演（仅对管理员生效）：以「普通运营」身份跑完整校验链但不落库。
   * 显式声明才能穿过入参白名单；非管理员携带会被忽略。
   */
  @IsBoolean()
  @IsOptional()
  preview?: boolean;
}

/** 取消调试预约（运营与管理员共用入口，按角色分支；原因必填） */
export class CancelDebugBookingDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

/** 调试确认结果（与预约状态正交，不得写进 status） */
export enum DebugVerdictEnum {
  normal = 'normal',
  late = 'late',
  undebugged = 'undebugged',
}

/** 调试反馈评价 */
export enum DebugFeedbackGradeEnum {
  excellent = 'excellent',
  good = 'good',
  needs_improvement = 'needs_improvement',
}

/** 未调试的责任归属（`未调试` 时必选） */
export enum DebugAttributionEnum {
  streamer_absent = 'streamer_absent',
  technician_absent = 'technician_absent',
  force_majeure = 'force_majeure',
  other = 'other',
}

/**
 * 调试确认（调试师本人；管理员可补录）。
 * 条件必填项（已调试须图片、未调试须归属、归属为「其他」须文字）由服务层校验，
 * 以保证错误信息与领域文案一致。
 */
export class ConfirmDebugBookingDto {
  @IsEnum(DebugVerdictEnum)
  verdict!: DebugVerdict;

  /** `已调试` 必填，`迟到` 选填 */
  @IsString()
  @IsOptional()
  onsiteImage?: string;

  /** `迟到` 选填：迟到分钟数（仅留痕，不计入爽约） */
  @IsInt()
  @Min(0)
  @Max(24 * 60)
  @IsOptional()
  lateMinutes?: number;

  /** `未调试` 必填 */
  @IsEnum(DebugAttributionEnum)
  @IsOptional()
  attribution?: DebugAttribution;

  /** 归属为 `other` 时必填 */
  @IsString()
  @IsOptional()
  attributionNote?: string;
}

/**
 * 调试反馈（运营侧；管理员可代传以解除挂起）。
 * 超过 24 小时仍可提交——补传即解除挂起，不存在"逾期不可补"。
 */
export class FeedbackDebugBookingDto {
  /** 调试后照片（必填） */
  @IsString()
  @IsNotEmpty()
  feedbackImage!: string;

  /** 评价（必填） */
  @IsEnum(DebugFeedbackGradeEnum)
  feedbackGrade!: DebugFeedbackGrade;

  /** 建议（选填） */
  @IsString()
  @IsOptional()
  feedbackComment?: string;
}

/** 运营提交封禁申诉（文字说明） */
export class AppealDebugBanDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

/** 管理员切换调试档位开放状态（动作由服务端按当日默认规则决定） */
export class ToggleDebugSlotDto {
  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  date!: string;

  @IsString()
  @IsNotEmpty()
  technicianId!: string;

  @IsInt()
  @Min(1)
  @Max(9)
  slotIndex!: number;
}

export enum BatchDebugSlotActionEnum {
  close = 'close',
  open = 'open',
}

export class BatchDebugSlotItemDto {
  @IsString()
  @IsNotEmpty()
  technicianId!: string;

  @IsInt()
  @Min(1)
  @Max(9)
  slotIndex!: number;
}

/** 管理员批量切换调试档位开放/关闭状态 */
export class BatchToggleDebugSlotsDto {
  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  date!: string;

  @IsEnum(BatchDebugSlotActionEnum)
  action!: 'close' | 'open';

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => BatchDebugSlotItemDto)
  items!: BatchDebugSlotItemDto[];

  @IsString()
  @IsOptional()
  reason?: string;
}

/** 管理员解除封禁（永久档只能走这条人工出口） */
export class LiftDebugBanDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

/** 管理员裁定申诉：通过则解除对应封禁，驳回则维持 */
export class ResolveDebugBanAppealDto {
  @IsBoolean()
  approved!: boolean;

  @IsString()
  @IsOptional()
  reason?: string;
}
