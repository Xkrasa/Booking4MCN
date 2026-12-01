import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsString,
  IsInt,
  IsEnum,
  IsOptional,
  Matches,
  Min,
  Max,
  IsDateString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

const DATE_YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DATE_YMD_MSG = '日期格式应为 YYYY-MM-DD';

export enum MaintenanceRoomTypeEnum {
  live = 'live',
  makeup = 'makeup',
  artist = 'artist',
  debug = 'debug',
}

export enum MaintenanceTypeEnum {
  repair = 'repair',
  cleaning = 'cleaning',
  acoustic = 'acoustic',
  reserved = 'reserved',
  closed = 'closed',
  leave = 'leave',
}

/** 创建房间维保记录（管理员） */
export class CreateRoomMaintenanceDto {
  @IsEnum(MaintenanceRoomTypeEnum)
  roomType!: 'live' | 'makeup' | 'artist' | 'debug';

  @IsString()
  roomId!: string;

  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  startDate!: string;

  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  endDate!: string;

  /** 当天分钟数（0-1440，30 分钟粒度） */
  @IsInt()
  @Min(0)
  @Max(1440)
  startMinute!: number;

  @IsInt()
  @Min(0)
  @Max(1440)
  endMinute!: number;

  @IsEnum(MaintenanceTypeEnum)
  maintenanceType!: 'repair' | 'cleaning' | 'acoustic' | 'reserved' | 'closed' | 'leave';

  @IsString()
  reason!: string;

  @IsString()
  @IsOptional()
  contactPerson?: string;
}

export enum BatchToggleActionEnum {
  close = 'close',
  open = 'open',
}

export enum BatchMaintenanceRoomTypeEnum {
  live = 'live',
  makeup = 'makeup',
  artist = 'artist',
}

export class BatchMaintenanceSlotItemDto {
  @IsString()
  roomId!: string;

  @IsInt()
  @Min(0)
  @Max(1440)
  startMinute!: number;

  @IsInt()
  @Min(0)
  @Max(1440)
  endMinute!: number;
}

/** 批量关闭或开放时段/档位 */
export class BatchToggleRoomMaintenanceDto {
  @IsEnum(BatchMaintenanceRoomTypeEnum)
  roomType!: 'live' | 'makeup' | 'artist';

  @IsDateString()
  @Matches(DATE_YMD_REGEX, { message: DATE_YMD_MSG })
  date!: string;

  @IsEnum(BatchToggleActionEnum)
  action!: 'close' | 'open';

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => BatchMaintenanceSlotItemDto)
  items!: BatchMaintenanceSlotItemDto[];

  @IsEnum(MaintenanceTypeEnum)
  @IsOptional()
  maintenanceType?: 'repair' | 'cleaning' | 'acoustic' | 'reserved' | 'closed' | 'leave';

  @IsString()
  @IsOptional()
  reason?: string;
}

/** 时段管控仅校验格式；日期合法性由服务层判断 */
export const DATE_FORMAT_HINT = 'YYYY-MM-DD';
