import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Length } from 'class-validator';
import type { Request } from 'express';
import { AdminGuard } from '@server/common/guards/admin.guard';
import { NeedLogin } from '@server/platform';
import { AccountService } from './account.service';

export class CreateAccountDto {
  @IsString() @Length(3, 64) username!: string;
  @IsOptional() @IsEmail() email?: string;
  @IsString() @IsNotEmpty() @Length(1, 100) displayName!: string;
  @IsString() @Length(12, 128) password!: string;
}
export class AccountStatusDto { @IsIn(['active', 'disabled']) status!: 'active' | 'disabled'; }
export class ResetPasswordDto { @IsString() @Length(12, 128) password!: string; }
export class ChangePasswordDto {
  @IsString() @IsNotEmpty() currentPassword!: string;
  @IsString() @Length(12, 128) newPassword!: string;
}

@Controller('api/auth')
@NeedLogin()
export class AccountAdminController {
  constructor(private readonly accounts: AccountService) {}

  @Get('accounts')
  @UseGuards(AdminGuard)
  list() { return this.accounts.list(); }

  @Post('accounts')
  @UseGuards(AdminGuard)
  create(@Req() req: Request, @Body() dto: CreateAccountDto) {
    return this.accounts.create(dto, req.userContext!.userId, req.userContext!.userName);
  }

  @Patch('accounts/:userId/status')
  @UseGuards(AdminGuard)
  status(@Req() req: Request, @Param('userId') userId: string, @Body() dto: AccountStatusDto) {
    return this.accounts.setStatus(userId, dto.status, req.userContext!.userId, req.userContext!.userName);
  }

  @Post('accounts/:userId/reset-password')
  @UseGuards(AdminGuard)
  reset(@Req() req: Request, @Param('userId') userId: string, @Body() dto: ResetPasswordDto) {
    return this.accounts.resetPassword(userId, dto.password, req.userContext!.userId, req.userContext!.userName);
  }

  @Post('change-password')
  change(@Req() req: Request, @Body() dto: ChangePasswordDto) {
    return this.accounts.changePassword(req.userContext!.userId, req.userContext!.userName, dto.currentPassword, dto.newPassword);
  }
}
