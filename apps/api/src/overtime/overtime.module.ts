import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { ManpowerReportController, MyOvertimeController, OvertimeController } from './overtime.controller';
import { OvertimeService } from './overtime.service';
import { PayrollExportService } from './payroll-export.service';

@Module({
  imports: [NotificationsModule],
  controllers: [OvertimeController, MyOvertimeController, ManpowerReportController],
  providers: [OvertimeService, PayrollExportService],
  exports: [OvertimeService],
})
export class OvertimeModule {}
