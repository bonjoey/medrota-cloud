import { isNursing } from '../common/utils/position-level.util';
import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FatigueModule } from '../fatigue/fatigue.module';
import { FatigueService } from '../fatigue/fatigue.service';
import { PeriodQueryDto } from '../attendance/dto/attendance.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { dateFromKey, dateKeyOf, monthRange } from '../common/utils/zoned-time.util';

interface Period {
  month: number;
  year: number;
}

const TREND_MONTHS = 6;
const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const back = ({ month, year }: Period, n: number): Period => {
  const d = new Date(Date.UTC(year, month - 1 - n, 1));
  return { month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
};

/**
 * FR-R06: ภาพรวมผู้บริหาร — null = ยังไม่มีข้อมูลพอคำนวณ (ต่างจาก 0)
 *
 * - ผู้ป่วยต่อพยาบาล: ผู้ป่วยรายวัน × จำนวนเวรต่อวัน ÷ จำนวนเวรที่มีคนขึ้นจริง (เฉพาะวันที่มีข้อมูลทั้งสองด้าน)
 * - ขาดงาน: เวรที่ไม่มาหรือลาป่วย/ฉุกเฉิน ÷ เวรตามแผน
 * - ลาออก: ผู้พ้นสภาพใน 12 เดือน ÷ บุคลากรเฉลี่ยต้นงวดกับปลายงวด
 */
@Injectable()
export class ExecutiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fatigue: FatigueService,
  ) {}

  async dashboard(p: Period, actor: CurrentUserPayload) {
    const { hospitalId } = actor;
    const range = monthRange(p.year, p.month);
    const window = { gte: dateFromKey(range.first), lt: dateFromKey(range.next) };
    const [wards, shiftTypes, census, period, users, fatigue] = await Promise.all([
      this.prisma.ward.findMany({
        where: { hospitalId },
        select: { id: true, name: true, department: { select: { name: true } } },
        orderBy: { name: 'asc' },
      }),
      this.prisma.shiftType.count({ where: { hospitalId } }),
      this.prisma.wardCensus.findMany({ where: { ward: { hospitalId }, date: window, adc: { not: null } } }),
      this.prisma.overtimePeriod.findUnique({ where: { hospitalId_year_month: { hospitalId, ...p } } }),
      this.prisma.user.findMany({
        where: { hospitalId },
        select: { primaryWardId: true, createdAt: true, employmentEndDate: true },
      }),
      this.fatigue.overview(p, hospitalId),
    ]);
    const lines = period
      ? await this.prisma.overtimeLine.findMany({
          where: { overtimeRecord: { periodId: period.id } },
          select: {
            wardId: true,
            workDate: true,
            kind: true,
            assignmentId: true,
            otAmount: true,
            overtimeRecord: { select: { userId: true, wardId: true, positionLevel: true } },
          },
        })
      : [];
    const sick = await this.prisma.leaveRequest.findMany({
      where: { user: { hospitalId }, status: 'APPROVED', leaveType: { in: ['SICK', 'EMERGENCY'] }, startDate: { lt: window.lt }, endDate: { gte: window.gte } },
      select: { userId: true, startDate: true, endDate: true },
    });
    const isSick = (userId: string, day: Date) => sick.some((l) => l.userId === userId && l.startDate <= day && l.endDate >= day);

    const summarize = (wardId?: string) => {
      const mine = lines.filter((l) => !wardId || (l.wardId ?? l.overtimeRecord.wardId) === wardId);
      const planned = mine.filter((l) => l.assignmentId);
      const absent = planned.filter((l) => l.kind === 'ABSENT' || (l.kind === 'LEAVE' && isSick(l.overtimeRecord.userId, l.workDate)));
      const onDuty = new Map<string, number>();
      for (const l of planned.filter((x) => x.kind === 'WORKED' && isNursing(x.overtimeRecord.positionLevel))) {
        const key = `${l.wardId}|${dateKeyOf(l.workDate)}`;
        onDuty.set(key, (onDuty.get(key) ?? 0) + 1);
      }
      const rows = census.filter((c) => !wardId || c.wardId === wardId);
      let patientShifts = 0;
      let nurseShifts = 0;
      for (const c of rows) {
        const nurses = onDuty.get(`${c.wardId}|${dateKeyOf(c.date)}`);
        if (!nurses) continue;
        patientShifts += Number(c.adc) * shiftTypes;
        nurseShifts += nurses;
      }
      const days = new Set(rows.map((c) => dateKeyOf(c.date))).size;
      return {
        averagePatients: days ? Math.round((rows.reduce((s, c) => s + Number(c.adc), 0) / days) * 10) / 10 : null,
        patientsPerNurse: nurseShifts ? Math.round((patientShifts / nurseShifts) * 10) / 10 : null,
        otCost: period?.lastCalculatedAt ? Math.round(mine.reduce((s, l) => s + Number(l.otAmount) * 100, 0)) / 100 : null,
        absenteeismRate: percent(absent.length, planned.length),
        turnoverRate: this.turnover(users.filter((u) => !wardId || u.primaryWardId === wardId), window.lt),
      };
    };

    return {
      otStatus: period?.status ?? null,
      usesDemoData: census.some((c) => c.source === 'DEMO'),
      total: summarize(),
      wards: wards.map((w) => ({
        wardId: w.id,
        wardName: w.name,
        departmentName: w.department?.name ?? null,
        ...summarize(w.id),
        fatigue: fatigue.find((f) => f.wardId === w.id)!,
      })),
      trend: await this.trend(p, hospitalId),
    };
  }

  private turnover(users: Array<{ createdAt: Date; employmentEndDate: Date | null }>, end: Date) {
    const start = new Date(end);
    start.setUTCFullYear(start.getUTCFullYear() - 1);
    const employedAt = (d: Date) => users.filter((u) => !u.employmentEndDate || u.employmentEndDate >= d).length;
    const left = users.filter((u) => u.employmentEndDate && u.employmentEndDate >= start && u.employmentEndDate < end).length;
    return percent(left, (employedAt(start) + employedAt(end)) / 2);
  }

  private async trend(p: Period, hospitalId: string) {
    const months = Array.from({ length: TREND_MONTHS }, (_, i) => back(p, TREND_MONTHS - 1 - i));
    const periods = await this.prisma.overtimePeriod.findMany({
      where: { hospitalId, lastCalculatedAt: { not: null }, OR: months },
      select: { month: true, year: true, records: { select: { otAmount: true } } },
    });
    return months.map((m) => {
      const found = periods.find((x) => x.month === m.month && x.year === m.year);
      return { ...m, otCost: found ? Math.round(found.records.reduce((s, r) => s + Number(r.otAmount) * 100, 0)) / 100 : null };
    });
  }
}

@Controller('executive')
export class ExecutiveController {
  constructor(private readonly executive: ExecutiveService) {}

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Get('dashboard')
  dashboard(@Query() q: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.executive.dashboard({ month: q.month, year: q.year }, actor);
  }
}

@Module({ imports: [FatigueModule], controllers: [ExecutiveController], providers: [ExecutiveService] })
export class ExecutiveModule {}
