import { Module } from '@nestjs/common';
import { RoomMaintenanceController } from './room-maintenance.controller';
import { RoomMaintenanceService } from './room-maintenance.service';

@Module({
  controllers: [RoomMaintenanceController],
  providers: [RoomMaintenanceService],
  exports: [RoomMaintenanceService],
})
export class RoomMaintenanceModule {}
