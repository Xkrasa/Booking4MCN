import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { AssignableRoleEnum } from '@shared/staff';
import type { UserRole } from '@shared/user-profile';

/**
 * 名册管理端入参。
 *
 * 角色取值走共享词表 `ASSIGNABLE_ROLES`（不含 `admin`——管理员不可页面化），
 * 避免前后端各写一份枚举后漂移。
 */

export class SetStaffStatusDto {
  @IsIn(['active', 'disabled'])
  status!: 'active' | 'disabled';
}

export class SetStaffRoleDto {
  @IsEnum(AssignableRoleEnum)
  role!: UserRole;

  @IsBoolean()
  active!: boolean;

  /** 需要域内标识的角色可显式指定（如沿用历史值 debug_a）；留空时服务端生成 uuid */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  domainCode?: string | null;

  /** 仅 debug_technician 有意义 */
  @IsOptional()
  @IsBoolean()
  weekendRotation?: boolean;
}

export class UpdateStaffDto {
  /** 自建应用视角的 open_id；空串表示清空 */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  openId?: string | null;

  /** 负责的妆造工位名，逗号分隔（如 妆造师A,妆造师B）；空串表示不负责任何工位 */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  artistSlots?: string | null;
}
