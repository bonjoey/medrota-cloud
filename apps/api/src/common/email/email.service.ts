import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

/**
 * INT-07 (ตัดสินใจแล้ว: เลือกอีเมลเป็นช่องทางแจ้งเตือนภายนอกช่องทางเดียว ไม่ทำ SMS)
 *
 * ใช้ SMTP ตรง ๆ ผ่าน nodemailer เพื่อไม่ผูกกับ Vendor เฉพาะเจ้า — ใช้ได้ทั้ง Gmail SMTP,
 * SendGrid/Mailgun/SES SMTP relay, หรือ Mailtrap/MailHog ตอน dev โดยตั้งค่า SMTP_* ใน .env
 *
 * ถ้ายังไม่ตั้งค่า SMTP_HOST (เช่น ตอน dev/sandbox ที่ยังไม่มี SMTP จริง) จะไม่ throw แต่
 * log เตือนและ skip การส่งจริง — เพื่อไม่ให้ business flow หลัก (เช่น อนุมัติคำขอลา/แลกเวร)
 * ล้มเพียงเพราะยังไม่พร้อมเรื่องอีเมล ผู้เรียกควรถือว่า false = "ไม่ได้ส่ง" ไม่ใช่ error
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly transporter: nodemailer.Transporter | null;
  private readonly fromAddress: string;

  constructor(private readonly config: ConfigService) {
    const host = this.config.get<string>('SMTP_HOST');
    this.fromAddress = this.config.get<string>('SMTP_FROM') ?? 'MedRota Cloud <noreply@medrota.cloud>';

    if (host) {
      const user = this.config.get<string>('SMTP_USER');
      this.transporter = nodemailer.createTransport({
        host,
        port: Number(this.config.get<string>('SMTP_PORT') ?? 587),
        secure: this.config.get<string>('SMTP_SECURE') === 'true',
        auth: user ? { user, pass: this.config.get<string>('SMTP_PASS') } : undefined,
      });
    } else {
      this.transporter = null;
      this.logger.warn('ยังไม่ได้ตั้งค่า SMTP_HOST — จะไม่ส่งอีเมลจริง (log แทนเท่านั้น)');
    }
  }

  /** คืน true ถ้าส่งสำเร็จ, false ถ้าข้าม/ส่งไม่สำเร็จ (ไม่ throw ให้ผู้เรียกต้อง catch) */
  async send(to: string, subject: string, text: string): Promise<boolean> {
    if (!this.transporter) {
      this.logger.log(`[EMAIL SKIPPED — ยังไม่ตั้งค่า SMTP] to=${to} subject="${subject}"`);
      return false;
    }

    try {
      await this.transporter.sendMail({ from: this.fromAddress, to, subject, text });
      return true;
    } catch (err) {
      this.logger.error(`ส่งอีเมลไปยัง ${to} ไม่สำเร็จ: ${(err as Error).message}`);
      return false;
    }
  }
}
