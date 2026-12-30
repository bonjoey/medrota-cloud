import type { Prisma } from '@prisma/client';
import { isNursing } from '../common/utils/position-level.util';
import { OvertimeService } from '../overtime/overtime.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { fetchAdjacentAssignments } from './adjacent-assignments';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CreateScheduleDto } from './dto/create-schedule.dto';
import { UpsertAssignmentDto } from './dto/upsert-assignment.dto';
import { presentChangeLogs, STATUS_LABELS } from './change-log.presenter';
import { nameViolations } from '../common/utils/staff-names.util';
import { dutyFilter, fetchLeaveDays, LeaveDay } from '../common/utils/leave-days.util';
import { monthRange } from '../common/utils/zoned-time.util';
import { computeShiftHours } from '../common/utils/shift-time.util';
import { assertWardScope, preferWardSpecificRules } from '../common/utils/scheduling-rules.util';
import { fetchApprovedLeavesPayload } from '../common/utils/approved-leaves.util';
import { FatigueService } from '../fatigue/fatigue.service';
import { AiServiceClient, ConflictCheckResult } from '../ai-service/ai-service.client';

interface ActorContext {
  userId: string;
  hospitalId: string;
  role: string;
  wardId?: string | null;
}

interface FindAllQuery {
  wardId?: string;
  month?: number;
  year?: number;
}

/**
 * FR-A08: สร้างตารางเวรประจำเดือนด้วยมือ (Grid) | FR-A09: แก้ไขพร้อม Change Log
 *
 * หมายเหตุสำคัญ (MVP_ExecutionPlan Sprint 3): การแก้ไขที่นี่เขียน ScheduleChangeLog
 * ทุกครั้งตั้งแต่ Sprint 2 แล้ว เพราะ Sprint 3 (FR-A09) ใช้โครงสร้างเดียวกันต่อ — ไม่ใช่
 * งานที่ทำแล้วทิ้ง การห้าม Double-booking (NO_DOUBLE_BOOKING) บังคับที่ชั้น DB
 * (@@unique([userId, date]) บน ScheduleAssignment) ให้ตรงกับ Hard Constraint เดียวกัน
 * ที่ services/ai ใช้ตอน AI จัดเวร (ADR-0002 — ห้ามมีตรรกะกฎสองชุดที่ขัดกันเอง)
 */
@Injectable()
export class SchedulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly aiServiceClient: AiServiceClient,
    private readonly fatigue: FatigueService,
    private readonly overtime: OvertimeService,
  ) {}

  async create(dto: CreateScheduleDto, actor: ActorContext) {
    const ward = await this.prisma.ward.findFirst({
      where: { id: dto.wardId, hospitalId: actor.hospitalId },
    });
    if (!ward) throw new NotFoundException('ไม่พบหอผู้ป่วยที่ระบุ');
    assertWardScope(dto.wardId, actor);

    const existing = await this.prisma.schedule.findUnique({
      where: { wardId_month_year: { wardId: dto.wardId, month: dto.month, year: dto.year } },
    });
    if (existing) {
      throw new ConflictException('มีตารางเวรของหอผู้ป่วยนี้ในเดือน/ปีนี้อยู่แล้ว');
    }

    const schedule = await this.prisma.schedule.create({
      data: {
        hospitalId: actor.hospitalId,
        wardId: dto.wardId,
        month: dto.month,
        year: dto.year,
        status: 'DRAFT',
        source: 'MANUAL',
      },
    });

    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'CREATE',
      entityType: 'Schedule',
      entityId: schedule.id,
      afterJson: schedule,
    });

    return schedule;
  }

  findAll(actor: ActorContext, query: FindAllQuery) {
    return this.prisma.schedule.findMany({
      where: {
        hospitalId: actor.hospitalId,
        ...(query.wardId ? { wardId: query.wardId } : {}),
        ...(query.month ? { month: query.month } : {}),
        ...(query.year ? { year: query.year } : {}),
        ...(actor.role === 'HEAD_NURSE' ? { wardId: actor.wardId ?? undefined } : {}),
      },
      include: { ward: true, _count: { select: { assignments: true } } },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });
  }

  private async getScheduleOrThrow(id: string, actor: ActorContext) {
    const schedule = await this.prisma.schedule.findFirst({
      where: { id, hospitalId: actor.hospitalId },
    });
    if (!schedule) throw new NotFoundException('ไม่พบตารางเวร');
    assertWardScope(schedule.wardId, actor);
    return schedule;
  }

  async findOne(id: string, actor: ActorContext) {
    const schedule = await this.getScheduleOrThrow(id, actor);
    const assignments = await this.prisma.scheduleAssignment.findMany({
      where: { scheduleId: id },
      include: {
        user: { select: { id: true, fullName: true, employeeCode: true, positionLevel: true } },
        shiftType: true,
      },
      orderBy: { date: 'asc' },
    });

    const ward = await this.prisma.ward.findUnique({ where: { id: schedule.wardId } });
    const range = monthRange(schedule.year, schedule.month);
    const leaveDays = await fetchLeaveDays(this.prisma, { id: { in: [...new Set(assignments.map((a) => a.userId))] } }, range.first, range.next);

    return {
      ...schedule,
      ward,
      assignments,
      summary: this.computeSummary(assignments, leaveDays),
    };
  }

  /** FR-A08: สรุปจำนวนเวรและชั่วโมงรายบุคคลข้างตาราง (ให้ Admin มองเห็นความสมดุล) */
  private computeSummary(
    assignments: Array<{
      userId: string;
      date: Date;
      isOvertime: boolean;
      user: { id: string; fullName: string; employeeCode: string };
      shiftType: { code: string; startTime: string; endTime: string; crossesMidnight: boolean };
    }>,
    leaveDays: LeaveDay[],
  ) {
    const onDuty = dutyFilter(leaveDays);
    const byUser = new Map<
      string,
      { userId: string; fullName: string; employeeCode: string; totalShifts: number; totalHours: number; overtimeShifts: number; vacationDays: number; byShiftTypeCode: Record<string, number> }
    >();

    for (const a of assignments) {
      if (!byUser.has(a.userId)) {
        byUser.set(a.userId, {
          userId: a.userId,
          fullName: a.user.fullName,
          employeeCode: a.user.employeeCode,
          totalShifts: 0,
          totalHours: 0,
          overtimeShifts: 0,
          vacationDays: leaveDays.filter((l) => l.userId === a.userId && l.leaveType === 'VACATION').length,
          byShiftTypeCode: {},
        });
      }
      if (!onDuty(a)) continue;
      const row = byUser.get(a.userId)!;
      row.totalShifts += 1;
      if (a.isOvertime) row.overtimeShifts += 1;
      row.totalHours += computeShiftHours(a.shiftType.startTime, a.shiftType.endTime, a.shiftType.crossesMidnight);
      row.byShiftTypeCode[a.shiftType.code] = (row.byShiftTypeCode[a.shiftType.code] ?? 0) + 1;
    }

    return Array.from(byUser.values()).sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async summary(id: string, actor: ActorContext) {
    const schedule = await this.findOne(id, actor);
    return schedule.summary;
  }

  /** FR-A09: ประวัติการแก้ไขตารางเวร (ผู้แก้ไข + เวลา + ก่อน/หลัง) */
  async changeLogs(id: string, actor: ActorContext) {
    await this.getScheduleOrThrow(id, actor);
    const logs = await this.prisma.scheduleChangeLog.findMany({
      where: { scheduleId: id },
      orderBy: { createdAt: 'desc' },
    });
    return presentChangeLogs(this.prisma, actor.hospitalId, logs);
  }

  /** FR-A08/FR-A09: กำหนด/แก้ไขเวร 1 ช่อง — ห้ามแก้ตารางที่ Published แล้ว */
  async upsertAssignment(scheduleId: string, dto: UpsertAssignmentDto, actor: ActorContext) {
    const schedule = await this.getScheduleOrThrow(scheduleId, actor);
    if (schedule.status === 'PUBLISHED') {
      throw new ConflictException('ตารางเวรที่ประกาศใช้แล้วไม่สามารถแก้ไขผ่านช่องทางนี้ได้');
    }

    const assignmentDate = new Date(dto.date);
    if (assignmentDate.getFullYear() !== schedule.year || assignmentDate.getMonth() + 1 !== schedule.month) {
      throw new BadRequestException('วันที่ที่ระบุไม่อยู่ในเดือน/ปีของตารางเวรนี้');
    }

    const [user, shiftType] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: dto.userId, hospitalId: actor.hospitalId } }),
      this.prisma.shiftType.findFirst({ where: { id: dto.shiftTypeId, hospitalId: actor.hospitalId } }),
    ]);
    if (!user) throw new NotFoundException('ไม่พบบุคลากรที่ระบุ');
    if (!shiftType) throw new NotFoundException('ไม่พบประเภทเวรที่ระบุ');

    const sameDay = await this.prisma.scheduleAssignment.findMany({
      where: { userId: dto.userId, date: assignmentDate },
      include: { shiftType: true },
    });
    if (sameDay.some((a) => a.scheduleId !== scheduleId)) {
      throw new ConflictException(`${user.fullName} มีเวรในวันนี้อยู่แล้วในตารางเวรอื่น`);
    }
    const existing = dto.assignmentId ? sameDay.find((a) => a.id === dto.assignmentId) : dto.add ? undefined : sameDay[0];
    if (dto.assignmentId && !existing) throw new NotFoundException('ไม่พบช่องเวรที่ระบุ');
    // ไม่ได้ระบุว่าแก้เวรไหนหรือเพิ่มเวร = กำหนดเวรของวันนั้นใหม่ เวรอื่นในวันเดียวกันจึงถูกแทนที่ด้วย
    const replaced = dto.assignmentId || dto.add ? [] : sameDay.slice(1);
    const kept = sameDay.filter((a) => a.id !== existing?.id && !replaced.includes(a));
    if (kept.some((a) => a.shiftTypeId === dto.shiftTypeId)) {
      throw new ConflictException(`${user.fullName} มี${shiftType.name}ในวันนี้อยู่แล้ว`);
    }

    const log = (beforeJson: object | undefined, afterJson: object | undefined) => ({
      data: { scheduleId, changedById: actor.userId, changeType: 'MANUAL_EDIT' as const, beforeJson, afterJson },
    });
    const include = { shiftType: true, user: { select: { fullName: true, employeeCode: true } } } as const;
    const assignment = await this.prisma.$transaction(async (tx) => {
      for (const a of replaced) {
        await tx.scheduleAssignment.delete({ where: { id: a.id } });
        await tx.scheduleChangeLog.create(log(a, undefined));
      }
      const saved = existing
        ? await tx.scheduleAssignment.update({
            where: { id: existing.id },
            data: { shiftTypeId: dto.shiftTypeId, isManualOverride: true, isOvertime: dto.isOvertime ?? existing.isOvertime },
            include,
          })
        : await tx.scheduleAssignment.create({
            data: {
              scheduleId,
              userId: dto.userId,
              shiftTypeId: dto.shiftTypeId,
              date: assignmentDate,
              isManualOverride: true,
              isOvertime: dto.isOvertime ?? false,
            },
            include,
          });
      await tx.scheduleChangeLog.create(log(existing, saved));
      return saved;
    });

    return assignment;
  }

  /** ติ๊ก OT หลังประกาศตาราง: นับเป็น OT ในรายงาน OT เท่านั้น คนและเวรในตารางคงเดิม */
  async claimOvertime(scheduleId: string, assignmentId: string, claimed: boolean, actor: CurrentUserPayload) {
    const schedule = await this.getScheduleOrThrow(scheduleId, actor);
    if (schedule.status !== 'PUBLISHED') throw new ConflictException('ตารางนี้ยังไม่ประกาศ ให้ติ๊ก OT ตอนกำหนดเวร');
    const before = await this.prisma.scheduleAssignment.findFirst({ where: { id: assignmentId, scheduleId } });
    if (!before) throw new NotFoundException('ไม่พบช่องเวรที่ระบุ');
    if (before.isOvertime) throw new ConflictException('เวรนี้เป็น OT ในตารางที่ประกาศแล้ว แก้ไม่ได้');
    const saved = await this.prisma.$transaction(async (tx) => {
      // ล็อกรอบเดียวกับตอนปิดรอบ ไม่ให้ติ๊กแทรกระหว่างปิด
      const [period] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status::text AS status FROM overtime_periods
        WHERE "hospitalId" = ${actor.hospitalId} AND month = ${schedule.month} AND year = ${schedule.year} FOR UPDATE`;
      if (period?.status === 'CLOSED') {
        throw new ConflictException('รอบ OT ของเดือนนี้ปิดแล้ว ให้ใช้รายการปรับปรุงในรอบถัดไป');
      }
      const after = await tx.scheduleAssignment.update({
        where: { id: assignmentId },
        data: { overtimeClaimed: claimed },
        include: { shiftType: true, user: { select: { fullName: true, employeeCode: true } } },
      });
      await tx.scheduleChangeLog.create({
        data: { scheduleId, changedById: actor.userId, changeType: 'MANUAL_EDIT', beforeJson: before as object, afterJson: after as object },
      });
      return after;
    });
    await this.overtime.recalculateIfOpen({ month: schedule.month, year: schedule.year }, actor);
    return saved;
  }

  async removeAssignment(scheduleId: string, assignmentId: string, actor: ActorContext) {
    const schedule = await this.getScheduleOrThrow(scheduleId, actor);
    if (schedule.status === 'PUBLISHED') {
      throw new ConflictException('ตารางเวรที่ประกาศใช้แล้วไม่สามารถแก้ไขผ่านช่องทางนี้ได้');
    }

    const assignment = await this.prisma.scheduleAssignment.findFirst({
      where: { id: assignmentId, scheduleId },
    });
    if (!assignment) throw new NotFoundException('ไม่พบช่องเวรที่ระบุ');

    await this.prisma.scheduleAssignment.delete({ where: { id: assignmentId } });
    await this.prisma.scheduleChangeLog.create({
      data: {
        scheduleId,
        changedById: actor.userId,
        changeType: 'MANUAL_EDIT',
        beforeJson: assignment as object,
        reason: 'ลบเวรออกจากตาราง',
      },
    });

    return { success: true };
  }

  /** ลบตารางที่ยังไม่อนุมัติ พร้อมเวรและประวัติการแก้ไข สำเนาเวรที่ลบเก็บไว้ใน audit log */
  async remove(id: string, actor: ActorContext) {
    const schedule = await this.getScheduleOrThrow(id, actor);
    const deleted = await this.prisma.$transaction(async (tx) => {
      const assignments = await this.lockUnapproved(tx, id, 'ลบ');
      await tx.scheduleAssignment.deleteMany({ where: { scheduleId: id } });
      await tx.scheduleChangeLog.deleteMany({ where: { scheduleId: id } });
      await tx.schedule.delete({ where: { id } });
      return assignments;
    });
    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'DELETE',
      entityType: 'Schedule',
      entityId: id,
      beforeJson: { wardId: schedule.wardId, month: schedule.month, year: schedule.year, status: schedule.status, assignments: deleted },
    });
    return { deleted: deleted.length };
  }

  /** ล็อกตารางไม่ให้ถูกอนุมัติหรือประกาศแทรก แล้วคืนเวรทั้งหมดสำหรับเก็บเป็นประวัติ */
  private async lockUnapproved(tx: Prisma.TransactionClient, scheduleId: string, verb: 'ลบ' | 'ล้าง') {
    const [row] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT status::text AS status FROM schedules WHERE id = ${scheduleId} FOR UPDATE`;
    if (!row) throw new NotFoundException('ไม่พบตารางเวร');
    if (row.status === 'APPROVED') throw new ConflictException(`ตารางเวรอนุมัติแล้ว ให้ตีกลับไปแก้ไขก่อนจึง${verb}ได้`);
    if (row.status === 'PUBLISHED') throw new ConflictException(`ตารางเวรที่ประกาศใช้แล้ว${verb}ไม่ได้`);
    const rows = await tx.scheduleAssignment.findMany({
      where: { scheduleId },
      select: { userId: true, shiftTypeId: true, date: true, isOvertime: true },
      orderBy: [{ date: 'asc' }, { userId: 'asc' }],
    });
    return rows.map((a) => ({ ...a, date: a.date.toISOString().slice(0, 10) }));
  }

  /** ล้างเวรและ OT ทั้งเดือนของตารางนี้ วันลา กฎ และเดือนอื่นไม่เปลี่ยน เวรที่ล้างเก็บไว้ในประวัติ */
  async clearAssignments(scheduleId: string, actor: ActorContext) {
    await this.getScheduleOrThrow(scheduleId, actor);
    const cleared = await this.prisma.$transaction(async (tx) => {
      const assignments = await this.lockUnapproved(tx, scheduleId, 'ล้าง');
      if (assignments.length === 0) return 0;
      await tx.scheduleAssignment.deleteMany({ where: { scheduleId } });
      await tx.scheduleChangeLog.create({
        data: {
          scheduleId,
          changedById: actor.userId,
          changeType: 'CLEAR',
          beforeJson: { assignments },
          afterJson: { assignmentCount: 0 },
        },
      });
      return assignments.length;
    });
    if (cleared > 0) {
      await this.auditLog.record({
        hospitalId: actor.hospitalId,
        actorId: actor.userId,
        actorRole: actor.role,
        action: 'CLEAR',
        entityType: 'Schedule',
        entityId: scheduleId,
        beforeJson: { assignmentCount: cleared },
        afterJson: { assignmentCount: 0 },
      });
    }
    return { cleared };
  }

  /**
   * FR-A10 (Sprint 3): ตรวจความขัดแย้งของตารางเวรกับกฎระเบียบทุกข้อ "ในโหมดตรวจสอบ"
   * โดยส่งข้อมูลให้ services/ai ประเมิน (ADR-0002 — ตรรกะกฎชุดเดียวกับที่ AI Solver ใช้)
   *
   * การเลือกกฎ: ใช้กฎระดับ Ward ก่อน ถ้า ruleKey+shiftCode เดียวกันมีทั้งระดับ Ward และ
   * ระดับโรงพยาบาล ให้ใช้ของ Ward เท่านั้น (CON-03 — Ward override นโยบาย default)
   */
  async checkConflicts(id: string, actor: ActorContext): Promise<ConflictCheckResult> {
    const schedule = await this.getScheduleOrThrow(id, actor);

    const monthStart = new Date(schedule.year, schedule.month - 1, 1);
    const monthEnd = new Date(schedule.year, schedule.month, 0);

    const [assignments, rules, shiftTypes, approvedLeaves] = await Promise.all([
      this.prisma.scheduleAssignment.findMany({
        where: { scheduleId: id },
        include: { shiftType: true, user: { select: { positionLevel: true } } },
      }),
      this.prisma.schedulingRule.findMany({
        where: {
          hospitalId: actor.hospitalId,
          ruleType: 'HARD',
          isActive: true,
          OR: [{ wardId: schedule.wardId }, { wardId: null }],
        },
      }),
      this.prisma.shiftType.findMany({ where: { hospitalId: actor.hospitalId } }),
      // FR-A10/APPROVED_LEAVE_BLOCK (MVP 3 Sprint 9): เดิมไม่ได้ส่งข้อมูลนี้ให้ services/ai
      // เลย ทำให้ Approve Gate (ด้านล่าง) ไม่เคยจับการจัดเวรซ้อนกับวันลาที่อนุมัติแล้ว —
      // แก้ให้สอดคล้องกับ ai-job.service.ts (FR-AI01) ที่ส่งข้อมูลนี้อยู่แล้ว
      fetchApprovedLeavesPayload(this.prisma, schedule.wardId, monthStart, monthEnd),
    ]);

    const dedupedRules = preferWardSpecificRules(rules);

    const result = await this.aiServiceClient.checkConflicts({
      hospital_id: actor.hospitalId,
      ward_id: schedule.wardId,
      month: schedule.month,
      year: schedule.year,
      assignments: assignments.map((a) => ({
        assignment_id: a.id,
        user_id: a.userId,
        date: a.date.toISOString().slice(0, 10),
        shift_type_code: a.shiftType.code,
        is_overtime: a.isOvertime || a.overtimeClaimed,
      })),
      support_user_ids: assignments.filter((a) => !isNursing(a.user.positionLevel)).map((a) => a.userId),
      adjacent_assignments: await fetchAdjacentAssignments(this.prisma, assignments.map((a) => a.userId), schedule),
      shift_types: shiftTypes.map((s) => ({
        code: s.code,
        startTime: s.startTime,
        endTime: s.endTime,
        crossesMidnight: s.crossesMidnight,
        compensationRate: Number(s.compensationRate),
      })),
      rules: dedupedRules.map((r) => ({
        rule_key: r.ruleKey,
        rule_type: r.ruleType,
        parameters: r.parameters as unknown as Record<string, unknown>,
        weight: r.weight ?? undefined,
      })),
      approved_leaves: approvedLeaves,
    });

    return nameViolations(this.prisma, actor.hospitalId, result);
  }

  // -------------------------------------------------------------------------
  // FR-A11: Workflow การอนุมัติตารางเวร Draft → Review → Approved → Published
  // -------------------------------------------------------------------------

  /** FR-A11 ขั้นที่ 1: ส่งตารางเวรเข้าสู่กระบวนการตรวจทาน (DRAFT → REVIEW) */
  async submitForReview(id: string, actor: ActorContext) {
    return this.transition(id, actor, 'DRAFT', 'REVIEW', 'SUBMIT_FOR_REVIEW');
  }

  /**
   * FR-A11 ขั้นที่ 2: อนุมัติตารางเวร (REVIEW → APPROVED)
   * ต้องผ่าน FR-A10 Conflict Check ก่อนเสมอ — ห้ามอนุมัติตารางที่ยังมีข้อขัดแย้งกับ
   * Hard Constraint (ตาม MVP_ExecutionPlan Sprint 3 "ตารางที่ผิดกฎถูกจับได้ก่อนบันทึกทุกกรณี")
   */
  async approve(id: string, actor: ActorContext) {
    const conflictResult = await this.checkConflicts(id, actor);
    if (!conflictResult.is_valid) {
      throw new ConflictException({
        message: `ไม่สามารถอนุมัติได้ — ตารางเวรยังมีข้อขัดแย้งกับกฎระเบียบ ${conflictResult.violations.length} รายการ`,
        violations: conflictResult.violations,
      });
    }
    return this.transition(id, actor, 'REVIEW', 'APPROVED', 'APPROVE');
  }

  /**
   * FR-A11 ขั้นที่ 3: ประกาศใช้ตารางเวร (APPROVED → PUBLISHED) — หลังจากนี้บุคลากรเห็น
   * ตารางได้ (FR-U01/U02) และห้ามแก้ไขผ่าน upsertAssignment/removeAssignment อีก
   */
  async publish(id: string, actor: ActorContext) {
    const schedule = await this.transition(id, actor, 'APPROVED', 'PUBLISHED', 'PUBLISH');
    await this.prisma.schedule.update({
      where: { id },
      data: { publishedAt: new Date(), publishedById: actor.userId },
    });
    // BP-05: ประกาศตารางแล้วต้องได้คะแนนความเหนื่อยล้าทุกครั้ง
    await this.fatigue.calculateQuietly([{ month: schedule.month, year: schedule.year }], actor.hospitalId, schedule.wardId);
    return schedule;
  }

  /** ตีกลับให้แก้ไข — REVIEW/APPROVED → DRAFT พร้อมเหตุผล (ไม่ใช่ FR เฉพาะ แต่จำเป็นต่อการใช้งานจริง) */
  async sendBackToDraft(id: string, actor: ActorContext, reason: string) {
    const schedule = await this.getScheduleOrThrow(id, actor);
    if (schedule.status !== 'REVIEW' && schedule.status !== 'APPROVED') {
      throw new ConflictException('ตีกลับได้เฉพาะตารางที่รอตรวจทานหรืออนุมัติแล้วเท่านั้น');
    }
    return this.transition(id, actor, schedule.status, 'DRAFT', 'STATUS_CHANGE', reason);
  }

  private async transition(
    id: string,
    actor: ActorContext,
    fromStatus: 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED',
    toStatus: 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED',
    changeType: string,
    reason?: string,
  ) {
    const schedule = await this.getScheduleOrThrow(id, actor);
    if (schedule.status !== fromStatus) {
      throw new ConflictException(
        `สถานะตารางเปลี่ยนไปแล้ว (ตอนนี้${STATUS_LABELS[schedule.status]}) กรุณาโหลดหน้าใหม่`,
      );
    }

    const updated = await this.prisma.schedule.update({
      where: { id },
      data: { status: toStatus },
    });

    await this.prisma.scheduleChangeLog.create({
      data: {
        scheduleId: id,
        changedById: actor.userId,
        changeType: 'STATUS_CHANGE',
        beforeJson: { status: fromStatus },
        afterJson: { status: toStatus },
        reason,
      },
    });

    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: changeType,
      entityType: 'Schedule',
      entityId: id,
      beforeJson: { status: fromStatus },
      afterJson: { status: toStatus },
    });

    return updated;
  }
}
