import { Module } from '@nestjs/common';

import { StaffModule } from '@server/modules/staff/staff.module';
import { UserProfileController } from './user-profile.controller';

@Module({
  imports: [StaffModule],
  controllers: [UserProfileController],
})
export class UserProfileModule {}
