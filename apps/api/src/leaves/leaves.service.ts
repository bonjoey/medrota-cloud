import { isNursing } from '../common/utils/position-level.util';
import { leastStaffed, slotsOf } from '../common/utils/shift-coverage.util';
import { dateFromKey, dateKeyOf, zonedDateKey } from '../common/utils/zoned-time.util';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { LeaveType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AiJobService } from '../ai-job/ai-job.service';
import { CreateLeaveRequestDto } from './dto/create-leave-request.dto';
import { RejectLeaveRequestDto } from './dto/decide-leave-request.dto';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { preferWardSpecificRules } from '../common/utils/scheduling-rules.util';
import { NotificationsService } from '../notifications/notifications.service';

/** ฟิลด์สิทธิวันลาคงเหลือบน User ที่ผูกกับ LeaveType แต่ละประเภท (FR-U04) —
 * EMERGENCY/OTHER ไม่มีฟิลด์คู่กันใน schema จึงไม่หักวันลาอัตโนมัติ (ต้องจัดการนอกระบบ) */
const BALANCE_FIELD: Partial<Record<LeaveType, 'annualLeaveBalance' | 'sickLeaveBalance' | 'personalLeaveBalance'>> = {
  VACATION: 'annualLeaveBalance',
  SICK: 'sickLeaveBalance',
  PERSONAL: 'personalLeaveBalance',
};

function diffDaysInclusive(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
}

/** เดือน/ปีปฏิทินทุกเดือนที่ช่วง [start,end] คาบเกี่ยว (รองรับลาคาบเกี่ยว 2 เดือน) */
/**
 * FR-U04, FR-A13, BP-03 (MVP 3 Sprint 9): คำขอลา
 *
 * หมายเหตุการตีความ (PRD ไม่ได้ระบุสูตรละเอียด):
 * - impactAssessment เป็นข้อมูล "แนะนำ" ให้หัวหน้าตึกประกอบการตัดสินใจเท่านั้น ไม่ใช่
 *   ตัวบังคับ (Hard Gate) — การบังคับจริงเกิดที่ services/ai ตอน Incremental Re-solve/
 *   Check-conflicts ด้วย APPROVED_LEAVE_BLOCK (ADR-0002 ห้ามมีตรรกะกฎสองชุดที่ขัดกัน
 *   ที่นี่จึงอ่านแค่ threshold ตัวเลขจาก SchedulingRule.parameters.min มาเทียบ ไม่ได้
 *   re-implement Constraint Solver ซ้ำ)
 * - Incremental Re-solve อัตโนมัติ: เกิดเฉพาะตอนอนุมัติคำขอลา "ฉุกเฉิน" (isEmergency)
 *   เท่านั้น (ตามที่บันทึกไว้ใน sprint0-status.md) — คำขอลาปกติ (วางแผนล่วงหน้า) ให้ Admin
 *   สั่ง Incremental Re-solve เองผ่านหน้าตารางเวรตามจังหวะที่ต้องการ
 */
@Injectable()
export class LeavesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly aiJobService: AiJobService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(dto: CreateLeaveRequestDto, actor: CurrentUserPayload) {
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    if (endDate < startDate) {
      throw new BadRequestException('วันสิ้นสุดต้องไม่ก่อนวันเริ่มลา');
    }

    const user = await this.prisma.user.findFirst({ where: { id: actor.userId, hospitalId: actor.hospitalId } });
    if (!user) throw new NotFoundException('ไม่พบผู้ใช้งาน');

    const dayCount = diffDaysInclusive(startDate, endDate);
    const balanceField = BALANCE_FIELD[dto.leaveType];

    if (balanceField && !dto.isEmergency && user[balanceField] < dayCount) {
      throw new BadRequestException(
        `สิทธิวันลาคงเหลือไม่พอ (เหลือ ${user[balanceField]} วัน ขอลา ${dayCount} วัน) — ถ้าจำเป็นเร่งด่วนให้เลือกลาฉุกเฉิน`,
      );
    }

    const impactAssessment = await this.buildImpactAssessment(actor.userId, actor.hospitalId, startDate, endDate);

    const leave = await this.prisma.leaveRequest.create({
      data: {
        userId: actor.userId,
        leaveType: dto.leaveType,
        startDate,
        endDate,
        reason: dto.reason,
        attachmentUrl: dto.attachmentUrl,
        isEmergency: dto.isEmergency ?? false,
        impactAssessment: impactAssessment as object,
      },
    });

    await this.notifyApprovers(user, leave.id, dto.isEmergency ?? false);

    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'CREATE',
      entityType: 'LeaveRequest',
      entityId: leave.id,
      afterJson: leave,
    });

    return leave;
  }

  /**
   * ประเมินผลกระทบคร่าว ๆ (advisory): หาเวรที่ผู้ขอลามีอยู่แล้วในช่วงวันที่ขอลา (ถ้ามีตาราง
   * เวรของ Ward ตนในเดือนนั้นแล้ว) แล้วเทียบจำนวนคนที่เหลือต่อเวรกับ MIN_STAFF_PER_SHIFT
   */
  private async buildImpactAssessment(userId: string, hospitalId: string, startDate: Date, endDate: Date) {
    const affected = await this.prisma.scheduleAssignment.findMany({
      where: { userId, date: { gte: startDate, lte: endDate } },
      include: { shiftType: true, schedule: true },
    });

    if (affected.length === 0) {
      return { affectedShifts: [], understaffedShifts: [], note: 'ยังไม่มีเวรที่มอบหมายในช่วงที่ขอลา' };
    }

    const wardIds = Array.from(new Set(affected.map((a) => a.schedule.wardId)));
    const rules = await this.prisma.schedulingRule.findMany({
      where: {
        hospitalId,
        ruleType: 'HARD',
        ruleKey: 'MIN_STAFF_PER_SHIFT',
        isActive: true,
        OR: [{ wardId: { in: wardIds } }, { wardId: null }],
      },
    });
    const dedupedRules = preferWardSpecificRules(rules);

    const shiftTypes = new Map((await this.prisma.shiftType.findMany({ where: { hospitalId } })).map((s) => [s.code, s]));
    const understaffedShifts: Array<{ date: string; shiftTypeCode: string; shiftName: string; currentCount: number; minimumRequired: number }> = [];
    const affectedShifts: Array<{ date: string; shiftTypeCode: string; scheduleId: string }> = [];

    for (const a of affected) {
      affectedShifts.push({ date: a.date.toISOString().slice(0, 10), shiftTypeCode: a.shiftType.code, scheduleId: a.scheduleId });

      const leaving = new Set(slotsOf(a.shiftType));
      const others = await this.prisma.scheduleAssignment.findMany({
        where: { scheduleId: a.scheduleId, date: a.date, userId: { not: userId } },
        include: { shiftType: true, user: { select: { positionLevel: true } } },
      });
      const onDuty = others.filter((o) => isNursing(o.user.positionLevel)).map((o) => o.shiftType);
      // กฎของหอมาก่อนกฎทั้งโรงพยาบาล คนที่ลาเวร 12 ชม. อาจกระทบขั้นต่ำของหลายเวร
      const byShift = new Map<string, (typeof dedupedRules)[number]>();
      for (const r of dedupedRules) {
        const code = String((r.parameters as Record<string, unknown>)?.shiftCode ?? '');
        if ((r.wardId === null && !byShift.has(code)) || r.wardId === a.schedule.wardId) byShift.set(code, r);
      }
      for (const [code, rule] of byShift) {
        const shift = shiftTypes.get(code);
        const slots = shift ? slotsOf(shift).filter((slot) => leaving.has(slot)) : [];
        if (!shift || slots.length === 0) continue;
        const minimumRequired = Number((rule.parameters as Record<string, unknown>)?.min ?? 0);
        const remaining = leastStaffed(slots, onDuty);
        if (remaining < minimumRequired) {
          understaffedShifts.push({
            date: a.date.toISOString().slice(0, 10),
            shiftTypeCode: code,
            shiftName: shift.name,
            currentCount: remaining,
            minimumRequired,
          });
        }
      }
    }

    return { affectedShifts, understaffedShifts };
  }

  private async notifyApprovers(requester: { fullName: string; primaryWardId: string | null; hospitalId: string }, leaveId: string, isEmergency: boolean) {
    const approvers = await this.prisma.user.findMany({
      where: {
        hospitalId: requester.hospitalId,
        status: 'ACTIVE',
        OR: [
          { role: 'HEAD_NURSE', primaryWardId: requester.primaryWardId },
          { role: { in: ['WARD_ADMIN', 'SUPER_ADMIN'] } },
        ],
      },
    });

    await this.notifications.createMany(
      approvers.map((approver) => ({
        userId: approver.id,
        category: 'LEAVE_REQUEST',
        title: isEmergency ? 'คำขอลาฉุกเฉิน — ต้องตอบกลับโดยเร็ว' : 'คำขอลาใหม่รออนุมัติ',
        body: `${requester.fullName} ยื่นคำขอลา${isEmergency ? ' (ฉุกเฉิน ตอบภายใน 15 นาทีตามนโยบาย)' : ''}`,
        relatedEntityType: 'LeaveRequest',
        relatedEntityId: leaveId,
      })),
    );
  }

  private async getLeaveOrThrow(id: string, actor: CurrentUserPayload) {
    const leave = await this.prisma.leaveRequest.findFirst({
      where: { id, user: { hospitalId: actor.hospitalId } },
      include: { user: { select: { id: true, fullName: true, employeeCode: true, primaryWardId: true, hospitalId: true } } },
    });
    if (!leave) throw new NotFoundException('ไม่พบคำขอลา');

    if (actor.role === 'NURSE' && leave.userId !== actor.userId) {
      throw new ForbiddenException('ไม่มีสิทธิ์เข้าถึงคำขอลาของผู้อื่น');
    }
    if (actor.role === 'HEAD_NURSE' && leave.user.primaryWardId !== actor.wardId) {
      throw new ForbiddenException('ไม่มีสิทธิ์เข้าถึงคำขอลาของหอผู้ป่วยอื่น');
    }
    return leave;
  }

  async findAll(actor: CurrentUserPayload, query: { status?: string; userId?: string }) {
    const where: Record<string, unknown> = { user: { hospitalId: actor.hospitalId } };
    if (query.status) where.status = query.status;

    if (actor.role === 'NURSE') {
      where.userId = actor.userId;
    } else if (actor.role === 'HEAD_NURSE') {
      where.user = { hospitalId: actor.hospitalId, primaryWardId: actor.wardId };
      if (query.userId) where.userId = query.userId;
    } else if (query.userId) {
      where.userId = query.userId;
    }

    const leaves = await this.prisma.leaveRequest.findMany({
      where,
      include: { user: { select: { id: true, fullName: true, employeeCode: true, primaryWardId: true } } },
      orderBy: { createdAt: 'desc' },
    });
    if (actor.role === 'NURSE') return leaves.map((l) => ({ ...l, needsReplacement: false }));
    const open = await Promise.all(leaves.map((l) => (l.status === 'APPROVED' ? this.openShifts(l) : [])));
    return leaves.map((l, i) => ({ ...l, needsReplacement: open[i].length > 0 }));
  }

  /** สิทธิวันลาคงเหลือของตนเอง (หักเมื่ออนุมัติแล้ว) */
  async balance(actor: CurrentUserPayload) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.userId } });
    return { VACATION: u.annualLeaveBalance, SICK: u.sickLeaveBalance, PERSONAL: u.personalLeaveBalance };
  }

  async findOne(id: string, actor: CurrentUserPayload) {
    return this.getLeaveOrThrow(id, actor);
  }

  async cancel(id: string, actor: CurrentUserPayload) {
    const leave = await this.getLeaveOrThrow(id, actor);
    if (leave.userId !== actor.userId) {
      throw new ForbiddenException('ยกเลิกได้เฉพาะคำขอลาของตนเอง');
    }
    if (leave.status !== 'PENDING') {
      throw new ConflictException('ยกเลิกได้เฉพาะคำขอลาที่ยังรอการอนุมัติ');
    }
    const updated = await this.prisma.leaveRequest.update({ where: { id }, data: { status: 'CANCELLED' } });
    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'CANCEL',
      entityType: 'LeaveRequest',
      entityId: id,
    });
    return updated;
  }

  async approve(id: string, actor: CurrentUserPayload) {
    if (actor.role === 'NURSE') throw new ForbiddenException('ไม่มีสิทธิ์อนุมัติคำขอลา');
    const leave = await this.getLeaveOrThrow(id, actor);
    if (leave.status !== 'PENDING') {
      throw new ConflictException('อนุมัติได้เฉพาะคำขอลาที่ยังรอการอนุมัติ');
    }

    const balanceField = BALANCE_FIELD[leave.leaveType];
    const dayCount = diffDaysInclusive(leave.startDate, leave.endDate);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (balanceField) {
        const current = (await tx.user.findUniqueOrThrow({ where: { id: leave.userId } }))[balanceField];
        await tx.user.update({ where: { id: leave.userId }, data: { [balanceField]: Math.max(0, current - dayCount) } });
      }
      return tx.leaveRequest.update({
        where: { id },
        data: { status: 'APPROVED', decidedById: actor.userId, decidedAt: new Date() },
      });
    });

    let incrementalResolveJobId: string | null = null;
    if (leave.isEmergency) {
      // การอนุมัติลาต้องไม่ล้มเพราะ AI ไม่พร้อม หัวหน้ากด "หาคนแทน" ซ้ำเองได้
      incrementalResolveJobId = await this.startReplacement(leave, actor).catch(() => null);
    }

    await this.notifications.create({
      userId: leave.userId,
      category: 'LEAVE_DECISION',
      title: 'คำขอลาได้รับการอนุมัติ',
      body: incrementalResolveJobId
        ? 'คำขอลาของคุณได้รับการอนุมัติแล้ว ระบบกำลังหาคนแทนให้หัวหน้าตรวจ'
        : 'คำขอลาของคุณได้รับการอนุมัติแล้ว',
      relatedEntityType: 'LeaveRequest',
      relatedEntityId: id,
    });

    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'APPROVE',
      entityType: 'LeaveRequest',
      entityId: id,
      afterJson: { status: 'APPROVED', incrementalResolveJobId },
    });

    return { ...updated, incrementalResolveJobId };
  }

  /** เวรของผู้ลาที่ยังค้างในตารางตั้งแต่วันนี้ไป (ตารางเดือนแรกที่เจอ) */
  private async openShifts(leave: { userId: string; startDate: Date; endDate: Date }) {
    const today = dateFromKey(zonedDateKey(new Date(), 'Asia/Bangkok'));
    const rows = await this.prisma.scheduleAssignment.findMany({
      where: { userId: leave.userId, date: { gte: leave.startDate > today ? leave.startDate : today, lte: leave.endDate } },
      orderBy: { date: 'asc' },
      select: { scheduleId: true, date: true },
    });
    return rows.filter((r) => r.scheduleId === rows[0].scheduleId);
  }

  /** BP-03: หาคนแทนผู้ลา คืน null ถ้าไม่มีเวรค้าง */
  private async startReplacement(
    leave: { id: string; userId: string; startDate: Date; endDate: Date; user: { primaryWardId: string | null } },
    actor: CurrentUserPayload,
  ): Promise<string | null> {
    const { positionLevel } = await this.prisma.user.findUniqueOrThrow({ where: { id: leave.userId }, select: { positionLevel: true } });
    if (!isNursing(positionLevel)) return null;
    const shifts = await this.openShifts(leave);
    if (shifts.length === 0) return null;
    const { aiJobId } = await this.aiJobService.enqueueIncrementalResolve(
      shifts[0].scheduleId,
      { startDate: dateKeyOf(shifts[0].date), endDate: dateKeyOf(shifts[shifts.length - 1].date), reason: 'หาคนแทนผู้ลา (BP-03)' },
      { ...actor, wardId: actor.wardId ?? leave.user.primaryWardId },
      true,
    );
    await this.prisma.leaveRequest.update({ where: { id: leave.id }, data: { incrementalResolveJobId: aiJobId } });
    return aiJobId;
  }

  async requestReplacement(id: string, actor: CurrentUserPayload) {
    const leave = await this.getLeaveOrThrow(id, actor);
    if (leave.status !== 'APPROVED') throw new ConflictException('หาคนแทนได้เฉพาะคำขอลาที่อนุมัติแล้ว');
    const aiJobId = await this.startReplacement(leave, actor);
    if (!aiJobId) throw new ConflictException('ไม่มีเวรของผู้ลาค้างในตาราง หรือผู้ลาเป็นเจ้าหน้าที่ประจำแผนก ซึ่งต้องจัดคนแทนเอง');
    return { aiJobId };
  }

  async replacement(id: string, actor: CurrentUserPayload) {
    const leave = await this.getLeaveOrThrow(id, actor);
    if (!leave.incrementalResolveJobId) throw new NotFoundException('ยังไม่ได้สั่งหาคนแทน');
    const { status, explanation, added, removed } = await this.aiJobService.incrementalDiff(leave.incrementalResolveJobId, actor);
    const slim = (rows: Array<{ fullName: string; date: string; shiftName: string }>) =>
      rows.map(({ fullName, date, shiftName }) => ({ fullName, date, shiftName }));
    return { aiJobId: leave.incrementalResolveJobId, status, explanation, added: slim(added), removed: slim(removed) };
  }

  async reject(id: string, dto: RejectLeaveRequestDto, actor: CurrentUserPayload) {
    if (actor.role === 'NURSE') throw new ForbiddenException('ไม่มีสิทธิ์ปฏิเสธคำขอลา');
    const leave = await this.getLeaveOrThrow(id, actor);
    if (leave.status !== 'PENDING') {
      throw new ConflictException('ปฏิเสธได้เฉพาะคำขอลาที่ยังรอการอนุมัติ');
    }

    const updated = await this.prisma.leaveRequest.update({
      where: { id },
      data: {
        status: 'REJECTED',
        rejectionReason: dto.rejectionReason,
        decidedById: actor.userId,
        decidedAt: new Date(),
      },
    });

    await this.notifications.create({
      userId: leave.userId,
      category: 'LEAVE_DECISION',
      title: 'คำขอลาถูกปฏิเสธ',
      body: dto.rejectionReason,
      relatedEntityType: 'LeaveRequest',
      relatedEntityId: id,
    });

    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'REJECT',
      entityType: 'LeaveRequest',
      entityId: id,
      afterJson: { status: 'REJECTED', rejectionReason: dto.rejectionReason },
    });

    return updated;
  }
}
