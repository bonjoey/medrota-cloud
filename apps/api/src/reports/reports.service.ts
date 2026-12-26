import { positionLabel } from '../common/utils/position-level.util';
import { resolveSigners } from './report-signers';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Workbook } from 'exceljs';
import { PrismaService } from '../prisma/prisma.service';
import { LeaveType, PositionLevel } from '@prisma/client';
import { dutyFilter, fetchLeaveDays } from '../common/utils/leave-days.util';
import { computeShiftHours } from '../common/utils/shift-time.util';
import { SHIFT_KINDS, SHIFT_LETTERS, ShiftKind, shiftKindOf } from '../common/utils/shift-kind.util';
import { dateFromKey, dateKeyOf, monthRange, shiftDateKey, zonedWallTime } from '../common/utils/zoned-time.util';
import { bahtText } from '../common/utils/baht-text.util';
import { PdfColumn, PdfReport } from './pdf-table';

interface ActorContext {
  userId: string;
  hospitalId: string;
  role: string;
  wardId?: string | null;
}

const OVERTIME_RED = '#C00000';
const SHIFT_HOURS = 8;
const WEEKDAYS = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

interface ReportRow {
  employeeCode: string;
  fullName: string;
  positionLevel: PositionLevel;
  /** "YYYY-MM-DD" -> เวรปกติของวันนั้น (ไม่รวมเวร OT) เรียงเช้า บ่าย ดึก */
  byDate: Record<string, Array<{ name: string; kind: ShiftKind }>>;
  /** วันที่มีเวร OT อย่างเดียว ไม่ใช่วันหยุด */
  overtimeDates: Set<string>;
  leaveByDate: Record<string, LeaveType>;
  totalShifts: number;
  totalHours: number;
}

const THAI_MONTHS = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];

/**
 * FR-R01: รายงานสรุปตารางเวรประจำเดือน พร้อมพิมพ์และส่งออก PDF และ Excel
 *
 * รูปแบบรายงาน: 1 แถวต่อบุคลากร, 1 คอลัมน์ต่อวันในเดือน (แสดงรหัสประเภทเวร),
 * ปิดท้ายด้วยจำนวนเวรรวมและชั่วโมงรวม — ครอบคลุมทั้งไว้พิมพ์ (PDF) และไว้ประมวลผลต่อ (Excel)
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async loadReportData(scheduleId: string, actor: ActorContext, position?: PositionLevel) {
    const schedule = await this.prisma.schedule.findFirst({
      where: { id: scheduleId, hospitalId: actor.hospitalId },
      include: { ward: { include: { hospital: true } } },
    });
    if (!schedule) throw new NotFoundException('ไม่พบตารางเวร');
    if (actor.role === 'HEAD_NURSE' && schedule.wardId !== actor.wardId) {
      throw new ForbiddenException('ไม่มีสิทธิ์เข้าถึงตารางเวรของหอผู้ป่วยอื่น');
    }

    const assignments = await this.prisma.scheduleAssignment.findMany({
      where: { scheduleId, ...(position ? { user: { positionLevel: position } } : {}) },
      include: {
        user: { select: { fullName: true, employeeCode: true, positionLevel: true } },
        shiftType: true,
      },
      orderBy: [{ user: { fullName: 'asc' } }, { date: 'asc' }],
    });

    const daysInMonth = new Date(schedule.year, schedule.month, 0).getDate();
    const dateKeys: string[] = [];
    for (let day = 1; day <= daysInMonth; day += 1) {
      dateKeys.push(`${schedule.year}-${String(schedule.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }

    const range = monthRange(schedule.year, schedule.month);
    const inReport = { ...(position ? { positionLevel: position } : {}), OR: [{ id: { in: assignments.map((a) => a.userId) } }, { primaryWardId: schedule.wardId, status: 'ACTIVE' as const }] };
    const leaveDays = await fetchLeaveDays(this.prisma, inReport, range.first, range.next);
    const onDuty = dutyFilter(leaveDays);
    const leavers = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(leaveDays.map((l) => l.userId))] } },
      select: { id: true, fullName: true, employeeCode: true, positionLevel: true },
    });
    const rowsByUser = new Map<string, ReportRow>();
    const rowOf = (key: string, user: { fullName: string; employeeCode: string; positionLevel: PositionLevel }) => {
      if (!rowsByUser.has(key)) {
        rowsByUser.set(key, {
          employeeCode: user.employeeCode,
          fullName: user.fullName,
          positionLevel: user.positionLevel,
          byDate: {},
          overtimeDates: new Set(),
          leaveByDate: {},
          totalShifts: 0,
          totalHours: 0,
        });
      }
      return rowsByUser.get(key)!;
    };
    for (const u of leavers) {
      const row = rowOf(u.id, u);
      for (const l of leaveDays) if (l.userId === u.id) row.leaveByDate[l.date] = l.leaveType;
    }
    for (const a of assignments) {
      const row = rowOf(a.userId, a.user);
      if (!onDuty(a)) continue;
      // เวร OT อยู่ในรายงาน OT เท่านั้น
      if (a.isOvertime) {
        row.overtimeDates.add(dateKeyOf(a.date));
        continue;
      }
      const day = (row.byDate[dateKeyOf(a.date)] ??= []);
      day.push({ name: a.shiftType.name, kind: shiftKindOf(a.shiftType.startTime) });
      day.sort((x, y) => SHIFT_KINDS.indexOf(x.kind) - SHIFT_KINDS.indexOf(y.kind));
      row.totalShifts += 1;
      row.totalHours += computeShiftHours(a.shiftType.startTime, a.shiftType.endTime, a.shiftType.crossesMidnight);
    }

    const rows = Array.from(rowsByUser.values()).sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));

    return { schedule, dateKeys, rows };
  }

  /** วันหยุด = ไม่มีเวร ไม่มีเวร OT และไม่ได้ลา */
  private countDays(row: ReportRow, dateKeys: string[]) {
    const leaves = Object.values(row.leaveByDate);
    return {
      off: dateKeys.filter((d) => !row.byDate[d] && !row.overtimeDates.has(d) && !row.leaveByDate[d]).length,
      vacation: leaves.filter((t) => t === 'VACATION').length,
      otherLeave: leaves.filter((t) => t !== 'VACATION').length,
    };
  }

  async generateExcel(scheduleId: string, actor: ActorContext): Promise<Buffer> {
    const { schedule, dateKeys, rows } = await this.loadReportData(scheduleId, actor);

    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('ตารางเวร');

    const header = ['รหัสพนักงาน', 'ชื่อ-สกุล', ...dateKeys.map((d) => Number(d.slice(8, 10))), 'วันหยุด', 'ลาพักร้อน (V)', 'ลาอื่น', 'รวมเวร', 'รวมชั่วโมง'];
    sheet.addRow(header);
    sheet.getRow(1).font = { bold: true };

    for (const row of rows) {
      const days = this.countDays(row, dateKeys);
      sheet.addRow([
        row.employeeCode,
        row.fullName,
        ...dateKeys.map((d) => [...(row.leaveByDate[d] ? [row.leaveByDate[d] === 'VACATION' ? 'V' : 'ลา'] : []), ...(row.byDate[d] ?? []).map((x) => x.name)].join(' + ')),
        days.off,
        days.vacation,
        days.otherLeave,
        row.totalShifts,
        Math.round(row.totalHours * 100) / 100,
      ]);
    }

    sheet.columns.forEach((col, idx) => {
      col.width = idx < 2 ? 20 : 11;
    });

    const title = `ตารางเวร ${schedule.ward.name} เดือน ${THAI_MONTHS[schedule.month - 1]} ${schedule.year + 543}`;
    sheet.insertRow(1, [title]);
    sheet.mergeCells(1, 1, 1, header.length);
    sheet.getRow(1).font = { bold: true, size: 14 };

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(arrayBuffer);
  }

  /** รายงานผลการปฏิบัติงานขึ้นเวร: อักษรย่อ ช/บ/ด, O = วันหยุด และจำนวนคนต่อวันแยกเวร ไม่รวมเวร OT */
  async generatePdf(scheduleId: string, actor: ActorContext, position?: PositionLevel): Promise<Buffer> {
    const { schedule, dateKeys, rows } = await this.loadReportData(scheduleId, actor, position);
    const pdf = new PdfReport();
    pdf.line('รายงานตารางการขึ้นปฏิบัติงาน', { size: 13, bold: true });
    pdf.line(`${schedule.ward.name} ${schedule.ward.hospital.name}`);
    pdf.line(`ประจำเดือน ${THAI_MONTHS[schedule.month - 1]} พ.ศ. ${schedule.year + 543}`, { gap: 6 });
    if (schedule.status !== 'PUBLISHED') pdf.line('ฉบับร่าง ยังไม่ประกาศใช้', { size: 9, bold: true });

    const days = await this.dayColumns(dateKeys, actor.hospitalId, pdf.width - 22 - 30 - 112 - 7 * 23);
    const columns: PdfColumn[] = [
      { label: 'ลำดับ', width: 22 },
      { label: 'ระดับ', width: 30 },
      { label: 'ชื่อ-สกุล', width: 112, align: 'left' },
      ...days,
      ...['หยุด', 'V', 'ลาอื่น', 'ช', 'บ', 'ด', 'ชม.'].map((label) => ({ label, width: 23 })),
    ];
    const countKind = (row: ReportRow, kind: ShiftKind) => Object.values(row.byDate).flat().filter((x) => x.kind === kind).length;
    pdf.table(
      columns,
      rows.map((row, i) => [
        String(i + 1),
        positionLabel(row.positionLevel),
        row.fullName,
        ...dateKeys.map((d) => {
          const leave = row.leaveByDate[d] && (row.leaveByDate[d] === 'VACATION' ? 'V' : 'ลา');
          const letters = (leave ?? '') + (row.byDate[d] ?? []).map((x) => SHIFT_LETTERS[x.kind]).join('');
          return letters || (row.overtimeDates.has(d) ? '' : 'O');
        }),
        ...Object.values(this.countDays(row, dateKeys)).map(String),
        ...SHIFT_KINDS.map((k) => String(countKind(row, k))),
        String(Math.round(row.totalHours * 100) / 100),
      ]),
      SHIFT_KINDS.map((kind) => [
        '',
        '',
        `จำนวนคนเวร ${SHIFT_LETTERS[kind]}`,
        ...dateKeys.map((d) => String(rows.filter((r) => r.byDate[d]?.some((x) => x.kind === kind)).length)),
        '',
        '',
        '',
        ...SHIFT_KINDS.map((k) => (k === kind ? String(rows.reduce((sum, r) => sum + countKind(r, k), 0)) : '')),
        kind === 'NIGHT' ? String(Math.round(rows.reduce((sum, r) => sum + r.totalHours, 0) * 100) / 100) : '',
      ]),
    );
    pdf.signatures(resolveSigners(schedule.ward.hospital.reportSigners, schedule.ward.reportSigners));
    return pdf.finish();
  }

  /** หลักฐานการจ่ายเงินค่าตอบแทน: วันที่เป็น OT แสดงอักษรย่อเวรสีแดง ช่องรวม = จำนวนวันที่มีเวร OT (ช่องละ 1) */
  async overtimeClaimPdf(q: { month: number; year: number; wardId?: string; position?: PositionLevel }, actor: ActorContext) {
    const wardId = actor.role === 'HEAD_NURSE' ? actor.wardId : q.wardId;
    if (!wardId) throw new BadRequestException('กรุณาเลือกหอผู้ป่วย');
    const [ward, period] = await Promise.all([
      this.prisma.ward.findFirst({ where: { id: wardId, hospitalId: actor.hospitalId }, include: { hospital: true } }),
      this.prisma.overtimePeriod.findUnique({
        where: { hospitalId_year_month: { hospitalId: actor.hospitalId, year: q.year, month: q.month } },
      }),
    ]);
    if (!ward) throw new NotFoundException('ไม่พบหอผู้ป่วย');
    if (!period?.lastCalculatedAt) throw new NotFoundException('ยังไม่ได้คำนวณ OT ของเดือนนี้');
    const records = await this.prisma.overtimeRecord.findMany({
      where: { periodId: period.id, wardId, otHours: { gt: 0 }, ...(q.position ? { positionLevel: q.position } : {}) },
      include: {
        user: { select: { fullName: true, employeeCode: true } },
        lines: { where: { otMinutes: { gt: 0 } }, select: { workDate: true, plannedStart: true, clockIn: true, otMinutes: true } },
      },
      orderBy: { user: { employeeCode: 'asc' } },
    });

    const range = monthRange(q.year, q.month);
    const dateKeys: string[] = [];
    for (let d = range.first; d < range.next; d = shiftDateKey(d, 1)) dateKeys.push(d);
    const format = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const money = (satang: number) => format.format(satang / 100);
    const taxPercent = Number(period.withholdingTaxPercent);
    const rows = records.map((r) => {
      const gross = Math.round(Number(r.otAmount) * 100);
      const tax = Math.round((gross * taxPercent) / 100);
      const byDate = new Map<string, Set<ShiftKind>>();
      for (const l of r.lines) {
        const start = l.plannedStart ?? l.clockIn;
        if (!start) continue;
        const key = dateKeyOf(l.workDate);
        byDate.set(key, (byDate.get(key) ?? new Set()).add(shiftKindOf(zonedWallTime(start, ward.hospital.timezone).slice(11, 16))));
      }
      return { ...r, gross, tax, byDate };
    });
    const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((total, r) => total + pick(r), 0);

    const pdf = new PdfReport();
    pdf.line('หลักฐานการจ่ายเงินค่าตอบแทนในการรักษาพยาบาลผู้ป่วยนอกเวลาราชการและวันหยุดนักขัตฤกษ์', { size: 13, bold: true });
    pdf.line(`${ward.name} ${ward.hospital.name} ประจำเดือน ${THAI_MONTHS[q.month - 1]} พ.ศ. ${q.year + 543}`, { gap: 6 });
    if (period.status !== 'CLOSED') pdf.line('ฉบับร่าง ยังไม่ปิดรอบ ตัวเลขอาจเปลี่ยนได้', { size: 9, bold: true });
    const days = await this.dayColumns(dateKeys, actor.hospitalId, pdf.width - 22 - 100 - 30 - 28 - 26 - 50 - 46 - 50 - 60);
    pdf.table(
      [
        { label: 'ลำดับ', width: 22 },
        { label: 'ชื่อ-สกุล', width: 100, align: 'left' },
        { label: 'ตำแหน่ง', width: 30 },
        { label: 'อัตรา', sub: 'ต่อเวร', width: 28 },
        ...days.map((c, i) => ({ ...c, sub: WEEKDAYS[dateFromKey(dateKeys[i]).getUTCDay()], color: OVERTIME_RED })),
        { label: 'รวม', sub: '(เวร)', width: 26 },
        { label: 'จำนวน', sub: 'เงินเบิก', width: 50, align: 'right' },
        { label: 'ภาษี หัก ณ', sub: 'ที่จ่าย', width: 46, align: 'right' },
        { label: 'รวมเงิน', width: 50, align: 'right' },
        { label: 'ลายมือชื่อผู้รับเงิน', width: 60 },
      ],
      rows.map((r, i) => [
        String(i + 1),
        r.user.fullName,
        positionLabel(r.positionLevel),
        String(Math.round(Number(r.hourlyRate) * SHIFT_HOURS * 100) / 100),
        ...dateKeys.map((d) => SHIFT_KINDS.filter((k) => r.byDate.get(d)?.has(k)).map((k) => SHIFT_LETTERS[k]).join('')),
        String(r.byDate.size),
        money(r.gross - r.tax),
        money(r.tax),
        money(r.gross),
        '',
      ]),
      [
        [
          '',
          'รวมเป็นเงินทั้งสิ้น',
          '',
          '',
          ...dateKeys.map(() => ''),
          String(sum((r) => r.byDate.size)),
          money(sum((r) => r.gross - r.tax)),
          money(sum((r) => r.tax)),
          money(sum((r) => r.gross)),
          '',
        ],
      ],
    );
    pdf.line(`(${bahtText(sum((r) => r.gross))})`, { size: 10, bold: true, gap: 6 });
    pdf.line(
      'ขอรับรองว่าผู้ที่ได้รับเงินค่าตอบแทนปฏิบัติงานนอกเวลาราชการและวันหยุดราชการดังกล่าว ได้ปฏิบัติงานจริง ทั้งนี้ ได้ตรวจสอบกับสมุดลงเวลาการปฏิบัติงานแล้วเป็นจริงตามที่เบิก ได้ตรวจสอบเอกสารการเบิกถูกต้องแล้ว',
      { size: 8 },
    );
    pdf.signatures(resolveSigners(ward.hospital.reportSigners, ward.reportSigners));
    return pdf.finish();
  }

  /** คอลัมน์วันที่ 1-31 แรเงาเสาร์ อาทิตย์ และวันหยุดราชการ */
  private async dayColumns(dateKeys: string[], hospitalId: string, width: number): Promise<PdfColumn[]> {
    const holidays = await this.prisma.publicHoliday.findMany({
      where: { hospitalId, date: { gte: dateFromKey(dateKeys[0]), lte: dateFromKey(dateKeys[dateKeys.length - 1]) } },
    });
    const off = new Set(holidays.map((h) => dateKeyOf(h.date)));
    return dateKeys.map((d) => ({
      label: String(Number(d.slice(8))),
      width: width / dateKeys.length,
      shaded: off.has(d) || [0, 6].includes(dateFromKey(d).getUTCDay()),
    }));
  }

  // ---------------------------------------------------------------------------
  // FR-R07 (Could Have, MVP 3 Sprint 10): รายงานประวัติการแลกเวรประจำเดือน
  // ---------------------------------------------------------------------------
  async shiftSwapHistory(actor: ActorContext, query: { month: number; year: number }) {
    const monthStart = new Date(query.year, query.month - 1, 1);
    const monthEnd = new Date(query.year, query.month, 1);

    const where: Record<string, unknown> = {
      createdAt: { gte: monthStart, lt: monthEnd },
      requester: { hospitalId: actor.hospitalId },
    };
    if (actor.role === 'HEAD_NURSE') {
      where.OR = [{ requester: { primaryWardId: actor.wardId } }, { counterparty: { primaryWardId: actor.wardId } }];
    }

    const swaps = await this.prisma.shiftSwapRequest.findMany({
      where,
      include: {
        requester: { select: { id: true, fullName: true, employeeCode: true, primaryWard: { select: { name: true } } } },
        counterparty: { select: { id: true, fullName: true, employeeCode: true, primaryWard: { select: { name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const byStatus: Record<string, number> = {};
    const byWard = new Map<string, number>();
    const byUser = new Map<string, { userId: string; fullName: string; count: number }>();

    for (const s of swaps) {
      byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;

      const wardName = s.requester.primaryWard?.name ?? 'ไม่ระบุหอผู้ป่วย';
      byWard.set(wardName, (byWard.get(wardName) ?? 0) + 1);

      for (const person of [s.requester, s.counterparty]) {
        const row = byUser.get(person.id) ?? { userId: person.id, fullName: person.fullName, count: 0 };
        row.count += 1;
        byUser.set(person.id, row);
      }
    }

    return {
      month: query.month,
      year: query.year,
      total: swaps.length,
      byStatus,
      byWard: Array.from(byWard.entries()).map(([wardName, count]) => ({ wardName, count })),
      byUser: Array.from(byUser.values()).sort((a, b) => b.count - a.count),
      items: swaps,
    };
  }

  // ---------------------------------------------------------------------------
  // FR-R08 (Could Have, MVP 3 Sprint 10): รายงานวิเคราะห์การลาหยุดประจำปี
  // ---------------------------------------------------------------------------
  async leaveAnalysis(actor: ActorContext, query: { year: number }) {
    const yearStart = new Date(query.year, 0, 1);
    const yearEnd = new Date(query.year + 1, 0, 1);

    const where: Record<string, unknown> = {
      startDate: { lt: yearEnd },
      endDate: { gte: yearStart },
      user: { hospitalId: actor.hospitalId },
    };
    if (actor.role === 'HEAD_NURSE') {
      where.user = { hospitalId: actor.hospitalId, primaryWardId: actor.wardId };
    }

    const leaves = await this.prisma.leaveRequest.findMany({
      where,
      include: { user: { select: { id: true, fullName: true, primaryWard: { select: { name: true } } } } },
      orderBy: { startDate: 'asc' },
    });

    const byType: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    const byWard = new Map<string, number>();
    const byMonth = Array.from({ length: 12 }, () => 0);

    for (const l of leaves) {
      byType[l.leaveType] = (byType[l.leaveType] ?? 0) + 1;
      byStatus[l.status] = (byStatus[l.status] ?? 0) + 1;
      byWard.set(l.user.primaryWard?.name ?? 'ไม่ระบุหอผู้ป่วย', (byWard.get(l.user.primaryWard?.name ?? 'ไม่ระบุหอผู้ป่วย') ?? 0) + 1);
      byMonth[l.startDate.getMonth()] += 1;
    }

    const decided = (byStatus['APPROVED'] ?? 0) + (byStatus['REJECTED'] ?? 0);
    const approvalRate = decided > 0 ? Math.round(((byStatus['APPROVED'] ?? 0) / decided) * 1000) / 10 : null;

    return {
      year: query.year,
      total: leaves.length,
      byType,
      byStatus,
      approvalRatePercent: approvalRate,
      byWard: Array.from(byWard.entries()).map(([wardName, count]) => ({ wardName, count })),
      byMonth,
      items: leaves,
    };
  }
}
