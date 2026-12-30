import { isNursing, NursingLevel } from '../common/utils/position-level.util';
import { isLongShift, shiftsOfSize, slotsOf } from '../common/utils/shift-coverage.util';
import { fetchAdjacentAssignments } from '../schedules/adjacent-assignments';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PositionLevel } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AiQueueService } from './ai-queue.service';
import { CreateScheduleSuggestDto } from './dto/create-schedule-suggest.dto';
import { CreateIncrementalResolveDto } from './dto/create-incremental-resolve.dto';
import { assertWardScope, preferWardSpecificRules } from '../common/utils/scheduling-rules.util';
import { fetchForecastDemand } from '../forecast/forecast-demand.util';
import { fetchPriorFatigueScores } from '../fatigue/fatigue-scores.util';
import { dateFromKey, dateKeyOf, thaiDay, monthRange } from '../common/utils/zoned-time.util';
import { readableMessages } from '../common/utils/staff-names.util';
import { NotificationsService } from '../notifications/notifications.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';

interface AssignmentExplanation {
  user_id: string;
  date: string;
  shift_type_code: string;
  reasons: string[];
  change_impact_if_swapped?: string | null;
}

interface ScheduleSuggestResult {
  status: 'OPTIMAL' | 'TIMEOUT_BEST_EFFORT' | 'INFEASIBLE';
  assignments: AssignmentExplanation[];
  quality_score?: Record<string, unknown> | null;
  infeasible_reason?: {
    conflicting_rule_keys: string[];
    explanation: string;
    suggested_relaxations: string[];
  } | null;
  solve_time_seconds: number;
}

/** จำนวนคนต่อเวรแยกระดับของตารางปัจจุบัน ในรูปแบบ required_fte ของ services/ai */
function currentStaffing(rows: Array<{ date: Date; shiftType: { code: string }; user: { positionLevel: PositionLevel } }>) {
  const counts = new Map<string, { date: string; shift_type_code: string; rn: number; pn: number; na: number }>();
  for (const r of rows) {
    if (!isNursing(r.user.positionLevel)) continue;
    const date = dateKeyOf(r.date);
    const key = `${date}|${r.shiftType.code}`;
    const need = counts.get(key) ?? { date, shift_type_code: r.shiftType.code, rn: 0, pn: 0, na: 0 };
    need[(r.user.positionLevel as NursingLevel).toLowerCase() as 'rn' | 'pn' | 'na'] += 1;
    counts.set(key, need);
  }
  return [...counts.values()];
}

/**
 * FR-AI01 (MVP 2 Sprint 5): Auto-suggest ตารางเวรด้วย AI
 *
 * หน้าที่: สร้าง AiJob แล้วส่งเข้า Queue (Producer) → ให้ Python worker ดึงไปประมวลผล
 * (ADR-0002) → poll สถานะ (lazy-sync จาก BullMQ เข้า Postgres ตอนถูกเรียก) → นำผลไปสร้าง
 * Schedule จริงตอน apply — NestJS เป็นเจ้าของข้อมูลเสมอ (Python ไม่แตะ Postgres ตรง ๆ)
 */
@Injectable()
export class AiJobService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly aiQueue: AiQueueService,
    private readonly notifications: NotificationsService,
  ) {}

  async enqueueScheduleSuggest(dto: CreateScheduleSuggestDto, actor: CurrentUserPayload) {
    assertWardScope(dto.wardId, actor);
    const payload = await this.buildSuggestPayload(dto.wardId, dto.month, dto.year, actor, dto.useForecast ?? true, dto.shiftHours);
    if (payload.allowed_shift_codes.length === 0) {
      throw new BadRequestException('ยังไม่มีประเภทเวรตามความยาวที่เลือก กรุณาเพิ่มที่หน้าประเภทเวร');
    }

    const aiJob = await this.prisma.aiJob.create({
      data: {
        jobType: 'SCHEDULE_SUGGEST',
        hospitalId: actor.hospitalId,
        wardId: dto.wardId,
        status: 'QUEUED',
        requestPayload: this.withoutFatigue(payload),
      },
    });

    // bullmq jobId = AiJob.id เดียวกันเป๊ะ ๆ — ไม่ต้องมีคอลัมน์แยกมาจับคู่สองฝั่ง
    await this.aiQueue.queue.add(
      'SCHEDULE_SUGGEST',
      { ai_job_id: aiJob.id, payload },
      { jobId: aiJob.id },
    );

    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'AI_SCHEDULE_SUGGEST_ENQUEUE',
      entityType: 'AiJob',
      entityId: aiJob.id,
      afterJson: { status: aiJob.status, wardId: dto.wardId, month: dto.month, year: dto.year },
    });

    return {
      aiJobId: aiJob.id,
      status: aiJob.status,
      usesForecast: payload.required_fte.length > 0,
      shiftsWithoutRequirement: await this.shiftsWithoutRequirement(actor.hospitalId, payload),
    };
  }

  /** เวรที่ไม่มีทั้งผลคาดการณ์และกฎขั้นต่ำ: ตัวจัดเวรไม่รู้ว่าต้องใช้กี่คน จึงอาจปล่อยว่างทั้งเดือน */
  private async shiftsWithoutRequirement(
    hospitalId: string,
    payload: Awaited<ReturnType<AiJobService['buildSuggestPayload']>>,
  ): Promise<string[]> {
    const required = new Set([
      ...payload.required_fte.map((n) => n.shift_type_code),
      ...payload.rules
        .filter((r) => r.rule_type === 'HARD' && r.rule_key === 'MIN_STAFF_PER_SHIFT' && Number(r.parameters?.min) > 0)
        .map((r) => String(r.parameters.shiftCode)),
    ]);
    const shiftTypes = await this.prisma.shiftType.findMany({ where: { hospitalId }, orderBy: { startTime: 'asc' } });
    // เวร 12 ชม. ใช้กฎขั้นต่ำของเวร 8 ชม. ที่เวลาตรงกันได้ จึงดูเป็นช่วงเวลา
    const covered = new Set(shiftTypes.filter((s) => required.has(s.code)).flatMap(slotsOf));
    return shiftTypes
      .filter((s) => payload.allowed_shift_codes.includes(s.code) && slotsOf(s).some((slot) => !covered.has(slot)))
      .map((s) => s.name);
  }

  /** คะแนนรายบุคคลส่งให้ Solver เท่านั้น ไม่เก็บใน AiJob เพราะผู้ดูแลระบบเปิดดู AiJob ได้ */
  private withoutFatigue(payload: object): object {
    return { ...payload, fatigue_scores: undefined };
  }

  /**
   * FR-AI01 ขั้นที่ 5 (MVP 2 Sprint 8): จัดเวรใหม่เฉพาะช่วงวันที่ระบุของตารางเวรที่มีอยู่
   * แล้ว — วันนอกช่วงถูกตรึงด้วย fixed_assignments ทั้งหมด (ไม่กระทบคนอื่นที่ไม่เกี่ยวข้อง)
   * ใช้ได้กับตารางเวรทุกสถานะรวมถึง PUBLISHED (ต่างจาก upsertAssignment ที่ห้ามแก้ตาราง
   * ที่ประกาศใช้แล้ว) เพราะเป็นช่องทางที่ผ่าน AI ตรวจ Hard Constraint ซ้ำเสมอ ไม่ใช่แก้มือดิบ ๆ
   */
  async enqueueIncrementalResolve(
    scheduleId: string,
    dto: CreateIncrementalResolveDto,
    actor: CurrentUserPayload,
    /** หาคนแทนผู้ลาเท่านั้น: คนอื่นได้เวรเดิม และจำนวนคนต่อเวรต้องไม่ลดลง */
    replaceOnly = false,
  ) {
    const schedule = await this.prisma.schedule.findFirst({
      where: { id: scheduleId, hospitalId: actor.hospitalId },
    });
    if (!schedule) throw new NotFoundException('ไม่พบตารางเวร');
    assertWardScope(schedule.wardId, actor);

    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    if (endDate < startDate) {
      throw new BadRequestException('ช่วงวันที่ไม่ถูกต้อง (วันสิ้นสุดต้องไม่ก่อนวันเริ่ม)');
    }

    const monthStart = new Date(schedule.year, schedule.month - 1, 1);
    const monthEnd = new Date(schedule.year, schedule.month, 0);
    if (startDate < monthStart || endDate > monthEnd) {
      throw new BadRequestException('ช่วงวันที่ต้องอยู่ภายในเดือน/ปีของตารางเวรนี้');
    }

    const [basePayload, existingAssignments] = await Promise.all([
      this.buildSuggestPayload(schedule.wardId, schedule.month, schedule.year, actor),
      this.prisma.scheduleAssignment.findMany({
        where: { scheduleId },
        include: { shiftType: true, user: { select: { positionLevel: true } } },
      }),
    ]);

    // คนที่ลาอนุมัติแล้วขึ้นเวรไม่ได้อยู่ดี ถ้ายังตรึงเวรเดิมไว้ ตัวจัดเวรจะหาคำตอบไม่ได้เลย
    const onLeave = (userId: string, date: string) =>
      basePayload.approved_leaves.some((l) => l.user_id === userId && l.start_date <= date && l.end_date >= date);
    const staying = existingAssignments.filter((a) => !onLeave(a.userId, dateKeyOf(a.date)));
    const fixedAssignments = staying.map((a) => ({
      assignment_id: a.id,
      user_id: a.userId,
      date: a.date.toISOString().slice(0, 10),
      shift_type_code: a.shiftType.code,
      is_overtime: a.isOvertime || a.overtimeClaimed,
    }));

    const payload = {
      ...basePayload,
      // จัดใหม่บางช่วงต้องใช้เวรแบบเดียวกับตารางเดิม ไม่เปลี่ยนจาก 8 เป็น 12 ชม. เอง
      allowed_shift_codes: shiftsOfSize(
        basePayload.shift_types,
        existingAssignments.length > 0 ? existingAssignments.map((a) => (isLongShift(a.shiftType) ? 12 : 8)) : [8],
      ).map((s) => s.code),
      fixed_assignments: fixedAssignments,
      resolve_window: { start_date: dto.startDate, end_date: dto.endDate },
      ...(replaceOnly
        ? {
            keep_assigned_in_window: true,
            required_fte: currentStaffing(
              existingAssignments.filter((a) => dateKeyOf(a.date) >= dto.startDate && dateKeyOf(a.date) <= dto.endDate),
            ),
          }
        : {}),
    };

    const aiJob = await this.prisma.aiJob.create({
      data: {
        jobType: 'INCREMENTAL_RESOLVE',
        hospitalId: actor.hospitalId,
        wardId: schedule.wardId,
        status: 'QUEUED',
        requestPayload: this.withoutFatigue(payload),
      },
    });

    await this.aiQueue.queue.add(
      'INCREMENTAL_RESOLVE',
      { ai_job_id: aiJob.id, payload },
      { jobId: aiJob.id },
    );

    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'AI_INCREMENTAL_RESOLVE_ENQUEUE',
      entityType: 'AiJob',
      entityId: aiJob.id,
      afterJson: { scheduleId, startDate: dto.startDate, endDate: dto.endDate, reason: dto.reason },
    });

    return { aiJobId: aiJob.id, status: aiJob.status };
  }

  async getStatus(aiJobId: string, actor: CurrentUserPayload) {
    const aiJob = await this.getAiJobOrThrow(aiJobId, actor);
    if (aiJob.status === 'QUEUED' || aiJob.status === 'RUNNING') {
      await this.syncFromQueue(aiJob.id, aiJob.status, aiJob.startedAt);
      return this.getAiJobOrThrow(aiJobId, actor);
    }
    return aiJob;
  }

  /** เทียบผลจัดเวรแทนกับตารางปัจจุบัน เฉพาะช่วงที่ขอให้จัดใหม่ */
  async incrementalDiff(aiJobId: string, actor: CurrentUserPayload) {
    const aiJob = await this.getStatus(aiJobId, actor);
    const payload = aiJob.requestPayload as unknown as { month: number; year: number; resolve_window: { start_date: string; end_date: string } };
    const window = payload.resolve_window;
    const schedule = await this.prisma.schedule.findUniqueOrThrow({
      where: { wardId_month_year: { wardId: aiJob.wardId as string, month: payload.month, year: payload.year } },
      include: {
        assignments: {
          // AI ไม่จัดเวรให้เจ้าหน้าที่ประจำแผนก เวรของเขาจึงต้องไม่ถูกมองว่าหายไป
          where: { date: { gte: dateFromKey(window.start_date), lte: dateFromKey(window.end_date) }, user: { positionLevel: { not: 'STAFF' } } },
          include: { shiftType: true, user: { select: { fullName: true } } },
        },
      },
    });
    if (aiJob.status !== 'SUCCEEDED') {
      const reason = (aiJob.infeasibleReason as { explanation?: string } | null)?.explanation;
      const [explanation] = reason ? await readableMessages(this.prisma, actor.hospitalId, [reason]) : [null];
      return { schedule, status: aiJob.status, explanation, added: [], removed: [] };
    }
    const wanted = (aiJob.resultPayload as unknown as ScheduleSuggestResult).assignments.filter(
      (a) => a.date >= window.start_date && a.date <= window.end_date,
    );
    const key = (userId: string, date: string, code: string) => `${userId}|${date}|${code}`;
    const current = new Set(schedule.assignments.map((a) => key(a.userId, dateKeyOf(a.date), a.shiftType.code)));
    const target = new Set(wanted.map((a) => key(a.user_id, a.date, a.shift_type_code)));
    const added = wanted.filter((a) => !current.has(key(a.user_id, a.date, a.shift_type_code)));
    const removed = schedule.assignments.filter((a) => !target.has(key(a.userId, dateKeyOf(a.date), a.shiftType.code)));
    const [people, shiftTypes] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: added.map((a) => a.user_id) } }, select: { id: true, fullName: true } }),
      this.prisma.shiftType.findMany({ where: { hospitalId: actor.hospitalId } }),
    ]);
    const shiftOf = new Map(shiftTypes.map((s) => [s.code, s]));
    return {
      schedule,
      status: aiJob.status,
      explanation: null,
      added: added.map((a) => ({
        userId: a.user_id,
        fullName: people.find((p) => p.id === a.user_id)?.fullName ?? '',
        date: a.date,
        shiftTypeId: shiftOf.get(a.shift_type_code)!.id,
        shiftName: shiftOf.get(a.shift_type_code)!.name,
        reasons: a.reasons,
      })),
      removed: removed.map((a) => ({ isOvertime: a.isOvertime, overtimeClaimed: a.overtimeClaimed, assignmentId: a.id, userId: a.userId, fullName: a.user.fullName, date: dateKeyOf(a.date), shiftName: a.shiftType.name })),
    };
  }

  /** นำผลจัดเวรแทนไปใช้ แก้เฉพาะช่องที่ต่างในช่วงนั้น จึงใช้กับตารางที่ประกาศแล้วได้ */
  private async applyIncremental(aiJobId: string, createdAt: Date, actor: CurrentUserPayload) {
    const { schedule, added, removed } = await this.incrementalDiff(aiJobId, actor);
    const changedSince = await this.prisma.scheduleChangeLog.count({ where: { scheduleId: schedule.id, createdAt: { gt: createdAt } } });
    if (changedSince > 0) throw new ConflictException('ตารางเวรถูกแก้หลังจากระบบคำนวณ กรุณากด "หาคนแทน" ใหม่');

    const slots = new Map([...removed, ...added].map((x) => [`${x.date}|${x.shiftName}`, { date: x.date, shiftName: x.shiftName }]));
    const inSlot = (list: Array<{ date: string; shiftName: string; fullName: string }>, s: { date: string; shiftName: string }) =>
      list.filter((x) => x.date === s.date && x.shiftName === s.shiftName).map((x) => x.fullName);
    const changes = [...slots.values()].map((s) => ({ ...s, out: inSlot(removed, s), in: inSlot(added, s) }));

    await this.prisma.$transaction(async (tx) => {
      await tx.scheduleAssignment.deleteMany({ where: { id: { in: removed.map((r) => r.assignmentId) } } });
      await tx.scheduleAssignment.createMany({
        data: added.map((a) => ({
          scheduleId: schedule.id,
          userId: a.userId,
          shiftTypeId: a.shiftTypeId,
          date: dateFromKey(a.date),
          // รับเวรต่อจากคนที่ลา ถ้าเวรนั้นเป็น OT คนแทนก็ได้ OT
          isOvertime: removed.some((r) => r.isOvertime && r.date === a.date && r.shiftName === a.shiftName),
          overtimeClaimed: removed.some((r) => r.overtimeClaimed && r.date === a.date && r.shiftName === a.shiftName),
          explanation: { reasons: a.reasons } as object,
        })),
      });
      await tx.scheduleChangeLog.create({
        data: {
          scheduleId: schedule.id,
          changedById: actor.userId,
          changeType: 'INCREMENTAL_RESOLVE',
          afterJson: { aiJobId, added: added.length, removed: removed.length, changes } as object,
        },
      });
    });
    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'AI_INCREMENTAL_APPLY',
      entityType: 'Schedule',
      entityId: schedule.id,
      afterJson: { aiJobId, added: added.length, removed: removed.length },
    });
    if (schedule.status === 'PUBLISHED') {
      await this.notifications.createMany(
        added.map((a) => ({
          userId: a.userId,
          category: 'SCHEDULE_CHANGED',
          title: 'คุณได้รับเวรเพิ่ม',
          body: `${a.shiftName} วันที่ ${thaiDay(a.date)} แทนผู้ที่ลา`,
          relatedEntityType: 'Schedule',
          relatedEntityId: schedule.id,
        })),
      );
    }
    return this.prisma.schedule.findUnique({ where: { id: schedule.id } });
  }

  async applySuggestion(aiJobId: string, actor: CurrentUserPayload) {
    const aiJob = await this.getStatus(aiJobId, actor);
    if (aiJob.status !== 'SUCCEEDED') {
      throw new ConflictException(
        'งาน AI นี้ยังไม่เสร็จหรือไม่สำเร็จ (อาจเป็น Infeasible) จึงยังนำไปสร้างตารางเวรไม่ได้',
      );
    }
    if (!aiJob.wardId) {
      throw new BadRequestException('งานนี้ไม่ได้ผูกกับหอผู้ป่วยใด');
    }
    assertWardScope(aiJob.wardId, actor);
    if (aiJob.jobType === 'INCREMENTAL_RESOLVE') return this.applyIncremental(aiJobId, aiJob.createdAt, actor);

    const requestPayload = aiJob.requestPayload as unknown as { month: number; year: number };
    const result = aiJob.resultPayload as unknown as ScheduleSuggestResult;

    const existingSchedule = await this.prisma.schedule.findUnique({
      where: {
        wardId_month_year: { wardId: aiJob.wardId, month: requestPayload.month, year: requestPayload.year },
      },
    });
    if (existingSchedule && existingSchedule.status === 'PUBLISHED') {
      throw new ConflictException('ตารางเวรเดือนนี้ประกาศใช้แล้ว ไม่สามารถแทนที่ด้วยผลเสนอของ AI ได้');
    }

    const shiftTypes = await this.prisma.shiftType.findMany({ where: { hospitalId: actor.hospitalId } });
    const shiftTypeByCode = new Map(shiftTypes.map((s) => [s.code, s]));

    const scheduleId = await this.prisma.$transaction(async (tx) => {
      const scheduleRow = existingSchedule
        ? await tx.schedule.update({
            where: { id: existingSchedule.id },
            data: {
              source: 'AI',
              aiJobId: aiJob.id,
              qualityScore: (result.quality_score ?? null) as object,
            },
          })
        : await tx.schedule.create({
            data: {
              hospitalId: actor.hospitalId,
              wardId: aiJob.wardId as string,
              month: requestPayload.month,
              year: requestPayload.year,
              status: 'DRAFT',
              source: 'AI',
              aiJobId: aiJob.id,
              qualityScore: (result.quality_score ?? null) as object,
            },
          });

      // เครื่องหมาย OT เป็นการตัดสินใจของหัวหน้า ถ้า AI ให้คนเดิมขึ้นเวรเดิม ต้องไม่หาย
      const slotKey = (userId: string, date: Date, shiftTypeId: string) => `${userId}|${dateKeyOf(date)}|${shiftTypeId}`;
      const overtimeSlots = new Set<string>();
      if (existingSchedule) {
        const marked = await tx.scheduleAssignment.findMany({ where: { scheduleId: scheduleRow.id, isOvertime: true } });
        for (const a of marked) overtimeSlots.add(slotKey(a.userId, a.date, a.shiftTypeId));
        await tx.scheduleAssignment.deleteMany({ where: { scheduleId: scheduleRow.id, user: { positionLevel: { not: 'STAFF' } } } });
      }

      const rows = result.assignments
        .map((a) => {
          const shiftType = shiftTypeByCode.get(a.shift_type_code);
          if (!shiftType) return null;
          return {
            scheduleId: scheduleRow.id,
            userId: a.user_id,
            shiftTypeId: shiftType.id,
            date: new Date(a.date),
            isOvertime: overtimeSlots.has(slotKey(a.user_id, new Date(a.date), shiftType.id)),
            explanation: {
              reasons: a.reasons,
              change_impact_if_swapped: a.change_impact_if_swapped ?? null,
            } as object,
          };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);

      if (rows.length > 0) {
        await tx.scheduleAssignment.createMany({ data: rows });
      }

      await tx.scheduleChangeLog.create({
        data: {
          scheduleId: scheduleRow.id,
          changedById: actor.userId,
          changeType: 'AI_RESOLVE',
          afterJson: { aiJobId: aiJob.id, assignmentCount: rows.length } as object,
        },
      });

      return scheduleRow.id;
    });

    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'AI_SCHEDULE_APPLY',
      entityType: 'Schedule',
      entityId: scheduleId,
      afterJson: { aiJobId: aiJob.id },
    });

    return this.prisma.schedule.findUnique({ where: { id: scheduleId } });
  }

  private async getAiJobOrThrow(id: string, actor: CurrentUserPayload) {
    const aiJob = await this.prisma.aiJob.findFirst({ where: { id, hospitalId: actor.hospitalId } });
    if (!aiJob) throw new NotFoundException('ไม่พบงาน AI นี้');
    if (aiJob.wardId) assertWardScope(aiJob.wardId, actor);
    return aiJob;
  }

  /**
   * ADR-0002 ("NestJS poll ผ่าน Job ID"): sync สถานะล่าสุดจาก BullMQ เข้า Postgres แบบ
   * lazy ตอนถูก poll เท่านั้น (ไม่ต้องมี listener process แยก) — Python ไม่แตะ Postgres เลย
   */
  private async syncFromQueue(
    aiJobId: string,
    currentStatus: string,
    startedAt: Date | null,
  ): Promise<void> {
    const job = await this.aiQueue.queue.getJob(aiJobId);
    if (!job) return;

    const state = await job.getState();

    if (state === 'completed') {
      const result = job.returnvalue as ScheduleSuggestResult;
      const isInfeasible = result?.status === 'INFEASIBLE';
      await this.prisma.aiJob.update({
        where: { id: aiJobId },
        data: {
          status: isInfeasible ? 'FAILED' : 'SUCCEEDED',
          resultPayload: result as unknown as object,
          infeasibleReason: isInfeasible ? (result.infeasible_reason as unknown as object) : undefined,
          finishedAt: new Date(),
          startedAt: startedAt ?? new Date(job.processedOn ?? Date.now()),
        },
      });
      return;
    }

    if (state === 'failed') {
      await this.prisma.aiJob.update({
        where: { id: aiJobId },
        data: {
          status: 'FAILED',
          infeasibleReason: {
            conflicting_rule_keys: [],
            explanation: job.failedReason ?? 'Job ล้มเหลวโดยไม่ทราบสาเหตุ',
            suggested_relaxations: [],
          } as object,
          finishedAt: new Date(),
        },
      });
      return;
    }

    if (state === 'active' && currentStatus === 'QUEUED') {
      await this.prisma.aiJob.update({
        where: { id: aiJobId },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
    }
  }

  /** สร้าง payload ตามสัญญา ScheduleSuggestRequest (services/ai/app/schemas.py) เป๊ะ ๆ (ADR-0002) */
  private async buildSuggestPayload(
    wardId: string,
    month: number,
    year: number,
    actor: CurrentUserPayload,
    useForecast = false,
    shiftHours: number[] = [8],
  ) {
    const ward = await this.prisma.ward.findFirst({ where: { id: wardId, hospitalId: actor.hospitalId } });
    if (!ward) throw new NotFoundException('ไม่พบหอผู้ป่วยที่ระบุ');

    const [staff, shiftTypes, rules, approvedLeaves] = await Promise.all([
      this.prisma.user.findMany({
        where: { hospitalId: actor.hospitalId, primaryWardId: wardId, status: 'ACTIVE', positionLevel: { not: 'STAFF' } },
      }),
      this.prisma.shiftType.findMany({ where: { hospitalId: actor.hospitalId } }),
      this.prisma.schedulingRule.findMany({
        where: { hospitalId: actor.hospitalId, isActive: true, OR: [{ wardId: null }, { wardId }] },
      }),
      this.prisma.leaveRequest.findMany({
        where: { status: 'APPROVED', user: { primaryWardId: wardId } },
      }),
    ]);

    const range = monthRange(year, month);
    const [hospital, holidays, demand, fatigueScores] = await Promise.all([
      this.prisma.hospital.findUniqueOrThrow({ where: { id: actor.hospitalId }, select: { maxHoursPerMonth: true } }),
      this.prisma.publicHoliday.findMany({
        where: { hospitalId: actor.hospitalId, date: { gte: dateFromKey(range.first), lt: dateFromKey(range.next) } },
      }),
      useForecast ? fetchForecastDemand(this.prisma, wardId, year, month) : null,
      fetchPriorFatigueScores(this.prisma, wardId, year, month),
    ]);

    const dedupedRules = preferWardSpecificRules(rules);
    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0);

    return {
      hospital_id: actor.hospitalId,
      ward_id: wardId,
      month,
      year,
      staff: staff.map((u) => ({ user_id: u.id, position_level: u.positionLevel, ward_id: wardId })),
      shift_types: shiftTypes.map((s) => ({
        code: s.code,
        startTime: s.startTime,
        endTime: s.endTime,
        crossesMidnight: s.crossesMidnight,
        compensationRate: Number(s.compensationRate),
      })),
      allowed_shift_codes: shiftsOfSize(shiftTypes, shiftHours).map((s) => s.code),
      rules: dedupedRules.map((r) => ({
        rule_key: r.ruleKey,
        rule_type: r.ruleType,
        parameters: r.parameters as Record<string, unknown>,
        weight: r.weight ?? undefined,
      })),
      approved_leaves: approvedLeaves
        .filter((l) => l.startDate <= monthEnd && l.endDate >= monthStart)
        .map((l) => ({
          user_id: l.userId,
          start_date: l.startDate.toISOString().slice(0, 10),
          end_date: l.endDate.toISOString().slice(0, 10),
        })),
      holidays: holidays.map((h) => dateKeyOf(h.date)),
      adjacent_assignments: await fetchAdjacentAssignments(this.prisma, staff.map((u) => u.id), { year, month }),
      required_fte: demand ?? [],
      fatigue_scores: fatigueScores,
      max_hours_per_month: hospital.maxHoursPerMonth,
      time_limit_seconds: 50,
    };
  }
}
