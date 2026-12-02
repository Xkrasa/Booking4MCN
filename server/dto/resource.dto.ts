import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import {
  RESOURCE_NAME_MAX_LENGTH,
  ROOM_GROUP_NAME_MAX_LENGTH,
  ROOM_TAG_MAX_LENGTH,
  ROOM_TAGS_MAX_COUNT,
} from '@shared/resource';

const KINDS = ['live', 'makeup'];

export class UpsertResourceDto {
  @IsIn(KINDS)
  kind!: 'live' | 'makeup';

  /** 有值 = 更新；留空 = 新建 */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  @IsString()
  @MaxLength(RESOURCE_NAME_MAX_LENGTH)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  floor?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ROOM_TAGS_MAX_COUNT)
  @IsString({ each: true })
  @MaxLength(ROOM_TAG_MAX_LENGTH, { each: true })
  tags?: string[];
}

export class SetResourceActiveDto {
  @IsIn(KINDS)
  kind!: 'live' | 'makeup';

  @IsString()
  @MaxLength(64)
  id!: string;

  @IsBoolean()
  active!: boolean;
}

export class DeleteResourceDto {
  @IsIn(KINDS)
  kind!: 'live' | 'makeup';

  @IsString()
  @MaxLength(64)
  id!: string;
}

export class ReorderResourcesDto {
  @IsIn(KINDS)
  kind!: 'live' | 'makeup';

  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  orderedIds!: string[];
}

/**
 * 整存整取设置直播间可预约范围。groups 允许为空数组（= 清空，恢复不限制），
 * 因此不用 ArrayNotEmpty；组名的去重 / trim / 长度由服务端归一化兜底。
 */
export class SetRoomGroupsDto {
  @IsString()
  @MaxLength(64)
  roomId!: string;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(ROOM_GROUP_NAME_MAX_LENGTH, { each: true })
  groups!: string[];
}
