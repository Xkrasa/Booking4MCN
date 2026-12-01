import {
  Body,
  Controller,
  Get,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { NeedLogin } from '@server/platform';
import { AdminGuard } from '@server/common/guards/admin.guard';
import type { BookingWindowMode, SystemSettings } from '@shared/system-settings';
import { SystemSettingsService } from './system-settings.service';

export class UpdateSystemSettingsDto implements Partial<SystemSettings> {
  @IsOptional()
  @IsString()
  organizationName?: string;

  @IsOptional()
  @IsBoolean()
  enableMakeupBooking?: boolean;

  @IsOptional()
  @IsBoolean()
  enableDebugBooking?: boolean;

  @IsOptional()
  @IsBoolean()
  enableLiveWall?: boolean;

  @IsOptional()
  @IsBoolean()
  enableScoreReplacement?: boolean;

  @IsOptional()
  @IsIn(['weekly_friday_16', 'rolling_days'])
  bookingWindowMode?: BookingWindowMode;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  rollingWindowDays?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  replacementMaxDurationHours?: number;
}

@Controller('api')
export class SystemSettingsController {
  constructor(private readonly service: SystemSettingsService) {}

  /** 公开系统设置（供登录页与导航栏读取组织名称与模块开关） */
  @Get('settings/public')
  getPublicSettings(): Promise<Omit<SystemSettings, 'enableScoreReplacement' | 'replacementMaxDurationHours'>> {
    return this.service.getCurrentSettings().then((settings) => ({
      organizationName: settings.organizationName,
      enableMakeupBooking: settings.enableMakeupBooking,
      enableDebugBooking: settings.enableDebugBooking,
      enableLiveWall: settings.enableLiveWall,
      bookingWindowMode: settings.bookingWindowMode,
      rollingWindowDays: settings.rollingWindowDays,
    }));
  }

  /** 管理端读取完整系统设置 */
  @Get('admin/settings')
  @NeedLogin()
  @UseGuards(AdminGuard)
  getAdminSettings(): Promise<SystemSettings> {
    return this.service.getCurrentSettings();
  }

  /** 管理端更新系统设置 */
  @Put('admin/settings')
  @NeedLogin()
  @UseGuards(AdminGuard)
  async updateAdminSettings(
    @Body() dto: UpdateSystemSettingsDto,
    @Req() req: Request,
  ): Promise<SystemSettings> {
    return this.service.updateSettings(dto, req.userContext?.userId);
  }
}
