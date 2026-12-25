import { Module } from '@nestjs/common';
import { FatigueModule } from '../fatigue/fatigue.module';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';

@Module({
  imports: [FatigueModule],
  controllers: [AttendanceController],
  providers: [AttendanceService],
})
export class AttendanceModule {}
