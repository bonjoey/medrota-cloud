import {
  Cell,
  isBlank,
  normalizeCell,
  parseDateCell,
  parseTimeCell,
  readTableFile,
  TableFileError,
} from '../common/utils/table-file.util';
import { shiftDateKey, zonedDateKey, zonedToUtc } from '../common/utils/zoned-time.util';

/**
 * INT-01 / RK-03: อ่านไฟล์ลงเวลา (.csv / .xlsx) เป็นรายการเข้า-ออกมาตรฐาน
 *
 * รองรับ 3 รูปแบบ ตรวจจากหัวคอลัมน์ (ไทยหรืออังกฤษก็ได้):
 *   1) รหัสพนักงาน | เข้างาน (วันที่+เวลา) | ออกงาน (วันที่+เวลา)
 *   2) รหัสพนักงาน | วันที่ | เวลาเข้า | เวลาออก   — เวลาออกน้อยกว่าเวลาเข้า = ออกวันถัดไป
 *   3) รหัสพนักงาน | วันเวลา | ประเภท (IN/OUT)     — บันทึกการสแกนทีละครั้ง
 *
 * BP-04 EX-1: ข้อมูลไม่ครบคู่จะติด flag ให้ Admin จัดการ ไม่เดาเวลาแทนเด็ดขาด
 */
export const MAX_SHIFT_HOURS = 20;

export type QualityFlag = 'INCOMPLETE_PAIR' | 'INVALID_DURATION';

export interface ParsedAttendance {
  row: number;
  employeeCode: string;
  workDate: string;
  clockIn: Date | null;
  clockOut: Date | null;
  flag: QualityFlag | null;
}

export interface RowError {
  row: number;
  employeeCode: string;
  message: string;
}

export interface ParseResult {
  totalRows: number;
  records: ParsedAttendance[];
  errors: RowError[];
}

const HEADERS = {
  code: ['employeecode', 'employeeid', 'empcode', 'empid', 'staffid', 'รหัสพนักงาน', 'รหัสบุคลากร', 'รหัส'],
  clockIn: ['clockin', 'checkin', 'in', 'timein', 'เข้างาน', 'เวลาเข้า', 'เวลาเข้างาน', 'วันเวลาเข้า', 'เข้า'],
  clockOut: ['clockout', 'checkout', 'out', 'timeout', 'ออกงาน', 'เวลาออก', 'เวลาออกงาน', 'วันเวลาออก', 'ออก'],
  date: ['date', 'workdate', 'วันที่', 'วันที่ทำงาน'],
  timestamp: ['datetime', 'timestamp', 'punchtime', 'scantime', 'วันเวลา', 'เวลาสแกน', 'วันเวลาสแกน'],
  direction: ['type', 'direction', 'inout', 'status', 'ประเภท', 'เข้าออก', 'สถานะ'],
} as const;

const IN_WORDS = ['in', 'i', 'clockin', 'checkin', 'เข้า', 'เข้างาน'];
const OUT_WORDS = ['out', 'o', 'clockout', 'checkout', 'ออก', 'ออกงาน'];

function parseDateTime(v: Cell, timeZone: string): Date | null {
  if (v instanceof Date) {
    return zonedToUtc(v.toISOString().slice(0, 10), v.getUTCHours() * 60 + v.getUTCMinutes(), timeZone);
  }
  const s = String(v ?? '').trim();
  const split = s.search(/[T\s]/);
  if (split < 0) return null;
  const date = parseDateCell(s.slice(0, split));
  const time = parseTimeCell(s.slice(split + 1).trim());
  return date && time !== null ? zonedToUtc(date, time, timeZone) : null;
}

export function qualityFlag(clockIn: Date | null, clockOut: Date | null): QualityFlag | null {
  if (!clockIn || !clockOut) return 'INCOMPLETE_PAIR';
  const hours = (clockOut.getTime() - clockIn.getTime()) / 3_600_000;
  return hours <= 0 || hours > MAX_SHIFT_HOURS ? 'INVALID_DURATION' : null;
}

export async function parseAttendanceFile(fileName: string, buffer: Buffer, timeZone: string): Promise<ParseResult> {
  const { columns: col, rows: data } = await readTableFile(fileName, buffer, HEADERS, 'code', 'รหัสพนักงาน');
  const paired = col.clockIn >= 0 && col.clockOut >= 0;
  if (!paired && !(col.timestamp >= 0 && col.direction >= 0)) {
    throw new TableFileError(
      'หัวคอลัมน์ไม่ครบ ต้องมี "เวลาเข้า" กับ "เวลาออก" หรือ "วันเวลา" กับ "ประเภท" (IN/OUT)',
    );
  }

  const errors: RowError[] = [];
  const records: ParsedAttendance[] = [];
  const push = (row: number, employeeCode: string, clockIn: Date | null, clockOut: Date | null) =>
    records.push({
      row,
      employeeCode,
      clockIn,
      clockOut,
      workDate: zonedDateKey((clockIn ?? clockOut)!, timeZone),
      flag: qualityFlag(clockIn, clockOut),
    });
  const punches: Array<{ row: number; employeeCode: string; at: Date; isIn: boolean }> = [];

  for (const { row, cells } of data) {
    const employeeCode = String(cells[col.code] ?? '').trim();
    const fail = (message: string) => errors.push({ row, employeeCode, message });
    if (!employeeCode) {
      fail('ไม่มีรหัสพนักงาน');
      continue;
    }

    if (!paired) {
      const at = parseDateTime(cells[col.timestamp] ?? null, timeZone);
      const word = normalizeCell(cells[col.direction] ?? null);
      if (!at) fail('อ่านวันเวลาไม่ได้ (ใช้ วัน/เดือน/ปี ชั่วโมง:นาที)');
      else if (!IN_WORDS.includes(word) && !OUT_WORDS.includes(word)) fail('ประเภทต้องเป็น IN หรือ OUT');
      else punches.push({ row, employeeCode, at, isIn: IN_WORDS.includes(word) });
      continue;
    }

    const rawIn = cells[col.clockIn] ?? null;
    const rawOut = cells[col.clockOut] ?? null;
    if (isBlank(rawIn) && isBlank(rawOut)) {
      fail('ไม่มีทั้งเวลาเข้าและเวลาออก');
      continue;
    }

    if (col.date >= 0) {
      const date = parseDateCell(cells[col.date] ?? null);
      const inMin = isBlank(rawIn) ? null : parseTimeCell(rawIn);
      const outMin = isBlank(rawOut) ? null : parseTimeCell(rawOut);
      if (!date) fail('อ่านวันที่ไม่ได้ (ใช้ วัน/เดือน/ปี หรือ ปี-เดือน-วัน)');
      else if ((!isBlank(rawIn) && inMin === null) || (!isBlank(rawOut) && outMin === null)) {
        fail('อ่านเวลาไม่ได้ (ใช้ ชั่วโมง:นาที)');
      } else {
        const outKey = inMin !== null && outMin !== null && outMin <= inMin ? shiftDateKey(date, 1) : date;
        push(
          row,
          employeeCode,
          inMin === null ? null : zonedToUtc(date, inMin, timeZone),
          outMin === null ? null : zonedToUtc(outKey, outMin, timeZone),
        );
      }
      continue;
    }

    const clockIn = isBlank(rawIn) ? null : parseDateTime(rawIn, timeZone);
    const clockOut = isBlank(rawOut) ? null : parseDateTime(rawOut, timeZone);
    if ((!isBlank(rawIn) && !clockIn) || (!isBlank(rawOut) && !clockOut)) {
      fail('อ่านวันเวลาไม่ได้ ต้องมีทั้งวันที่และเวลา หรือเพิ่มคอลัมน์ "วันที่"');
    } else push(row, employeeCode, clockIn, clockOut);
  }

  // รูปแบบที่ 3: จับคู่ IN กับ OUT ที่ตามมาทันทีของคนเดียวกัน ที่เหลือถือว่าไม่ครบคู่
  const byEmployee = new Map<string, typeof punches>();
  for (const p of punches) byEmployee.set(p.employeeCode, [...(byEmployee.get(p.employeeCode) ?? []), p]);
  for (const list of byEmployee.values()) {
    list.sort((a, b) => a.at.getTime() - b.at.getTime() || Number(b.isIn) - Number(a.isIn));
    for (let i = 0; i < list.length; i += 1) {
      const p = list[i];
      const next = list[i + 1];
      if (p.isIn && next && !next.isIn && qualityFlag(p.at, next.at) === null) {
        push(p.row, p.employeeCode, p.at, next.at);
        i += 1;
      } else push(p.row, p.employeeCode, p.isIn ? p.at : null, p.isIn ? null : p.at);
    }
  }

  return { totalRows: data.length, records, errors };
}
