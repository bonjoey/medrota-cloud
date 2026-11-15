import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { EmailModule } from '../common/email/email.module';

/** FR-U08 (MVP 3 Sprint 11) + INT-07 (ส่งอีเมลคู่กับ in-app notification) */
@Module({
  imports: [EmailModule],
  providers: [NotificationsService],
  controllers: [NotificationsController],
  exports: [NotificationsService],
})
export class NotificationsModule {}
