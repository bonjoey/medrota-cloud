import { Module } from '@nestjs/common';
import { EmailService } from './email.service';

/** INT-07: ตัวส่งอีเมลกลาง (SMTP ผ่าน nodemailer) — ใช้ร่วมกันทั้งระบบผ่าน NotificationsService */
@Module({
  providers: [EmailService],
  exports: [EmailService],
})
export class EmailModule {}
