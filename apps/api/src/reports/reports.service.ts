import { resolveSigners } from './report-signers';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Workbook } from 'exceljs';
import { PrismaService } from '../prisma/prisma.service';
import { PositionLevel } from '@prisma/client';
import { computeShiftHours } from '../common/utils/shift-time.util';
import { SHIFT_KINDS, SHIFT_LETTERS, ShiftKind, shiftKindOf } from '../common/utils/shift-kind.util';
import { dateFromKey, dateKeyOf, monthRange, shiftDateKey } from '../common/utils/zoned-time.util';
import { PdfColumn, PdfReport } from './pdf-table';

interface ActorContext {
  userId: string;
  hospitalId: string;
  role: string;
  wardId?: string | null;
}

const OVERTIME_BLUE = '#0000FF';

interface ReportRow {
  employeeCode: string;
  fullName: string;
  positionLevel: PositionLevel;
  byDate: Record<string, string>; // "YYYY-MM-DD" -> ชื่อเวร
  kindByDate: Record<string, ShiftKind>;
  overtimeDates: Set<string>;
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

    const rowsByUser = new Map<string, ReportRow>();
    for (const a of assignments) {
      const key = a.userId;
      if (!rowsByUser.has(key)) {
        rowsByUser.set(key, {
          employeeCode: a.user.employeeCode,
          fullName: a.user.fullName,
          positionLevel: a.user.positionLevel,
          byDate: {},
          kindByDate: {},
          overtimeDates: new Set(),
          totalShifts: 0,
          totalHours: 0,
        });
      }
      const row = rowsByUser.get(key)!;
      const dateKey = a.date.toISOString().slice(0, 10);
      row.byDate[dateKey] = a.isOvertime ? `${a.shiftType.name} OT` : a.shiftType.name;
      if (a.isOvertime) row.overtimeDates.add(dateKey);
      row.kindByDate[dateKey] = shiftKindOf(a.shiftType.startTime);
      row.totalShifts += 1;
      row.totalHours += computeShiftHours(a.shiftType.startTime, a.shiftType.endTime, a.shiftType.crossesMidnight);
    }

    const rows = Array.from(rowsByUser.values()).sort((a, b) => a.fullName.localeCompare(b.fullName));

    return { schedule, dateKeys, rows };
  }

  async generateExcel(scheduleId: string, actor: ActorContext): Promise<Buffer> {
    const { schedule, dateKeys, rows } = await this.loadReportData(scheduleId, actor);

    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('ตารางเวร');

    const header = ['รหัสพนักงาน', 'ชื่อ-สกุล', ...dateKeys.map((d) => Number(d.slice(8, 10))), 'รวมเวร', 'รวมชั่วโมง'];
    sheet.addRow(header);
    sheet.getRow(1).font = { bold: true };

    for (const row of rows) {
      sheet.addRow([
        row.employeeCode,
        row.fullName,
        ...dateKeys.map((d) => row.byDate[d] ?? ''),
        row.totalShifts,
        Math.round(row.totalHours * 100) / 100,
      ]);
    }

    rows.forEach((row, i) =>
      dateKeys.forEach((d, c) => {
        if (row.overtimeDates.has(d)) sheet.getCell(i + 2, c + 3).font = { bold: true, color: { argb: 'FF0000FF' } };
      }),
    );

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

  /** รายงานผลการปฏิบัติงานขึ้นเวร: อักษรย่อ ช/บ/ด, O = วันหยุด และจำนวนคนต่อวันแยกเวร */
  async generatePdf(scheduleId: string, actor: ActorContext, position?: PositionLevel): Promise<Buffer> {
    const { schedule, dateKeys, rows } = await this.loadReportData(scheduleId, actor, position);
    const overtime = await this.prisma.overtimeRecord.findMany({
      where: { period: { hospitalId: actor.hospitalId, year: schedule.year, month: schedule.month, lastCalculatedAt: { not: null } } },
      select: { otHours: true, user: { select: { employeeCode: true } } },
    });
    const otHours = new Map(overtime.map((r) => [r.user.employeeCode, Number(r.otHours)]));

    const pdf = new PdfReport();
    pdf.line('รายงานตารางการขึ้นปฏิบัติงาน', { size: 13, bold: true });
    pdf.line(`${schedule.ward.name} ${schedule.ward.hospital.name}`);
    pdf.line(`ประจำเดือน ${THAI_MONTHS[schedule.month - 1]} พ.ศ. ${schedule.year + 543}`, { gap: 6 });
    if (schedule.status !== 'PUBLISHED') pdf.line('ฉบับร่าง ยังไม่ประกาศใช้', { size: 9, bold: true });

    const days = await this.dayColumns(dateKeys, actor.hospitalId, pdf.width - 22 - 30 - 112 - 5 * 26);
    const columns: PdfColumn[] = [
      { label: 'ลำดับ', width: 22 },
      { label: 'ระดับ', width: 30 },
      { label: 'ชื่อ-สกุล', width: 112, align: 'left' },
      ...days,
      ...['หยุด', 'ช', 'บ', 'ด', 'OT (ชม.)'].map((label) => ({ label, width: 26 })),
    ];
    const countKind = (row: ReportRow, kind: ShiftKind) => Object.values(row.kindByDate).filter((k) => k === kind).length;
    pdf.table(
      columns,
      rows.map((row, i) => [
        String(i + 1),
        row.positionLevel,
        row.fullName,
        ...dateKeys.map((d) => {
          if (!row.kindByDate[d]) return 'O';
          const letter = SHIFT_LETTERS[row.kindByDate[d]];
          // ใส่ * คู่กับสี เพราะรายงานมักพิมพ์ขาวดำ
          return row.overtimeDates.has(d) ? { text: `${letter}*`, color: OVERTIME_BLUE } : letter;
        }),
        String(dateKeys.length - row.totalShifts),
        ...SHIFT_KINDS.map((k) => String(countKind(row, k))),
        otHours.has(row.employeeCode) ? String(otHours.get(row.employeeCode)) : '-',
      ]),
      SHIFT_KINDS.map((kind) => [
        '',
        '',
        `จำนวนคนเวร ${SHIFT_LETTERS[kind]}`,
        ...dateKeys.map((d) => String(rows.filter((r) => r.kindByDate[d] === kind).length)),
        '',
        ...SHIFT_KINDS.map((k) => (k === kind ? String(rows.reduce((sum, r) => sum + countKind(r, k), 0)) : '')),
        '',
      ]),
    );
    pdf.line('ช = เช้า   บ = บ่าย   ด = ดึก   O = วันหยุด   ตัวอักษรสีน้ำเงินมี * = เวร OT   OT เป็น - หมายถึงยังไม่ได้คำนวณ OT ของเดือนนี้', { size: 8, align: 'left' });
    pdf.signatures(resolveSigners(schedule.ward.hospital.reportSigners, schedule.ward.reportSigners));
    return pdf.finish();
  }

  /** หลักฐานการเบิกเงินล่วงเวลา: ชั่วโมง OT รายวันจากผลคำนวณเดือนนั้น */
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
      include: { user: { select: { fullName: true } }, lines: { select: { workDate: true, otMinutes: true } } },
      orderBy: { user: { fullName: 'asc' } },
    });

    const range = monthRange(q.year, q.month);
    const dateKeys: string[] = [];
    for (let d = range.first; d < range.next; d = shiftDateKey(d, 1)) dateKeys.push(d);
    const money = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const hours = (v: number) => String(Math.round(v * 100) / 100);

    const pdf = new PdfReport();
    pdf.line('หลักฐานการเบิกเงินค่าปฏิบัติงานล่วงเวลา', { size: 13, bold: true });
    pdf.line(`${ward.name} ${ward.hospital.name}`);
    pdf.line(`ประจำเดือน ${THAI_MONTHS[q.month - 1]} พ.ศ. ${q.year + 543}`, { gap: 6 });
    if (period.status !== 'CLOSED') pdf.line('ฉบับร่าง ยังไม่ปิดรอบ ตัวเลขอาจเปลี่ยนได้', { size: 9, bold: true });
    const days = await this.dayColumns(dateKeys, actor.hospitalId, pdf.width - 22 - 28 - 104 - 38 - 32 - 54 - 74);
    pdf.table(
      [
        { label: 'ลำดับ', width: 22 },
        { label: 'ชื่อ-สกุล', width: 104, align: 'left' },
        { label: 'ระดับ', width: 28 },
        { label: 'บาท/ชม.', width: 38, align: 'right' },
        ...days,
        { label: 'รวม ชม.', width: 32, align: 'right' },
        { label: 'เงิน (บาท)', width: 54, align: 'right' },
        { label: 'ลายมือชื่อผู้รับเงิน', width: 74 },
      ],
      records.map((r, i) => [
        String(i + 1),
        r.user.fullName,
        r.positionLevel,
        money.format(Number(r.hourlyRate)),
        ...dateKeys.map((d) => {
          const minutes = r.lines.filter((l) => dateKeyOf(l.workDate) === d).reduce((sum, l) => sum + l.otMinutes, 0);
          return minutes ? hours(minutes / 60) : '';
        }),
        hours(Number(r.otHours)),
        money.format(Number(r.otAmount)),
        '',
      ]),
      [
        [
          '',
          'รวมทั้งสิ้น',
          '',
          '',
          ...dateKeys.map(() => ''),
          hours(records.reduce((sum, r) => sum + Number(r.otHours), 0)),
          money.format(records.reduce((sum, r) => sum + Math.round(Number(r.otAmount) * 100), 0) / 100),
          '',
        ],
      ],
    );
    pdf.line('ช่องรายวันเป็นจำนวนชั่วโมง OT  จำนวนเงินคิดตามตัวคูณของแต่ละเวร และไม่รวมรายการปรับปรุงย้อนหลัง', { size: 8, align: 'left' });
    pdf.signatures(['ผู้จัดทำ', 'หัวหน้าหอผู้ป่วย', 'หัวหน้าพยาบาล', 'เจ้าหน้าที่การเงิน'].map((position) => ({ position })));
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
