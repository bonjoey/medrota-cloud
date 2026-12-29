import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { OvertimeLine, OvertimeStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { dateFromKey, monthRange, zonedDateKey } from '../common/utils/zoned-time.util';
import { calculateMonth, calculationHash, lookaroundRange, otAmountSatang, PolicyInput } from './overtime.calculator';
import { CreateAdjustmentDto, ResolveLineDto, UpsertPolicyDto } from './dto/overtime.dto';

type Tx = Prisma.TransactionClient;
interface Period {
  month: number;
  year: number;
}

const OPEN_STATUSES: OvertimeStatus[] = ['PENDING_REVIEW', 'DISPUTED'];
const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;
const baht = (satang: number) => satang / 100;
/** อัตราต่อชั่วโมงมีเศษสตางค์ได้ ห้ามปัดก่อนคูณจำนวนชั่วโมง */
const hourlySatang = (rate: Prisma.Decimal) => Math.round(Number(rate) * 1000) / 10;
const satang = (value: Prisma.Decimal | number) => Math.round(Number(value) * 100);
const label = (p: Period) => `${String(p.month).padStart(2, '0')}/${p.year}`;

/**
 * FR-A14, FR-U06, FR-U07, FR-R02, BP-04: คำนวณ ตรวจ อนุมัติ และปิดรอบ OT
 *
 * ทุกคำสั่งที่แก้ข้อมูลในรอบจะล็อกแถว OvertimePeriod ก่อน (lockOpenPeriod) เพื่อไม่ให้
 * การปิดรอบกับการแก้ไขเกิดพร้อมกันจนมียอดเปลี่ยนหลังปิดรอบ
 */
@Injectable()
export class OvertimeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------- หลักเกณฑ์

  getPolicy(actor: CurrentUserPayload) {
    return this.prisma.overtimePolicy.findUnique({ where: { hospitalId: actor.hospitalId } });
  }

  async upsertPolicy(dto: UpsertPolicyDto, actor: CurrentUserPayload) {
    const before = await this.getPolicy(actor);
    const data = {
      ...dto,
      monthlyStandardHours: dto.method === 'MONTHLY_THRESHOLD' ? dto.monthlyStandardHours : null,
      updatedById: actor.userId,
    };
    const policy = await this.prisma.overtimePolicy.upsert({
      where: { hospitalId: actor.hospitalId },
      create: { ...data, hospitalId: actor.hospitalId },
      update: data,
    });
    await this.audit(actor, before ? 'UPDATE' : 'CREATE', 'OvertimePolicy', policy.id, before, policy);
    return policy;
  }

  // ---------------------------------------------------------------- คำนวณ

  private async lockOpenPeriod(tx: Tx, periodId: string) {
    await tx.$queryRaw`SELECT id FROM overtime_periods WHERE id = ${periodId} FOR UPDATE`;
    const period = await tx.overtimePeriod.findUniqueOrThrow({ where: { id: periodId } });
    if (period.status === 'CLOSED') {
      throw new BadRequestException('รอบนี้ปิดแล้ว แก้ย้อนหลังไม่ได้ ให้ใช้รายการปรับปรุงในรอบถัดไป');
    }
    return period;
  }

  private ensurePeriod(hospitalId: string, p: Period) {
    const key = { hospitalId, month: p.month, year: p.year };
    return this.prisma.overtimePeriod.upsert({
      where: { hospitalId_year_month: key },
      create: key,
      update: {},
    });
  }

  async calculate(p: Period, actor: CurrentUserPayload) {
    const policy = await this.getPolicy(actor);
    if (!policy) throw new BadRequestException('กรุณาตั้งหลักเกณฑ์และอัตรา OT ก่อนคำนวณ');
    const hospital = await this.prisma.hospital.findUniqueOrThrow({ where: { id: actor.hospitalId } });
    const period = await this.ensurePeriod(actor.hospitalId, p);
    const range = lookaroundRange(p.year, p.month);
    const dateWindow = { gte: range.from, lt: range.to };

    const policyInput: PolicyInput = {
      method: policy.method,
      monthlyStandardMinutes: policy.monthlyStandardHours ? Math.round(Number(policy.monthlyStandardHours) * 60) : null,
      graceMinutes: policy.graceMinutes,
      minOtMinutes: policy.minOtMinutes,
      roundingMinutes: policy.roundingMinutes,
      midnightShiftNextDay: policy.midnightShiftNextDay,
    };
    const rates = { RN: policy.hourlyRateRn, PN: policy.hourlyRatePn, NA: policy.hourlyRateNa, STAFF: policy.hourlyRateStaff ?? policy.hourlyRateNa };

    const result = await this.prisma.$transaction(
      async (tx) => {
        await this.lockOpenPeriod(tx, period.id);
        // เวลานี้ต้องบันทึก "ก่อน" อ่านข้อมูล ข้อมูลที่แก้ระหว่างคำนวณจะได้ถูกจับว่าใหม่กว่าตอนปิดรอบ
        const calculatedAt = new Date();
        const users = await tx.user.findMany({
          where: {
            hospitalId: actor.hospitalId,
            OR: [
              { scheduleAssignments: { some: { date: dateWindow, schedule: { status: 'PUBLISHED' } } } },
              { timeAttendanceRecords: { some: { workDate: dateWindow } } },
              { overtimeRecords: { some: { periodId: period.id } } },
            ],
          },
          include: {
            scheduleAssignments: {
              where: { date: dateWindow, schedule: { status: 'PUBLISHED' } },
              include: { shiftType: true, schedule: { select: { wardId: true } } },
            },
            timeAttendanceRecords: {
              where: { workDate: dateWindow, OR: [{ dataQualityFlag: null }, { dataQualityFlag: { not: 'EXCLUDED_BY_ADMIN' } }] },
            },
            leaveRequests: { where: { status: 'APPROVED', startDate: { lt: range.to }, endDate: { gte: range.from } } },
            overtimeRecords: { where: { periodId: period.id }, include: { lines: true } },
          },
        });

        const counts = { people: 0, reopened: 0, needsReview: 0 };
        const notifyUserIds: string[] = [];
        for (const user of users) {
          const rate = rates[user.positionLevel];
          const rateSatang = hourlySatang(rate);
          const lines = calculateMonth({
            ...p,
            timeZone: hospital.timezone,
            policy: policyInput,
            hourlyRateSatang: rateSatang,
            assignments: user.scheduleAssignments.map((a) => ({ ...a, isOvertime: a.isOvertime || a.overtimeClaimed })).map((a) => ({
              id: a.id,
              wardId: a.schedule.wardId,
              date: a.date.toISOString().slice(0, 10),
              shiftCode: a.shiftType.code,
              shiftName: a.isOvertime ? `${a.shiftType.name} (OT)` : a.shiftType.name,
              isOvertime: a.isOvertime,
              startTime: a.shiftType.startTime,
              endTime: a.shiftType.endTime,
              crossesMidnight: a.shiftType.crossesMidnight,
              multiplier: Number(a.shiftType.compensationRate),
            })),
            attendance: user.timeAttendanceRecords.map((r) => ({
              id: r.id,
              clockIn: r.clockIn,
              clockOut: r.clockOut,
              flagged: r.excludedFromCalc,
            })),
            isOnLeave: (key) =>
              user.leaveRequests.some(
                (l) => l.startDate.toISOString().slice(0, 10) <= key && l.endDate.toISOString().slice(0, 10) >= key,
              ),
          });

          const existing = user.overtimeRecords[0];
          if (lines.length === 0) {
            if (existing) await tx.overtimeRecord.delete({ where: { id: existing.id } });
            continue;
          }
          counts.people += 1;
          const calcHash = calculationHash(lines, rateSatang);
          if (existing?.calcHash === calcHash) {
            if (existing.lines.some((l) => l.needsReview && !l.resolvedAt)) counts.needsReview += 1;
            continue;
          }

          const decisions = new Map(existing?.lines.filter((l) => l.resolvedAt).map((l) => [l.lineKey, l]));
          const rows = lines.map((l) => {
            const decided = decisions.get(l.lineKey);
            const otMinutes = decided?.otMinutes ?? l.calculatedOtMinutes;
            return {
              ...l,
              workDate: dateFromKey(l.workDate),
              otMinutes,
              otAmount: baht(otAmountSatang(otMinutes, rateSatang, l.multiplier)),
              resolvedById: decided?.resolvedById,
              resolvedAt: decided?.resolvedAt,
              resolutionReason: decided?.resolutionReason,
            };
          });
          const header = {
            ...this.totals(rows),
            wardId: user.primaryWardId,
            positionLevel: user.positionLevel,
            hourlyRate: rate,
            calcHash,
          };
          let recordId: string;
          if (existing) {
            const wasApproved = existing.status === 'APPROVED';
            if (wasApproved) counts.reopened += 1;
            recordId = existing.id;
            await tx.overtimeLine.deleteMany({ where: { overtimeRecordId: recordId } });
            await tx.overtimeRecord.update({
              where: { id: recordId },
              data: {
                ...header,
                ...(wasApproved
                  ? {
                      status: 'PENDING_REVIEW' as const,
                      approvedAt: null,
                      approvedById: null,
                      returnReason: 'ข้อมูลหรือหลักเกณฑ์เปลี่ยนหลังอนุมัติ ต้องตรวจใหม่',
                    }
                  : {}),
              },
            });
          } else {
            recordId = (await tx.overtimeRecord.create({ data: { ...header, periodId: period.id, userId: user.id } })).id;
          }
          await tx.overtimeLine.createMany({ data: rows.map((r) => ({ ...r, overtimeRecordId: recordId })) });
          if (rows.some((r) => r.needsReview && !r.resolvedAt)) {
            counts.needsReview += 1;
            if (!existing) notifyUserIds.push(user.id);
          }
        }
        await tx.overtimePeriod.update({ where: { id: period.id }, data: { lastCalculatedAt: calculatedAt, withholdingTaxPercent: policy.withholdingTaxPercent } });
        return { ...counts, notifyUserIds };
      },
      { timeout: 120_000, maxWait: 10_000 },
    );

    const { notifyUserIds, ...counts } = result;
    await this.audit(actor, 'CALCULATE', 'OvertimePeriod', period.id, undefined, counts);
    await this.notifications.createMany(
      notifyUserIds.map((userId) => ({
        userId,
        category: 'OVERTIME_REVIEW',
        title: `เวลาลงงานรอบ ${label(p)} ไม่ตรงกับตารางเวร`,
        body: 'กรุณาตรวจรายการในหน้า "OT ของฉัน" และชี้แจงก่อนปิดรอบ',
        relatedEntityType: 'OvertimePeriod',
        relatedEntityId: period.id,
      })),
    );
    return counts;
  }

  /** ติ๊ก OT หลังประกาศ: ถ้าเดือนนั้นคำนวณไว้แล้ว คำนวณใหม่ทันทีให้รายงานตรงกับที่ติ๊ก */
  async recalculateIfOpen(p: Period, actor: CurrentUserPayload) {
    const period = await this.prisma.overtimePeriod.findUnique({ where: { hospitalId_year_month: { hospitalId: actor.hospitalId, ...p } } });
    if (period?.status === 'OPEN' && period.lastCalculatedAt) await this.calculate(p, actor);
  }

  private totals(lines: Array<{ kind: string; plannedMinutes: number; actualMinutes: number; otMinutes: number; otAmount: number | Prisma.Decimal }>) {
    const sum = (pick: (l: (typeof lines)[number]) => number) => lines.reduce((total, l) => total + pick(l), 0);
    // เวรที่ค้างในวันลาไม่ใช่วันปฏิบัติงาน จึงไม่นับเป็นชั่วโมงตามแผน
    const planned = sum((l) => (l.kind === 'LEAVE' ? 0 : l.plannedMinutes));
    const actual = sum((l) => l.actualMinutes);
    return {
      plannedHours: hours(planned),
      actualHours: hours(actual),
      varianceHours: hours(actual - planned),
      otHours: hours(sum((l) => l.otMinutes)),
      otAmount: baht(sum((l) => satang(l.otAmount))),
    };
  }

  // ---------------------------------------------------------------- ดูและตรวจ

  private wardFilter(actor: CurrentUserPayload) {
    return actor.role === 'HEAD_NURSE' ? { wardId: actor.wardId ?? '' } : {};
  }

  async overview(p: Period, actor: CurrentUserPayload) {
    const period = await this.prisma.overtimePeriod.findUnique({
      where: { hospitalId_year_month: { hospitalId: actor.hospitalId, ...p } },
    });
    if (!period) return { period: null, records: [], adjustments: [] };
    const records = await this.prisma.overtimeRecord.findMany({
      where: { periodId: period.id, ...this.wardFilter(actor) },
      include: {
        user: { select: { fullName: true, employeeCode: true } },
        ward: { select: { name: true } },
        lines: { where: { needsReview: true, resolvedAt: null }, select: { id: true } },
      },
      orderBy: [{ ward: { name: 'asc' } }, { user: { employeeCode: 'asc' } }],
    });
    const adjustments = await this.prisma.overtimeAdjustment.findMany({
      where: {
        periodId: period.id,
        ...(actor.role === 'HEAD_NURSE' ? { user: { primaryWardId: actor.wardId ?? '' } } : {}),
      },
      include: { user: { select: { fullName: true, employeeCode: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return {
      period,
      records: records.map(({ lines, calcHash: _hash, ...r }) => ({ ...r, unresolvedCount: lines.length })),
      adjustments,
    };
  }

  private async findRecord(id: string, actor: CurrentUserPayload, db: Tx | PrismaService = this.prisma) {
    const record = await db.overtimeRecord.findFirst({
      where: { id, period: { hospitalId: actor.hospitalId } },
      include: {
        user: { select: { fullName: true, employeeCode: true } },
        period: true,
        lines: { orderBy: [{ workDate: 'asc' }, { plannedStart: 'asc' }] },
      },
    });
    if (!record) throw new NotFoundException('ไม่พบรายการ OT');
    if (actor.role === 'HEAD_NURSE' && record.wardId !== actor.wardId) {
      throw new ForbiddenException('ไม่มีสิทธิ์เข้าถึงข้อมูลของหอผู้ป่วยอื่น');
    }
    return record;
  }

  getRecord(id: string, actor: CurrentUserPayload) {
    return this.findRecord(id, actor);
  }

  private assertNotSelf(userId: string, actor: CurrentUserPayload) {
    if (userId === actor.userId) throw new ForbiddenException('ตรวจหรืออนุมัติ OT ของตนเองไม่ได้');
  }

  /** ล็อกรอบ อ่านรายการใหม่หลังได้ล็อก แล้วจึงแก้ */
  private async changeRecord<T>(
    id: string,
    actor: CurrentUserPayload,
    run: (tx: Tx, record: Awaited<ReturnType<OvertimeService['findRecord']>>) => Promise<T>,
  ) {
    const { periodId, userId } = await this.findRecord(id, actor);
    this.assertNotSelf(userId, actor);
    return this.prisma.$transaction(async (tx) => {
      await this.lockOpenPeriod(tx, periodId);
      return run(tx, await this.findRecord(id, actor, tx));
    });
  }

  async resolveLine(lineId: string, dto: ResolveLineDto, actor: CurrentUserPayload) {
    const found = await this.prisma.overtimeLine.findUnique({ where: { id: lineId } });
    if (!found) throw new NotFoundException('ไม่พบรายการเวร อาจมีการคำนวณใหม่ กรุณาโหลดหน้าอีกครั้ง');
    let before: OvertimeLine | undefined;
    const after = await this.changeRecord(found.overtimeRecordId, actor, async (tx, record) => {
      before = record.lines.find((l) => l.id === lineId);
      if (!before) throw new NotFoundException('มีการคำนวณใหม่ กรุณาโหลดหน้าอีกครั้ง');
      if (!OPEN_STATUSES.includes(record.status)) {
        throw new BadRequestException('รายการนี้อนุมัติแล้ว ต้องส่งกลับมาตรวจก่อนจึงแก้ได้');
      }
      if (before.kind === 'LEAVE' && dto.otMinutes > 0) throw new BadRequestException('วันลาไม่มีชั่วโมง OT');
      const line = await tx.overtimeLine.update({
        where: { id: lineId },
        data: {
          otMinutes: dto.otMinutes,
          otAmount: baht(otAmountSatang(dto.otMinutes, hourlySatang(record.hourlyRate), Number(before.multiplier))),
          resolvedById: actor.userId,
          resolvedAt: new Date(),
          resolutionReason: dto.reason,
        },
      });
      await tx.overtimeRecord.update({
        where: { id: record.id },
        data: this.totals(record.lines.map((l) => (l.id === lineId ? line : l))),
      });
      return line;
    });
    await this.audit(actor, 'RESOLVE', 'OvertimeLine', lineId, before, after);
    return after;
  }

  async approve(id: string, actor: CurrentUserPayload) {
    const record = await this.changeRecord(id, actor, async (tx, r) => {
      if (!OPEN_STATUSES.includes(r.status)) throw new BadRequestException('รายการนี้อนุมัติไปแล้ว');
      const pending = r.lines.filter((l) => l.needsReview && !l.resolvedAt).length;
      if (pending > 0) throw new BadRequestException(`ยังมี ${pending} รายการที่ต้องตัดสินก่อนอนุมัติ`);
      await tx.overtimeRecord.update({
        where: { id },
        data: { status: 'APPROVED', approvedById: actor.userId, approvedAt: new Date(), returnReason: null },
      });
      return r;
    });
    await this.audit(actor, 'APPROVE', 'OvertimeRecord', id, { status: record.status }, {
      status: 'APPROVED',
      otHours: record.otHours,
      otAmount: record.otAmount,
    });
    await this.notifications.create({
      userId: record.userId,
      category: 'OVERTIME_APPROVED',
      title: `OT รอบ ${label(record.period)} อนุมัติแล้ว`,
      body: `รวม ${Number(record.otHours)} ชั่วโมง ดูรายละเอียดในหน้า "OT ของฉัน"`,
      relatedEntityType: 'OvertimeRecord',
      relatedEntityId: id,
    });
    return { id, status: 'APPROVED' as const };
  }

  async returnForReview(id: string, reason: string, actor: CurrentUserPayload) {
    await this.changeRecord(id, actor, async (tx, r) => {
      if (r.status !== 'APPROVED') throw new BadRequestException('ส่งกลับได้เฉพาะรายการที่อนุมัติแล้ว');
      await tx.overtimeRecord.update({
        where: { id },
        data: { status: 'PENDING_REVIEW', approvedAt: null, approvedById: null, returnReason: reason },
      });
    });
    await this.audit(actor, 'RETURN', 'OvertimeRecord', id, { status: 'APPROVED' }, { status: 'PENDING_REVIEW', reason });
    return { id, status: 'PENDING_REVIEW' as const };
  }

  // ---------------------------------------------------------------- มุมมองพยาบาล (FR-U06, FR-U07)

  async mine(p: Period, actor: CurrentUserPayload) {
    const period = await this.prisma.overtimePeriod.findUnique({
      where: { hospitalId_year_month: { hospitalId: actor.hospitalId, ...p } },
      select: { id: true, status: true, month: true, year: true, closedAt: true },
    });
    if (!period) return { period: null, record: null, adjustments: [] };
    const record = await this.prisma.overtimeRecord.findUnique({
      where: { periodId_userId: { periodId: period.id, userId: actor.userId } },
      include: { lines: { orderBy: [{ workDate: 'asc' }, { plannedStart: 'asc' }] } },
    });
    const adjustments = await this.prisma.overtimeAdjustment.findMany({
      where: { periodId: period.id, userId: actor.userId },
    });
    return { period, record, adjustments };
  }

  async explain(id: string, note: string, actor: CurrentUserPayload) {
    const record = await this.prisma.overtimeRecord.findFirst({ where: { id, userId: actor.userId } });
    if (!record) throw new NotFoundException('ไม่พบรายการ OT ของคุณ');
    await this.prisma.$transaction(async (tx) => {
      await this.lockOpenPeriod(tx, record.periodId);
      await tx.overtimeRecord.update({
        where: { id },
        data: { status: 'DISPUTED', explanationNote: note, explainedAt: new Date(), approvedAt: null, approvedById: null },
      });
    });
    await this.audit(actor, 'EXPLAIN', 'OvertimeRecord', id, { status: record.status }, { status: 'DISPUTED', note });
    const reviewers = record.wardId
      ? await this.prisma.user.findMany({
          where: { primaryWardId: record.wardId, role: 'HEAD_NURSE', status: 'ACTIVE', id: { not: actor.userId } },
          select: { id: true },
        })
      : [];
    await this.notifications.createMany(
      reviewers.map((r) => ({
        userId: r.id,
        category: 'OVERTIME_DISPUTED',
        title: 'มีคำชี้แจงเวลาลงงานรอตรวจ',
        body: note,
        relatedEntityType: 'OvertimeRecord',
        relatedEntityId: id,
      })),
    );
    return { id, status: 'DISPUTED' as const };
  }

  // ---------------------------------------------------------------- ปิดรอบ

  async close(p: Period, actor: CurrentUserPayload) {
    const hospital = await this.prisma.hospital.findUniqueOrThrow({ where: { id: actor.hospitalId } });
    if (zonedDateKey(new Date(), hospital.timezone) < monthRange(p.year, p.month).next) {
      throw new BadRequestException('ปิดรอบได้หลังสิ้นเดือนเท่านั้น');
    }
    const found = await this.prisma.overtimePeriod.findUnique({
      where: { hospitalId_year_month: { hospitalId: actor.hospitalId, ...p } },
    });
    if (!found?.lastCalculatedAt) throw new BadRequestException('ยังไม่ได้คำนวณ OT ของรอบนี้');

    await this.prisma.$transaction(async (tx) => {
      const period = await this.lockOpenPeriod(tx, found.id);
      const pending = await tx.overtimeRecord.count({ where: { periodId: period.id, status: { not: 'APPROVED' } } });
      if (pending > 0) throw new BadRequestException(`ยังมี ${pending} คนที่ยังไม่อนุมัติ`);
      if (await this.isStale(tx, period, actor.hospitalId)) {
        throw new BadRequestException('มีข้อมูลเปลี่ยนหลังคำนวณครั้งล่าสุด กรุณาคำนวณใหม่ก่อนปิดรอบ');
      }
      await tx.overtimeRecord.updateMany({ where: { periodId: period.id }, data: { status: 'LOCKED' } });
      await tx.overtimePeriod.update({
        where: { id: period.id },
        data: { status: 'CLOSED', closedAt: new Date(), closedById: actor.userId },
      });
    });
    await this.audit(actor, 'CLOSE', 'OvertimePeriod', found.id, { status: 'OPEN' }, { status: 'CLOSED' });
    return { status: 'CLOSED' as const };
  }

  private async isStale(tx: Tx, period: Period & { lastCalculatedAt: Date | null }, hospitalId: string) {
    const range = lookaroundRange(period.year, period.month);
    const window = { gte: range.from, lt: range.to };
    const updatedAt = { gt: period.lastCalculatedAt! };
    const changed = await Promise.all([
      tx.timeAttendanceRecord.count({ where: { user: { hospitalId }, workDate: window, updatedAt } }),
      tx.scheduleAssignment.count({ where: { schedule: { hospitalId, status: 'PUBLISHED' }, date: window, updatedAt } }),
      tx.schedule.count({
        where: { hospitalId, month: period.month, year: period.year, status: 'PUBLISHED', publishedAt: updatedAt },
      }),
      tx.leaveRequest.count({
        where: { user: { hospitalId }, startDate: { lt: range.to }, endDate: { gte: range.from }, updatedAt },
      }),
      tx.overtimePolicy.count({ where: { hospitalId, updatedAt } }),
    ]);
    return changed.some((n) => n > 0);
  }

  /** BP-04 EX-2: รอบที่ปิดแล้วไม่แก้ย้อนหลัง ลงรายการปรับปรุงในรอบถัดไปพร้อมอ้างอิงรอบเดิม */
  async createAdjustment(dto: CreateAdjustmentDto, actor: CurrentUserPayload) {
    this.assertNotSelf(dto.userId, actor);
    if (dto.hoursDelta === 0 && dto.amountDelta === 0) throw new BadRequestException('ยอดปรับปรุงต้องไม่เป็นศูนย์');
    if (dto.year * 12 + dto.month <= dto.originalYear * 12 + dto.originalMonth) {
      throw new BadRequestException('รอบที่จ่ายต้องอยู่หลังรอบเดิม');
    }
    const user = await this.prisma.user.findFirst({ where: { id: dto.userId, hospitalId: actor.hospitalId } });
    if (!user) throw new NotFoundException('ไม่พบบุคลากร');
    const original = await this.prisma.overtimePeriod.findUnique({
      where: {
        hospitalId_year_month: { hospitalId: actor.hospitalId, month: dto.originalMonth, year: dto.originalYear },
      },
    });
    if (original?.status !== 'CLOSED') throw new BadRequestException('รอบเดิมยังไม่ปิด แก้ที่รอบเดิมได้โดยตรง');
    const period = await this.ensurePeriod(actor.hospitalId, dto);
    const { month: _month, year: _year, ...data } = dto;
    const adjustment = await this.prisma.$transaction(async (tx) => {
      await this.lockOpenPeriod(tx, period.id);
      return tx.overtimeAdjustment.create({ data: { ...data, periodId: period.id, createdById: actor.userId } });
    });
    await this.audit(actor, 'CREATE', 'OvertimeAdjustment', adjustment.id, undefined, adjustment);
    return adjustment;
  }

  // ---------------------------------------------------------------- FR-R02

  /** กำลังคนตามแผนเทียบกับที่ขึ้นเวรจริง แยก Ward และระดับตำแหน่ง อ่านจากผลคำนวณล่าสุด */
  async manpower(p: Period, actor: CurrentUserPayload) {
    const period = await this.prisma.overtimePeriod.findUnique({
      where: { hospitalId_year_month: { hospitalId: actor.hospitalId, ...p } },
    });
    if (!period?.lastCalculatedAt) return { calculatedAt: null, rows: [] };
    const lines = await this.prisma.overtimeLine.findMany({
      where: { overtimeRecord: { periodId: period.id }, assignmentId: { not: null }, ...this.wardFilter(actor) },
      select: {
        wardId: true,
        kind: true,
        plannedMinutes: true,
        actualMinutes: true,
        overtimeRecord: { select: { userId: true, positionLevel: true } },
      },
    });
    const wards = await this.prisma.ward.findMany({
      where: { hospitalId: actor.hospitalId },
      select: { id: true, name: true },
    });
    const names = new Map(wards.map((w) => [w.id, w.name]));
    const groups = new Map<string, { key: [string, string]; planned: Set<string>; worked: Set<string>; n: number[] }>();
    for (const l of lines) {
      const { userId, positionLevel } = l.overtimeRecord;
      const wardName = names.get(l.wardId ?? '') ?? 'ไม่ระบุหอผู้ป่วย';
      const id = `${wardName}|${positionLevel}`;
      const g = groups.get(id) ?? { key: [wardName, positionLevel], planned: new Set(), worked: new Set(), n: [0, 0, 0, 0] };
      groups.set(id, g);
      g.planned.add(userId);
      g.n[0] += 1;
      g.n[2] += l.plannedMinutes;
      if (l.kind === 'WORKED') {
        g.worked.add(userId);
        g.n[1] += 1;
        g.n[3] += l.actualMinutes;
      }
    }
    const order = ['RN', 'PN', 'NA', 'STAFF'];
    return {
      calculatedAt: period.lastCalculatedAt,
      rows: [...groups.values()]
        .map((g) => ({
          wardName: g.key[0],
          positionLevel: g.key[1],
          plannedPeople: g.planned.size,
          actualPeople: g.worked.size,
          plannedShifts: g.n[0],
          actualShifts: g.n[1],
          varianceShifts: g.n[1] - g.n[0],
          plannedHours: hours(g.n[2]),
          actualHours: hours(g.n[3]),
          varianceHours: hours(g.n[3] - g.n[2]),
        }))
        .sort(
          (a, b) =>
            a.wardName.localeCompare(b.wardName, 'th') || order.indexOf(a.positionLevel) - order.indexOf(b.positionLevel),
        ),
    };
  }

  audit(
    actor: CurrentUserPayload,
    action: string,
    entityType: string,
    entityId: string,
    beforeJson?: unknown,
    afterJson?: unknown,
  ) {
    return this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action,
      entityType,
      entityId,
      beforeJson: beforeJson ?? undefined,
      afterJson,
    });
  }
}
