import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { EmailService } from '../common/email/email.service';

export interface CreateNotificationInput {
  userId: string;
  category: string;
  title: string;
  body: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
}

/**
 * FR-U08 (Must Have): รับการแจ้งเตือน — เดิมหลายโมดูล (leaves, shift-swaps, ...)
 * เขียนลง `Notification` ไว้แล้วตั้งแต่ MVP 3 Sprint 9 แต่ไม่มีช่องทางให้ผู้ใช้ "เห็น"
 * เลย (ไม่มี Controller/Endpoint อ่านของตนเองได้) — โมดูลนี้ปิดช่องว่างนั้น
 *
 * INT-07 (ตัดสินใจแล้ว: อีเมลเป็นช่องทางแจ้งเตือนภายนอกช่องทางเดียว ไม่ทำ SMS): create()/
 * createMany() ด้านล่างเป็นจุดกลางที่ leaves/shift-swaps ต้องเรียกแทนการ
 * prisma.notification.create ตรง ๆ เพื่อให้ทุก Notification ถูกส่งอีเมลคู่กันเสมอ
 * โดยไม่ต้องเขียนโค้ดส่งอีเมลซ้ำที่ทุกจุดเรียก — บันทึกเป็น Notification แยก "row" กัน
 * ระหว่าง channel IN_APP (แสดงที่กระดิ่ง, ถือว่า "ส่งสำเร็จ" ทันทีที่เขียน DB) กับ channel
 * EMAIL (ไว้เป็น audit ของการส่งจริง, deliveryStatus PENDING -> SENT/FAILED ตามผลจริง)
 * — findAll/unreadCount/markAllRead ด้านล่างจึงกรองเฉพาะ IN_APP เพื่อไม่ให้กระดิ่งเห็น
 * รายการซ้อนสองแถวต่อ 1 เหตุการณ์
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
  ) {}

  findAll(actor: CurrentUserPayload, query: { unreadOnly?: boolean; limit?: number }) {
    return this.prisma.notification.findMany({
      where: { userId: actor.userId, channel: 'IN_APP', ...(query.unreadOnly ? { isRead: false } : {}) },
      orderBy: { createdAt: 'desc' },
      take: Math.min(query.limit ?? 50, 100),
    });
  }

  unreadCount(actor: CurrentUserPayload) {
    return this.prisma.notification.count({
      where: { userId: actor.userId, channel: 'IN_APP', isRead: false },
    });
  }

  async markRead(id: string, actor: CurrentUserPayload) {
    const notification = await this.prisma.notification.findUnique({ where: { id } });
    if (!notification) throw new NotFoundException('ไม่พบการแจ้งเตือน');
    if (notification.userId !== actor.userId) {
      throw new ForbiddenException('ไม่มีสิทธิ์เข้าถึงการแจ้งเตือนนี้');
    }
    if (notification.isRead) return notification;
    return this.prisma.notification.update({ where: { id }, data: { isRead: true } });
  }

  async markAllRead(actor: CurrentUserPayload) {
    const result = await this.prisma.notification.updateMany({
      where: { userId: actor.userId, channel: 'IN_APP', isRead: false },
      data: { isRead: true },
    });
    return { updated: result.count };
  }

  /** จุดกลางที่โมดูลอื่น (leaves, shift-swaps, ...) ควรเรียกแทน prisma.notification.create ตรง ๆ */
  async create(input: CreateNotificationInput) {
    const notification = await this.prisma.notification.create({
      data: {
        userId: input.userId,
        channel: 'IN_APP',
        category: input.category,
        title: input.title,
        body: input.body,
        relatedEntityType: input.relatedEntityType,
        relatedEntityId: input.relatedEntityId,
        deliveryStatus: 'SENT',
      },
    });

    await this.dispatchEmail(input);

    return notification;
  }

  async createMany(inputs: CreateNotificationInput[]) {
    if (inputs.length === 0) return;

    await this.prisma.notification.createMany({
      data: inputs.map((input) => ({
        userId: input.userId,
        channel: 'IN_APP' as const,
        category: input.category,
        title: input.title,
        body: input.body,
        relatedEntityType: input.relatedEntityType,
        relatedEntityId: input.relatedEntityId,
        deliveryStatus: 'SENT' as const,
      })),
    });

    await Promise.all(inputs.map((input) => this.dispatchEmail(input)));
  }

  /**
   * ส่งอีเมลคู่กับ in-app notification — เขียนเป็น Notification row แยก (channel: EMAIL)
   * ไว้เป็น audit ว่าส่งไปเมื่อไหร่/สำเร็จหรือไม่ ไม่ throw ออกไปเด็ดขาดเพื่อไม่ให้ business
   * flow หลัก (อนุมัติคำขอลา/แลกเวร ฯลฯ) ล้มเพราะอีเมลมีปัญหา
   */
  private async dispatchEmail(input: CreateNotificationInput): Promise<void> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: input.userId },
        select: { email: true },
      });
      if (!user?.email) return; // ไม่มีอีเมลผูกไว้ — ข้าม ไม่ถือเป็นข้อผิดพลาด

      const emailRecord = await this.prisma.notification.create({
        data: {
          userId: input.userId,
          channel: 'EMAIL',
          category: input.category,
          title: input.title,
          body: input.body,
          relatedEntityType: input.relatedEntityType,
          relatedEntityId: input.relatedEntityId,
          deliveryStatus: 'PENDING',
        },
      });

      const sent = await this.email.send(user.email, input.title, input.body);

      await this.prisma.notification.update({
        where: { id: emailRecord.id },
        data: { deliveryStatus: sent ? 'SENT' : 'FAILED' },
      });
    } catch (err) {
      this.logger.error(`dispatchEmail ล้มเหลวสำหรับ userId=${input.userId}: ${(err as Error).message}`);
    }
  }
}
