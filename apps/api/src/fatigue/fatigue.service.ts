import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, WardType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AiServiceClient, FatigueBatchPayload, FatigueScorePayload } from '../ai-service/ai-service.client';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { assertWardScope } from '../common/utils/scheduling-rules.util';
import {
  dateFromKey,
  dateKeyOf,
  MINUTE_MS,
  monthRange,
  monthsBetween,
  shiftDateKey,
  zonedWallTime,
} from '../common/utils/zoned-time.util';
import { calculateMonth, CalculatedLine } from '../overtime/overtime.calculator';
import { DecideAlertDto, ThresholdsDto } from './dto/fatigue.dto';

interface Period {
  month: number;
  year: number;
}

type Shift = FatigueBatchPayload['people'][number]['shifts'][number];

export const DEFAULT_THRESHOLDS: Record<WardType, { WARNING: number; CRITICAL: number }> = {
  ICU: { WARNING: 60, CRITICAL: 80 },
  ER: { WARNING: 60, CRITICAL: 80 },
  GENERAL: { WARNING: 65, CRITICAL: 85 },
  OTHER: { WARNING: 65, CRITICAL: 85 },
};
const LOOKBACK_DAYS = 28;
const LEVEL_ORDER = { NORMAL: 0, WARNING: 1, CRITICAL: 2 } as Record<string, number>;
/** กลุ่มเล็กกว่านี้ ภาพรวมจะเดาได้ว่าเป็นใคร จึงไม่แสดงให้ผู้บริหาร */
export const MIN_GROUP_SIZE = 5;
/** BP-05 EX-2: เกินเกณฑ์พร้อมกันหลายคน = กำลังคนของ Ward อาจไม่พอ */
const isStructural = (atRisk: number, people: number) => atRisk >= 3 && atRisk / people >= 0.2;
const label = (p: Period) => `${String(p.month).padStart(2, '0')}/${p.year}`;

/**
 * FR-AI03, FR-R04, BP-05
 *
 * Ethical Guardrails: คะแนนรายบุคคลออกจาก Service นี้ได้ 2 ทางเท่านั้น คือ mine() (เจ้าตัว) และ
 * wardDetail()/previewSchedule() สำหรับ HEAD_NURSE ของ Ward นั้น ผู้ดูแลระบบและผู้บริหารได้เฉพาะ
 * จำนวนรวมระดับ Ward และห้ามใส่คะแนนลง Audit Log
 */
@Injectable()
export class FatigueService {
  private readonly logger = new Logger(FatigueService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly notifications: NotificationsService,
    private readonly ai: AiServiceClient,
  ) {}

  // ---------------------------------------------------------------- คำนวณ

  /** เวลาทำงานของแต่ละคน: ใช้เวลาลงงานจริงก่อน ไม่มีจึงใช้แผนและกำกับว่าเป็นค่าประมาณ (EX-1) */
  private async score(hospitalId: string, where: Prisma.UserWhereInput, startKey: string, endKey: string, draftScheduleId?: string) {
    const hospital = await this.prisma.hospital.findUniqueOrThrow({
      where: { id: hospitalId },
      include: { fatiguePolicy: true, overtimePolicy: { select: { midnightShiftNextDay: true } } },
    });
    const timeZone = hospital.timezone;
    const midnightShiftNextDay = hospital.overtimePolicy?.midnightShiftNextDay ?? true;
    const fromKey = shiftDateKey(startKey, -LOOKBACK_DAYS);
    const window = { gte: dateFromKey(shiftDateKey(fromKey, -2)), lte: dateFromKey(shiftDateKey(endKey, 2)) };
    const scheduleFilter: Prisma.ScheduleWhereInput = draftScheduleId
      ? { OR: [{ status: 'PUBLISHED' }, { id: draftScheduleId }] }
      : { status: 'PUBLISHED' };

    const users = await this.prisma.user.findMany({
      where: { AND: [{ hospitalId, primaryWardId: { not: null } }, where] },
      select: {
        id: true,
        fullName: true,
        employeeCode: true,
        primaryWard: { select: { id: true, name: true, wardType: true } },
        scheduleAssignments: { where: { date: window, schedule: scheduleFilter }, include: { shiftType: true } },
        timeAttendanceRecords: { where: { workDate: window, excludedFromCalc: false } },
        leaveRequests: { where: { status: 'APPROVED', startDate: { lte: window.lte }, endDate: { gte: window.gte } } },
      },
    });
    const confirmedAbsent = new Set(
      (
        await this.prisma.overtimeLine.findMany({
          where: {
            kind: 'ABSENT',
            resolvedAt: { not: null },
            workDate: window,
            overtimeRecord: { userId: { in: users.map((u) => u.id) } },
          },
          select: { assignmentId: true },
        })
      ).map((l) => l.assignmentId),
    );

    const people = users.map((u) => {
      const isNight = new Map(u.scheduleAssignments.map((a) => [a.id, a.shiftType.crossesMidnight]));
      const lines = monthsBetween(fromKey, endKey).flatMap((p) =>
        calculateMonth({
          ...p,
          timeZone,
          policy: { method: 'AFTER_SHIFT', monthlyStandardMinutes: null, graceMinutes: 0, minOtMinutes: 0, roundingMinutes: 1, midnightShiftNextDay },
          hourlyRateSatang: 0,
          assignments: u.scheduleAssignments.map((a) => ({
            id: a.id,
            wardId: null,
            date: dateKeyOf(a.date),
            shiftCode: a.shiftType.code,
            shiftName: a.shiftType.name,
            startTime: a.shiftType.startTime,
            endTime: a.shiftType.endTime,
            crossesMidnight: a.shiftType.crossesMidnight,
            multiplier: 1,
          })),
          attendance: u.timeAttendanceRecords.map((r) => ({ id: r.id, clockIn: r.clockIn, clockOut: r.clockOut, flagged: false })),
          isOnLeave: (key) => u.leaveRequests.some((l) => dateKeyOf(l.startDate) <= key && dateKeyOf(l.endDate) >= key),
        }),
      );
      return {
        user_id: u.id,
        ward_type: u.primaryWard!.wardType as string,
        shifts: lines
          .filter((l) => l.kind !== 'LEAVE' && !confirmedAbsent.has(l.assignmentId ?? '-'))
          .map((l) => this.toShift(l, isNight.get(l.assignmentId ?? '') ?? false, timeZone, midnightShiftNextDay))
          .filter((s) => s.shift_date >= fromKey && s.shift_date <= endKey),
      };
    });
    const active = people.filter((p) => p.shifts.length > 0);
    const scores = active.length
      ? await this.ai.scoreFatigue({
          start_date: startKey,
          end_date: endKey,
          thresholds: (hospital.fatiguePolicy?.thresholds as typeof DEFAULT_THRESHOLDS | undefined) ?? DEFAULT_THRESHOLDS,
          people: active,
        })
      : [];
    return { users, scores };
  }

  private toShift(l: CalculatedLine, night: boolean, timeZone: string, nextDay: boolean): Shift {
    if (l.kind === 'UNPLANNED') {
      const start = zonedWallTime(l.clockIn!, timeZone);
      const isNight = Number(start.slice(11, 13)) < 4 || start.slice(11, 13) >= '22';
      return {
        // เวรดึกนอกแผนที่เริ่มหลังเที่ยงคืนนับเป็นของคืนก่อนหน้า ให้ตรงกับเวรดึกในตาราง
        shift_date: isNight && nextDay && Number(start.slice(11, 13)) < 4 ? shiftDateKey(l.workDate, -1) : l.workDate,
        start,
        end: zonedWallTime(l.clockOut!, timeZone),
        is_night: isNight,
        is_estimate: false,
      };
    }
    const worked = l.kind === 'WORKED';
    const start = l.plannedStart!.getTime() + (worked ? l.lateMinutes * MINUTE_MS : 0);
    const end = l.plannedEnd!.getTime() + (worked ? (l.calculatedOtMinutes - l.earlyLeaveMinutes) * MINUTE_MS : 0);
    return {
      shift_date: l.workDate,
      start: zonedWallTime(new Date(start), timeZone),
      end: zonedWallTime(new Date(end), timeZone),
      is_night: night,
      is_estimate: !worked,
    };
  }

  private peaks(scores: FatigueScorePayload[]) {
    const peak = new Map<string, FatigueScorePayload>();
    for (const s of scores) {
      const p = peak.get(s.user_id);
      const rank = (x: FatigueScorePayload) => LEVEL_ORDER[x.risk_level] * 1000 + x.score;
      if (!p || rank(s) > rank(p)) peak.set(s.user_id, s);
    }
    return peak;
  }

  async calculate(p: Period, hospitalId: string, wardId?: string) {
    const range = monthRange(p.year, p.month);
    const lastDay = shiftDateKey(range.next, -1);
    const { users, scores } = await this.score(hospitalId, wardId ? { primaryWardId: wardId } : {}, range.first, lastDay);
    const peaks = this.peaks(scores);
    const existing = new Map(
      (
        await this.prisma.fatigueAlert.findMany({ where: { ...p, userId: { in: users.map((u) => u.id) } } })
      ).map((a) => [a.userId, a]),
    );

    const fresh: typeof users = [];
    await this.prisma.$transaction(
      async (tx) => {
        await tx.fatigueScore.deleteMany({
          where: { userId: { in: users.map((u) => u.id) }, scoreDate: { gte: dateFromKey(range.first), lt: dateFromKey(range.next) } },
        });
        await tx.fatigueScore.createMany({
          data: scores.map((s) => ({
            userId: s.user_id,
            scoreDate: dateFromKey(s.score_date),
            score: s.score,
            factors: s.factors,
            causes: s.causes,
            riskLevel: s.risk_level,
            isEstimate: s.is_estimate,
          })),
        });
        for (const user of users) {
          const peak = peaks.get(user.id);
          const old = existing.get(user.id);
          if (!peak || peak.risk_level === 'NORMAL') {
            if (old?.status === 'OPEN') await tx.fatigueAlert.delete({ where: { id: old.id } });
            continue;
          }
          const snapshot = {
            wardId: user.primaryWard!.id,
            peakDate: dateFromKey(peak.score_date),
            peakScore: peak.score,
            riskLevel: peak.risk_level,
            causes: peak.causes,
            isEstimate: peak.is_estimate,
          };
          if (!old) {
            await tx.fatigueAlert.create({ data: { ...snapshot, ...p, userId: user.id } });
            fresh.push(user);
            continue;
          }
          // ตัดสินไปแล้ว เปิดใหม่เฉพาะเมื่อแย่ลงกว่าตอนที่ตัดสิน
          const worse =
            LEVEL_ORDER[peak.risk_level] > LEVEL_ORDER[old.riskLevel] ||
            (peak.risk_level === old.riskLevel && peak.score > old.peakScore + 5);
          if (old.status !== 'OPEN' && !worse) continue;
          await tx.fatigueAlert.update({
            where: { id: old.id },
            data: { ...snapshot, status: 'OPEN', decisionReason: null, decidedById: null, decidedAt: null },
          });
          if (old.status !== 'OPEN') fresh.push(user);
        }
      },
      { timeout: 60_000 },
    );
    await this.notify(p, hospitalId, fresh, users, peaks);
    return { people: peaks.size, atRisk: [...peaks.values()].filter((x) => x.risk_level !== 'NORMAL').length };
  }

  /** เรียกหลังประกาศตารางหรือนำเข้าเวลาจริง — ล้มเหลวได้โดยไม่ทำให้งานหลักล้ม */
  async calculateQuietly(periods: Period[], hospitalId: string, wardId?: string) {
    for (const p of periods) {
      try {
        await this.calculate(p, hospitalId, wardId);
      } catch (err) {
        this.logger.error(`คำนวณความเหนื่อยล้ารอบ ${label(p)} ไม่สำเร็จ: ${(err as Error).message}`);
      }
    }
  }

  private async notify(
    p: Period,
    hospitalId: string,
    fresh: Array<{ id: string; fullName: string; primaryWard: { id: string; name: string } | null }>,
    all: Array<{ id: string; primaryWard: { id: string; name: string } | null }>,
    peaks: Map<string, FatigueScorePayload>,
  ) {
    if (fresh.length === 0) return;
    const wardIds = [...new Set(fresh.map((u) => u.primaryWard!.id))];
    const staff = await this.prisma.user.findMany({
      where: {
        hospitalId,
        status: 'ACTIVE',
        OR: [{ role: 'HEAD_NURSE', primaryWardId: { in: wardIds } }, { role: { in: ['WARD_ADMIN', 'SUPER_ADMIN'] } }],
      },
      select: { id: true, role: true, primaryWardId: true },
    });
    const inputs = fresh.flatMap((u) => {
      const causes = peaks.get(u.id)!.causes.join(', ');
      const heads = staff.filter((s) => s.role === 'HEAD_NURSE' && s.primaryWardId === u.primaryWard!.id && s.id !== u.id);
      return [
        {
          userId: u.id,
          category: 'FATIGUE_ALERT',
          title: `ตารางเวรรอบ ${label(p)} มีช่วงที่เสี่ยงเหนื่อยล้า`,
          body: `สาเหตุ: ${causes} ถ้าข้อมูลไม่ถูกต้อง ขอทบทวนได้ในหน้า "ความเหนื่อยล้าของฉัน"`,
        },
        ...heads.map((h) => ({
          userId: h.id,
          category: 'FATIGUE_ALERT',
          title: `${u.fullName} มีความเสี่ยงเหนื่อยล้ารอบ ${label(p)}`,
          body: `สาเหตุ: ${causes}`,
        })),
      ];
    });
    for (const wardId of wardIds) {
      const members = all.filter((u) => u.primaryWard!.id === wardId && peaks.has(u.id));
      const atRisk = members.filter((u) => peaks.get(u.id)!.risk_level !== 'NORMAL').length;
      if (members.length < MIN_GROUP_SIZE || !isStructural(atRisk, members.length)) continue;
      const name = fresh.find((u) => u.primaryWard!.id === wardId)!.primaryWard!.name;
      for (const admin of staff.filter((s) => s.role !== 'HEAD_NURSE')) {
        inputs.push({
          userId: admin.id,
          category: 'FATIGUE_WARD',
          title: `${name} มีผู้เสี่ยงเหนื่อยล้าหลายคนพร้อมกัน`,
          body: `${atRisk} จาก ${members.length} คนในรอบ ${label(p)} อาจเป็นสัญญาณว่ากำลังคนไม่พอ`,
        });
      }
    }
    await this.notifications.createMany(inputs);
  }

  // ---------------------------------------------------------------- ดูผล

  async policy(actor: CurrentUserPayload) {
    const row = await this.prisma.fatiguePolicy.findUnique({ where: { hospitalId: actor.hospitalId } });
    return { thresholds: row?.thresholds ?? DEFAULT_THRESHOLDS, isDefault: !row };
  }

  async updatePolicy(dto: ThresholdsDto, actor: CurrentUserPayload) {
    if (Object.values(dto).some((t) => t.CRITICAL <= t.WARNING)) {
      throw new BadRequestException('เกณฑ์วิกฤตต้องสูงกว่าเกณฑ์เตือน');
    }
    const thresholds = JSON.parse(JSON.stringify(dto)) as Prisma.InputJsonValue;
    const data = { thresholds, updatedById: actor.userId };
    const row = await this.prisma.fatiguePolicy.upsert({
      where: { hospitalId: actor.hospitalId },
      create: { ...data, hospitalId: actor.hospitalId },
      update: data,
    });
    await this.audit(actor, 'UPDATE', 'FatiguePolicy', row.id, { thresholds });
    return { thresholds: row.thresholds, isDefault: false };
  }

  /** FR-R04 สำหรับผู้ดูแลระบบ/ผู้บริหาร: จำนวนรวมต่อ Ward เท่านั้น */
  async overview(p: Period, hospitalId: string) {
    const range = monthRange(p.year, p.month);
    const [wards, scored, alerts] = await Promise.all([
      this.prisma.ward.findMany({ where: { hospitalId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.user.findMany({
        where: { hospitalId, fatigueScores: { some: { scoreDate: { gte: dateFromKey(range.first), lt: dateFromKey(range.next) } } } },
        select: { primaryWardId: true },
      }),
      this.prisma.fatigueAlert.findMany({ where: { ...p, ward: { hospitalId } }, select: { wardId: true, status: true } }),
    ]);
    return wards.map((w) => {
      const people = scored.filter((s) => s.primaryWardId === w.id).length;
      const mine = alerts.filter((a) => a.wardId === w.id);
      const hidden = people > 0 && people < MIN_GROUP_SIZE;
      return {
        wardId: w.id,
        wardName: w.name,
        people,
        atRisk: hidden ? null : mine.length,
        undecided: hidden ? null : mine.filter((a) => a.status === 'OPEN').length,
        structural: !hidden && isStructural(mine.length, people),
      };
    });
  }

  private assertHeadNurse(actor: CurrentUserPayload) {
    if (actor.role !== 'HEAD_NURSE' || !actor.wardId) {
      throw new ForbiddenException('คะแนนรายบุคคลเปิดให้เฉพาะเจ้าตัวและหัวหน้าตึกที่รับผิดชอบ');
    }
    return actor.wardId;
  }

  /** FR-R04 สำหรับหัวหน้าตึก */
  async wardDetail(p: Period, actor: CurrentUserPayload) {
    const wardId = this.assertHeadNurse(actor);
    const range = monthRange(p.year, p.month);
    const people = await this.prisma.user.findMany({
      where: { primaryWardId: wardId, hospitalId: actor.hospitalId, id: { not: actor.userId } },
      select: {
        id: true,
        fullName: true,
        employeeCode: true,
        positionLevel: true,
        fatigueScores: {
          where: { scoreDate: { gte: dateFromKey(range.first), lt: dateFromKey(range.next) } },
          orderBy: { scoreDate: 'asc' },
          select: { scoreDate: true, score: true, riskLevel: true, isEstimate: true },
        },
        fatigueAlerts: { where: p },
        fatigueReviewRequests: { where: p, orderBy: { createdAt: 'desc' } },
      },
    });
    return people
      .filter((u) => u.fatigueScores.length > 0)
      .map(({ fatigueScores, fatigueAlerts, fatigueReviewRequests, ...u }) => ({
        ...u,
        peakScore: Math.max(...fatigueScores.map((s) => s.score)),
        isEstimate: fatigueScores.some((s) => s.isEstimate),
        trend: fatigueScores.map((s) => s.score),
        alert: fatigueAlerts[0] ?? null,
        reviews: fatigueReviewRequests,
      }))
      .sort((a, b) => Number(!!b.alert) - Number(!!a.alert) || b.peakScore - a.peakScore);
  }

  /** เตือนก่อนประกาศ (เกณฑ์ PRD: 100%) — ไม่บันทึกผล */
  async previewSchedule(scheduleId: string, actor: CurrentUserPayload) {
    const schedule = await this.prisma.schedule.findFirst({ where: { id: scheduleId, hospitalId: actor.hospitalId } });
    if (!schedule) throw new NotFoundException('ไม่พบตารางเวร');
    assertWardScope(schedule.wardId, actor);
    const range = monthRange(schedule.year, schedule.month);
    const { users, scores } = await this.score(
      actor.hospitalId,
      { scheduleAssignments: { some: { scheduleId } } },
      range.first,
      shiftDateKey(range.next, -1),
      scheduleId,
    );
    const peaks = this.peaks(scores);
    const risky = users.filter((u) => (peaks.get(u.id)?.risk_level ?? 'NORMAL') !== 'NORMAL');
    const canSeeNames = actor.role === 'HEAD_NURSE';
    const hidden = !canSeeNames && peaks.size < MIN_GROUP_SIZE;
    return {
      people: peaks.size,
      atRisk: hidden ? null : risky.length,
      details: canSeeNames
        ? risky
            .filter((u) => u.id !== actor.userId)
            .map((u) => {
              const s = peaks.get(u.id)!;
              return { fullName: u.fullName, date: s.score_date, score: s.score, riskLevel: s.risk_level, causes: s.causes };
            })
            .sort((a, b) => b.score - a.score)
        : null,
    };
  }

  async mine(p: Period, actor: CurrentUserPayload) {
    const range = monthRange(p.year, p.month);
    const where = { userId: actor.userId };
    const [scores, alert, reviews] = await Promise.all([
      this.prisma.fatigueScore.findMany({
        where: { ...where, scoreDate: { gte: dateFromKey(range.first), lt: dateFromKey(range.next) } },
        orderBy: { scoreDate: 'asc' },
      }),
      this.prisma.fatigueAlert.findFirst({ where: { ...where, ...p } }),
      this.prisma.fatigueReviewRequest.findMany({ where: { ...where, ...p }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { scores, alert, reviews };
  }

  // ---------------------------------------------------------------- ตัดสินใจและทบทวน

  async decide(id: string, dto: DecideAlertDto, actor: CurrentUserPayload) {
    const wardId = this.assertHeadNurse(actor);
    const alert = await this.prisma.fatigueAlert.findFirst({ where: { id, wardId } });
    if (!alert) throw new NotFoundException('ไม่พบการแจ้งเตือนนี้ในหอผู้ป่วยของคุณ');
    if (alert.userId === actor.userId) throw new ForbiddenException('ตัดสินการแจ้งเตือนของตนเองไม่ได้');
    const updated = await this.prisma.fatigueAlert.update({
      where: { id },
      data: { status: dto.decision, decisionReason: dto.reason, decidedById: actor.userId, decidedAt: new Date() },
    });
    await this.audit(actor, 'DECIDE', 'FatigueAlert', id, { decision: dto.decision, reason: dto.reason });
    return updated;
  }

  async requestReview(p: Period, note: string, actor: CurrentUserPayload) {
    if (!actor.wardId) throw new BadRequestException('บัญชีนี้ยังไม่ได้กำหนดหอผู้ป่วยหลัก');
    const review = await this.prisma.fatigueReviewRequest.create({ data: { ...p, note, userId: actor.userId } });
    const heads = await this.prisma.user.findMany({
      where: { role: 'HEAD_NURSE', primaryWardId: actor.wardId, status: 'ACTIVE', id: { not: actor.userId } },
      select: { id: true },
    });
    await this.notifications.createMany(
      heads.map((h) => ({
        userId: h.id,
        category: 'FATIGUE_REVIEW',
        title: `มีคำขอทบทวนคะแนนความเหนื่อยล้ารอบ ${label(p)}`,
        body: note,
      })),
    );
    await this.audit(actor, 'CREATE', 'FatigueReviewRequest', review.id, {});
    return review;
  }

  /** ตอบคำขอแล้วคำนวณใหม่ให้ทันที เผื่อหัวหน้าแก้เวลาลงงานไปก่อนหน้า */
  async answerReview(id: string, response: string, actor: CurrentUserPayload) {
    const wardId = this.assertHeadNurse(actor);
    const review = await this.prisma.fatigueReviewRequest.findFirst({ where: { id, user: { primaryWardId: wardId } } });
    if (!review) throw new NotFoundException('ไม่พบคำขอทบทวนนี้ในหอผู้ป่วยของคุณ');
    if (review.userId === actor.userId) throw new ForbiddenException('ตอบคำขอของตนเองไม่ได้');
    const updated = await this.prisma.fatigueReviewRequest.update({
      where: { id },
      data: { response, answeredById: actor.userId, answeredAt: new Date() },
    });
    await this.calculateQuietly([{ month: review.month, year: review.year }], actor.hospitalId, wardId);
    await this.notifications.create({
      userId: review.userId,
      category: 'FATIGUE_REVIEW',
      title: `หัวหน้าตอบคำขอทบทวนคะแนนรอบ ${label(review)}`,
      body: response,
    });
    await this.audit(actor, 'ANSWER', 'FatigueReviewRequest', id, {});
    return updated;
  }

  private audit(actor: CurrentUserPayload, action: string, entityType: string, entityId: string, afterJson: unknown) {
    return this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action,
      entityType,
      entityId,
      afterJson,
    });
  }
}
