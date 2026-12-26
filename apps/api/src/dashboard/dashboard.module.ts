import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { IsOptional, IsUUID } from 'class-validator';
import { LeaveType, PositionLevel, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PeriodQueryDto } from '../attendance/dto/attendance.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { dutyFilter, fetchLeaveDays } from '../common/utils/leave-days.util';
import { computeShiftHours } from '../common/utils/shift-time.util';
import { SHIFT_KINDS, ShiftKind, shiftKindOf } from '../common/utils/shift-kind.util';
import { DAY_MS, dateFromKey, dateKeyOf, monthRange, shiftDateKey } from '../common/utils/zoned-time.util';
import { summarizeWorkload } from './workload';

const TREND_MONTHS = 3;
/** ดึงเผื่อก่อนและหลังเดือน เพื่อให้นับเวรต่อเนื่องและสัปดาห์ที่คร่อมเดือนได้ครบ */
const PADDING_DAYS = 14;
const LEVELS: PositionLevel[] = ['RN', 'PN', 'NA', 'STAFF'];
const zeroPerLevel = () => ({ RN: 0, PN: 0, NA: 0, STAFF: 0 });
const round1 = (v: number) => Math.round(v * 10) / 10;

export class DashboardQueryDto extends PeriodQueryDto {
  @IsOptional()
  @IsUUID()
  wardId?: string;
}

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  /** นับจากตารางที่ประกาศใช้แล้วเท่านั้น หัวหน้าพยาบาลเห็นเฉพาะ Ward ของตน */
  async summary(q: DashboardQueryDto, actor: CurrentUserPayload) {
    const { hospitalId } = actor;
    const isHead = actor.role === 'HEAD_NURSE';
    // หัวหน้าที่ยังไม่ผูก Ward ต้องไม่หลุดไปเห็นทั้งโรงพยาบาล
    const wardId = isHead ? (actor.wardId ?? '') : q.wardId;
    const months = Array.from({ length: TREND_MONTHS }, (_, i) => {
      const d = new Date(Date.UTC(q.year, q.month - TREND_MONTHS + i, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
    });
    const range = monthRange(q.year, q.month);
    const window = { gte: dateFromKey(range.first), lt: dateFromKey(range.next) };
    const from = monthRange(months[0].year, months[0].month).first;

    const [staff, holidays, rows, leaves, periods] = await Promise.all([
      this.prisma.user.groupBy({
        by: ['positionLevel'],
        where: {
          hospitalId,
          status: 'ACTIVE',
          role: { in: ['NURSE', 'HEAD_NURSE'] },
          primaryWardId: wardId !== undefined ? wardId : { not: null },
        },
        _count: { _all: true },
      }),
      this.prisma.publicHoliday.findMany({ where: { hospitalId, date: window }, select: { date: true } }),
      this.prisma.scheduleAssignment.findMany({
        where: {
          schedule: { hospitalId, status: 'PUBLISHED', ...(wardId !== undefined ? { wardId } : {}) },
          date: { gte: dateFromKey(from), lt: dateFromKey(shiftDateKey(range.next, PADDING_DAYS)) },
        },
        select: { userId: true, date: true, shiftTypeId: true, user: { select: { positionLevel: true } } },
      }),
      this.prisma.leaveRequest.findMany({
        where: {
          status: 'APPROVED',
          user: { hospitalId, ...(wardId !== undefined ? { primaryWardId: wardId } : {}) },
          startDate: { lt: window.lt },
          endDate: { gte: window.gte },
        },
        select: { leaveType: true, startDate: true, endDate: true },
      }),
      this.prisma.overtimePeriod.findMany({
        where: { hospitalId, lastCalculatedAt: { not: null }, OR: months },
        select: {
          month: true,
          year: true,
          records: { where: wardId !== undefined ? { wardId } : {}, select: { otHours: true } },
        },
      }),
    ]);

    const types = await this.prisma.shiftType.findMany({ where: { hospitalId } });
    const typeInfo = new Map(
      types.map((t) => [
        t.id,
        { kind: shiftKindOf(t.startTime), hours: computeShiftHours(t.startTime, t.endTime, t.crossesMidnight) },
      ]),
    );
    const personLeaveDays = await fetchLeaveDays(this.prisma, { id: { in: [...new Set(rows.map((r) => r.userId))] } }, from, shiftDateKey(range.next, PADDING_DAYS));
    const onDuty = dutyFilter(personLeaveDays);
    const typeById = new Map(types.map((t) => [t.id, t]));
    const shifts = rows.filter((r) => onDuty({ ...r, shiftType: typeById.get(r.shiftTypeId)! })).map((r) => ({
      userId: r.userId,
      level: r.user.positionLevel,
      date: dateKeyOf(r.date),
      ...typeInfo.get(r.shiftTypeId)!,
    }));

    const daysInMonth = Math.round((window.lt.getTime() - window.gte.getTime()) / DAY_MS);
    const holidayKeys = new Set(holidays.map((h) => dateKeyOf(h.date)));
    const offDays = Array.from({ length: daysInMonth }, (_, i) => shiftDateKey(range.first, i)).filter(
      (d) => holidayKeys.has(d) || [0, 6].includes(dateFromKey(d).getUTCDay()),
    ).length;

    const trend = months.map((m) => {
      const r = monthRange(m.year, m.month);
      const mine = shifts.filter((s) => r.inMonth(s.date));
      const byKind = Object.fromEntries(SHIFT_KINDS.map((k) => [k, zeroPerLevel()])) as Record<ShiftKind, ReturnType<typeof zeroPerLevel>>;
      for (const s of mine) byKind[s.kind][s.level] += 1;
      const period = periods.find((p) => p.month === m.month && p.year === m.year);
      return {
        ...m,
        byKind,
        otHours: period ? round1(period.records.reduce((sum, x) => sum + Number(x.otHours), 0)) : null,
        otPeople: period ? period.records.filter((x) => Number(x.otHours) > 0).length : null,
      };
    });

    // เฉลี่ยเฉพาะวันที่มีตาราง ไม่เช่นนั้นเดือนที่ประกาศไม่ครบจะดูเหมือนคนน้อย
    const inMonth = shifts.filter((s) => range.inMonth(s.date));
    const scheduledDays = new Set(inMonth.map((s) => s.date)).size;
    const average = Object.fromEntries(
      SHIFT_KINDS.map((k) => [k, scheduledDays ? round1(inMonth.filter((s) => s.kind === k).length / scheduledDays) : null]),
    ) as Record<ShiftKind, number | null>;

    const leaveDays: Partial<Record<LeaveType, number>> = {};
    for (const l of leaves) {
      const start = Math.max(l.startDate.getTime(), window.gte.getTime());
      const end = Math.min(l.endDate.getTime(), window.lt.getTime() - DAY_MS);
      leaveDays[l.leaveType] = (leaveDays[l.leaveType] ?? 0) + Math.round((end - start) / DAY_MS) + 1;
    }

    const { longWeekUserIds, ...workload } = summarizeWorkload(shifts, range.inMonth);
    const levelOf = new Map(shifts.map((s) => [s.userId, s.level]));
    const longWeek = zeroPerLevel();
    for (const id of longWeekUserIds) longWeek[levelOf.get(id)!] += 1;

    const byLevel = zeroPerLevel();
    for (const s of staff) byLevel[s.positionLevel] = s._count._all;
    const current = trend[TREND_MONTHS - 1];
    return {
      staff: { total: LEVELS.reduce((sum, l) => sum + byLevel[l], 0), byLevel },
      workingDays: daysInMonth - offDays,
      offDays,
      average,
      trend,
      leaveDays,
      workload: {
        ...workload,
        longWeek,
        averageOtHours: current.otHours !== null && workload.people ? round1(current.otHours / workload.people) : null,
      },
    };
  }
}

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get('summary')
  summary(@Query() q: DashboardQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.dashboard.summary(q, actor);
  }
}

@Module({ controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
