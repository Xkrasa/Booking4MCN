import { Module } from '@nestjs/common';
import { StaffModule } from '@server/modules/staff/staff.module';
import { AuditModule } from '@server/modules/audit/audit.module';
import { LocalAuthController } from './local-auth.controller';
import { AccountAdminController } from './account-admin.controller';
import { AccountService } from './account.service';
import { LoginThrottleService } from './login-throttle.service';

@Module({
  imports: [StaffModule, AuditModule],
  controllers: [LocalAuthController, AccountAdminController],
  providers: [AccountService, LoginThrottleService],
  exports: [AccountService],
})
export class LocalAuthModule {}
