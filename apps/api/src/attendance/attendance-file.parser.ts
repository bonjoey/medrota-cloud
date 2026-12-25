import { Workbook } from 'exceljs';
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
export const MAX_ROWS = 20_000;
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

/** ไฟล์ใช้ไม่ได้ทั้งไฟล์ (ต่างจาก RowError ที่ผิดเฉพาะบางแถว) */
export class AttendanceFileError extends Error {}

type Cell = string | number | boolean | Date | null;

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

const normalize = (v: Cell) =>
  String(v ?? '')
    .toLowerCase()
    .replace(/[\s_\-./()]/g, '');

export function parseCsv(text: string): string[][] {
  const firstLine = text.slice(0, text.search(/[\r\n]|$/));
  const delimiter = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delimiter) {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (c !== '\r') cell += c;
  }
  if (quoted) throw new AttendanceFileError('ไฟล์ CSV ปิดเครื่องหมายคำพูดไม่ครบ');
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows;
}

/** Excel ภาษาไทยมักบันทึก CSV เป็น windows-874 — ลอง UTF-8 แบบเข้มงวดก่อน */
function decodeText(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-874').decode(buffer);
  }
}

async function readXlsx(buffer: Buffer): Promise<Cell[][]> {
  const workbook = new Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } catch {
    throw new AttendanceFileError('เปิดไฟล์ Excel ไม่ได้ กรุณาบันทึกเป็น .xlsx หรือ .csv แล้วลองใหม่');
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new AttendanceFileError('ไฟล์ Excel ไม่มีแผ่นงาน');
  if (sheet.rowCount > MAX_ROWS + 100) throw new AttendanceFileError(`ไฟล์ยาวเกิน ${MAX_ROWS} แถว กรุณาแบ่งไฟล์`);
  const rows: Cell[][] = [];
  for (let r = 1; r <= sheet.rowCount; r += 1) {
    const out: Cell[] = [];
    const row = sheet.getRow(r);
    for (let c = 1; c <= Math.min(sheet.columnCount, 50); c += 1) {
      const v = row.getCell(c).value as unknown;
      if (v === null || v === undefined) out.push(null);
      else if (v instanceof Date || typeof v !== 'object') out.push(v as Cell);
      else if ('result' in v) out.push((v as { result: Cell }).result ?? null);
      else out.push(row.getCell(c).text);
    }
    rows.push(out);
  }
  return rows;
}

interface WallDate {
  key: string;
}

function parseDate(v: Cell): WallDate | null {
  // exceljs คืน Date ที่ field UTC = ตัวเลขที่เห็นในช่อง
  if (v instanceof Date) return { key: v.toISOString().slice(0, 10) };
  const s = String(v ?? '').trim();
  let y: number;
  let m: number;
  let d: number;
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (match) [y, m, d] = match.slice(1).map(Number);
  else {
    match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s); // วัน/เดือน/ปี เท่านั้น
    if (!match) return null;
    [d, m, y] = match.slice(1).map(Number);
  }
  if (y > 2400) y -= 543;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 2000 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return { key: date.toISOString().slice(0, 10) };
}

function parseTime(v: Cell): number | null {
  if (v instanceof Date) return v.getUTCHours() * 60 + v.getUTCMinutes();
  // ช่องเวลาใน Excel ที่ไม่ได้ตั้งรูปแบบ = เศษส่วนของวัน
  if (typeof v === 'number') return v >= 0 && v < 1 ? Math.round(v * 1440) % 1440 : null;
  const match = /^(\d{1,2})[:.](\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*น\.?)?$/.exec(String(v ?? '').trim());
  if (!match) return null;
  const [h, m, s] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return h < 24 && m < 60 && s < 60 ? h * 60 + m : null;
}

function parseDateTime(v: Cell, timeZone: string): Date | null {
  if (v instanceof Date) {
    return zonedToUtc(v.toISOString().slice(0, 10), v.getUTCHours() * 60 + v.getUTCMinutes(), timeZone);
  }
  const s = String(v ?? '').trim();
  const split = s.search(/[T\s]/);
  if (split < 0) return null;
  const date = parseDate(s.slice(0, split));
  const time = parseTime(s.slice(split + 1).trim());
  return date && time !== null ? zonedToUtc(date.key, time, timeZone) : null;
}

const isBlank = (v: Cell | undefined) => v === null || v === undefined || String(v).trim() === '';

export function qualityFlag(clockIn: Date | null, clockOut: Date | null): QualityFlag | null {
  if (!clockIn || !clockOut) return 'INCOMPLETE_PAIR';
  const hours = (clockOut.getTime() - clockIn.getTime()) / 3_600_000;
  return hours <= 0 || hours > MAX_SHIFT_HOURS ? 'INVALID_DURATION' : null;
}

export async function parseAttendanceFile(fileName: string, buffer: Buffer, timeZone: string): Promise<ParseResult> {
  const ext = fileName.toLowerCase().split('.').pop();
  let table: Cell[][];
  if (ext === 'csv' || ext === 'txt') table = parseCsv(decodeText(buffer));
  else if (ext === 'xlsx') table = await readXlsx(buffer);
  else throw new AttendanceFileError('รองรับเฉพาะไฟล์ .csv และ .xlsx (ถ้าเป็น .xls ให้บันทึกใหม่เป็น .xlsx)');

  const find = (row: Cell[], names: readonly string[]) => row.findIndex((c) => names.includes(normalize(c)));
  // ไฟล์จากเครื่องลงเวลามักมีหัวรายงานอยู่ก่อนหัวตาราง
  const headerIndex = table.slice(0, 20).findIndex((r) => find(r, HEADERS.code) >= 0);
  if (headerIndex < 0) throw new AttendanceFileError('ไม่พบคอลัมน์ "รหัสพนักงาน" (employee_code) ใน 20 แถวแรก');
  const header = table[headerIndex];
  const col = {
    code: find(header, HEADERS.code),
    clockIn: find(header, HEADERS.clockIn),
    clockOut: find(header, HEADERS.clockOut),
    date: find(header, HEADERS.date),
    timestamp: find(header, HEADERS.timestamp),
    direction: find(header, HEADERS.direction),
  };
  const paired = col.clockIn >= 0 && col.clockOut >= 0;
  if (!paired && !(col.timestamp >= 0 && col.direction >= 0)) {
    throw new AttendanceFileError(
      'หัวคอลัมน์ไม่ครบ ต้องมี "เวลาเข้า" กับ "เวลาออก" หรือ "วันเวลา" กับ "ประเภท" (IN/OUT)',
    );
  }

  const data = table
    .slice(headerIndex + 1)
    .map((cells, i) => ({ row: headerIndex + 2 + i, cells }))
    .filter(({ cells }) => cells.some((c) => !isBlank(c)));
  if (data.length === 0) throw new AttendanceFileError('ไฟล์ไม่มีข้อมูลใต้หัวตาราง');
  if (data.length > MAX_ROWS) throw new AttendanceFileError(`ไฟล์ยาวเกิน ${MAX_ROWS} แถว กรุณาแบ่งไฟล์`);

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
      const word = normalize(cells[col.direction] ?? null);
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
      const date = parseDate(cells[col.date] ?? null);
      const inMin = isBlank(rawIn) ? null : parseTime(rawIn);
      const outMin = isBlank(rawOut) ? null : parseTime(rawOut);
      if (!date) fail('อ่านวันที่ไม่ได้ (ใช้ วัน/เดือน/ปี หรือ ปี-เดือน-วัน)');
      else if ((!isBlank(rawIn) && inMin === null) || (!isBlank(rawOut) && outMin === null)) {
        fail('อ่านเวลาไม่ได้ (ใช้ ชั่วโมง:นาที)');
      } else {
        const outKey = inMin !== null && outMin !== null && outMin <= inMin ? shiftDateKey(date.key, 1) : date.key;
        push(
          row,
          employeeCode,
          inMin === null ? null : zonedToUtc(date.key, inMin, timeZone),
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
