import { Module } from '@nestjs/common';
import { SchedulesService } from './schedules.service';
import { SchedulesController } from './schedules.controller';
import { AiServiceModule } from '../ai-service/ai-service.module';
import { FatigueModule } from '../fatigue/fatigue.module';
import { OvertimeModule } from '../overtime/overtime.module';
import { AiJobModule } from '../ai-job/ai-job.module';

@Module({
  imports: [AiServiceModule, AiJobModule, FatigueModule, OvertimeModule],
  providers: [SchedulesService],
  controllers: [SchedulesController],
  exports: [SchedulesService],
})
export class SchedulesModule {}
