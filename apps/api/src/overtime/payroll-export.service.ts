import { positionLabel } from '../common/utils/position-level.util';
import { BadRequestException, Injectable } from '@nestjs/common';
import { Workbook, Worksheet } from 'exceljs';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';

interface PayrollRow {
  employeeCode: string;
  fullName: string;
  positionLevel: string;
  wardName: string;
  otHours: number;
  otAmount: number;
  adjustmentHours: number;
  adjustmentAmount: number;
  netHours: number;
  netAmount: number;
}

/** รูปแบบมาตรฐานชั่วคราว — แก้ลำดับ/ชื่อคอลัมน์ที่นี่ที่เดียวเมื่อได้รูปแบบจริงจากฝ่ายการเงิน */
export const PAYROLL_COLUMNS: Array<{ key: keyof PayrollRow; csv: string; title: string; money?: boolean }> = [
  { key: 'employeeCode', csv: 'employee_code', title: 'รหัสพนักงาน' },
  { key: 'fullName', csv: 'full_name', title: 'ชื่อ-สกุล' },
  { key: 'positionLevel', csv: 'position', title: 'ตำแหน่ง' },
  { key: 'wardName', csv: 'ward', title: 'หอผู้ป่วย' },
  { key: 'otHours', csv: 'ot_hours', title: 'OT (ชม.)', money: true },
  { key: 'otAmount', csv: 'ot_amount', title: 'ค่า OT (บาท)', money: true },
  { key: 'adjustmentHours', csv: 'adjustment_hours', title: 'ปรับปรุง (ชม.)', money: true },
  { key: 'adjustmentAmount', csv: 'adjustment_amount', title: 'ปรับปรุง (บาท)', money: true },
  { key: 'netHours', csv: 'net_hours', title: 'สุทธิ (ชม.)', money: true },
  { key: 'netAmount', csv: 'net_amount', title: 'สุทธิ (บาท)', money: true },
];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** กันสูตรแฝงในข้อความเมื่อเปิดด้วย Excel และครอบคำพูดตามมาตรฐาน CSV */
export function csvCell(value: string | number): string {
  if (typeof value === 'number') return value.toFixed(2);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** FR-R03 / INT-02 (ผ่านไฟล์): ส่งออกได้เฉพาะรอบที่ปิดแล้ว ตัวเลขในไฟล์จึงไม่เปลี่ยนอีก */
@Injectable()
export class PayrollExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  async export(p: { month: number; year: number }, format: 'xlsx' | 'csv', actor: CurrentUserPayload) {
    const period = await this.prisma.overtimePeriod.findUnique({
      where: { hospitalId_year_month: { hospitalId: actor.hospitalId, month: p.month, year: p.year } },
      include: {
        records: { include: { user: true, ward: true } },
        adjustments: { include: { user: { include: { primaryWard: true } } }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (period?.status !== 'CLOSED') throw new BadRequestException('ต้องปิดรอบก่อนจึงส่งออกไฟล์ให้ Payroll ได้');

    const rows = new Map<string, PayrollRow>();
    for (const r of period.records) {
      rows.set(r.userId, {
        employeeCode: r.user.employeeCode,
        fullName: r.user.fullName,
        positionLevel: positionLabel(r.positionLevel),
        wardName: r.ward?.name ?? '',
        otHours: Number(r.otHours),
        otAmount: Number(r.otAmount),
        adjustmentHours: 0,
        adjustmentAmount: 0,
        netHours: 0,
        netAmount: 0,
      });
    }
    for (const a of period.adjustments) {
      const row = rows.get(a.userId) ?? {
        employeeCode: a.user.employeeCode,
        fullName: a.user.fullName,
        positionLevel: positionLabel(a.user.positionLevel),
        wardName: a.user.primaryWard?.name ?? '',
        otHours: 0,
        otAmount: 0,
        adjustmentHours: 0,
        adjustmentAmount: 0,
        netHours: 0,
        netAmount: 0,
      };
      row.adjustmentHours += Number(a.hoursDelta);
      row.adjustmentAmount += Number(a.amountDelta);
      rows.set(a.userId, row);
    }
    const people = [...rows.values()]
      .map((r) => ({
        ...r,
        adjustmentHours: round2(r.adjustmentHours),
        adjustmentAmount: round2(r.adjustmentAmount),
        netHours: round2(r.otHours + r.adjustmentHours),
        netAmount: round2(r.otAmount + r.adjustmentAmount),
      }))
      .sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));

    const buffer =
      format === 'csv'
        ? this.toCsv(people)
        : await this.toXlsx(people, period.adjustments.map((a) => [
            a.user.employeeCode,
            a.user.fullName,
            `${String(a.originalMonth).padStart(2, '0')}/${a.originalYear}`,
            Number(a.hoursDelta),
            Number(a.amountDelta),
            a.reason,
          ]));

    await this.prisma.overtimePeriod.update({ where: { id: period.id }, data: { lastExportedAt: new Date() } });
    await this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'EXPORT',
      entityType: 'OvertimePeriod',
      entityId: period.id,
      afterJson: { format, people: people.length, netAmount: round2(people.reduce((s, r) => s + r.netAmount, 0)) },
    });
    return { buffer, fileName: `payroll-ot-${p.year}-${String(p.month).padStart(2, '0')}.${format}` };
  }

  private toCsv(people: PayrollRow[]): Buffer {
    const lines = [
      PAYROLL_COLUMNS.map((c) => c.csv).join(','),
      ...people.map((r) => PAYROLL_COLUMNS.map((c) => csvCell(r[c.key])).join(',')),
    ];
    return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8'); // BOM ให้ Excel อ่านไทยถูก
  }

  private async toXlsx(people: PayrollRow[], adjustments: Array<Array<string | number>>): Promise<Buffer> {
    const workbook = new Workbook();
    const finish = (sheet: Worksheet, moneyColumns: number[]) => {
      sheet.getRow(1).font = { bold: true };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
      sheet.columns.forEach((c, i) => {
        c.width = i === 1 ? 28 : 16;
        if (moneyColumns.includes(i)) c.numFmt = '#,##0.00';
      });
    };

    const person = workbook.addWorksheet('รายบุคคล');
    person.addRow(PAYROLL_COLUMNS.map((c) => c.title));
    for (const r of people) person.addRow(PAYROLL_COLUMNS.map((c) => r[c.key]));
    finish(person, PAYROLL_COLUMNS.flatMap((c, i) => (c.money ? [i] : [])));

    const wards = new Map<string, number[]>();
    for (const r of people) {
      const w = wards.get(r.wardName) ?? [0, 0, 0, 0, 0];
      [1, r.otHours, r.otAmount, r.adjustmentAmount, r.netAmount].forEach((v, i) => (w[i] = round2(w[i] + v)));
      wards.set(r.wardName, w);
    }
    const summary = workbook.addWorksheet('รายหอผู้ป่วย');
    summary.addRow(['หอผู้ป่วย', 'จำนวนคน', 'OT (ชม.)', 'ค่า OT (บาท)', 'ปรับปรุง (บาท)', 'สุทธิ (บาท)']);
    for (const [name, values] of [...wards].sort((a, b) => a[0].localeCompare(b[0], 'th'))) {
      summary.addRow([name || 'ไม่ระบุ', ...values]);
    }
    finish(summary, [2, 3, 4, 5]);

    if (adjustments.length > 0) {
      const sheet = workbook.addWorksheet('รายการปรับปรุง');
      sheet.addRow(['รหัสพนักงาน', 'ชื่อ-สกุล', 'รอบเดิม', 'ชั่วโมง', 'บาท', 'เหตุผล']);
      adjustments.forEach((a) => sheet.addRow(a));
      finish(sheet, [3, 4]);
    }
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
