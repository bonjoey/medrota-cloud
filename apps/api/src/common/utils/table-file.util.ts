import { Workbook } from 'exceljs';

/** อ่านไฟล์ตาราง .csv/.xlsx ที่ผู้ใช้อัปโหลด ใช้ร่วมกันระหว่างไฟล์ลงเวลา (INT-01) และไฟล์ HIS (INT-06) */
export const MAX_ROWS = 20_000;

/** ไฟล์ใช้ไม่ได้ทั้งไฟล์ (ต่างจาก RowError ที่ผิดเฉพาะบางแถว) */
export class TableFileError extends Error {}

export type Cell = string | number | boolean | Date | null;

export const normalizeCell = (v: Cell) =>
  String(v ?? '')
    .toLowerCase()
    .replace(/[\s_\-./()]/g, '');

export const isBlank = (v: Cell | undefined) => v === null || v === undefined || String(v).trim() === '';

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
  if (quoted) throw new TableFileError('ไฟล์ CSV ปิดเครื่องหมายคำพูดไม่ครบ');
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
    throw new TableFileError('เปิดไฟล์ Excel ไม่ได้ กรุณาบันทึกเป็น .xlsx หรือ .csv แล้วลองใหม่');
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new TableFileError('ไฟล์ Excel ไม่มีแผ่นงาน');
  if (sheet.rowCount > MAX_ROWS + 100) throw new TableFileError(`ไฟล์ยาวเกิน ${MAX_ROWS} แถว กรุณาแบ่งไฟล์`);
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

/** รับ ปี-เดือน-วัน หรือ วัน/เดือน/ปี (พ.ศ. หรือ ค.ศ.) คืน "YYYY-MM-DD" */
export function parseDateCell(v: Cell): string | null {
  // exceljs คืน Date ที่ field UTC = ตัวเลขที่เห็นในช่อง
  if (v instanceof Date) return v.toISOString().slice(0, 10);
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
  return date.toISOString().slice(0, 10);
}

export function parseTimeCell(v: Cell): number | null {
  if (v instanceof Date) return v.getUTCHours() * 60 + v.getUTCMinutes();
  // ช่องเวลาใน Excel ที่ไม่ได้ตั้งรูปแบบ = เศษส่วนของวัน
  if (typeof v === 'number') return v >= 0 && v < 1 ? Math.round(v * 1440) % 1440 : null;
  const match = /^(\d{1,2})[:.](\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*น\.?)?$/.exec(String(v ?? '').trim());
  if (!match) return null;
  const [h, m, s] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return h < 24 && m < 60 && s < 60 ? h * 60 + m : null;
}

export interface TableFile<K extends string> {
  /** ตำแหน่งคอลัมน์ที่พบ, -1 = ไม่มี */
  columns: Record<K, number>;
  rows: Array<{ row: number; cells: Cell[] }>;
}

/** หาแถวหัวตารางจากคอลัมน์หลัก (ไฟล์จากระบบอื่นมักมีหัวรายงานอยู่ก่อน) แล้วคืนเฉพาะแถวที่มีข้อมูล */
export async function readTableFile<K extends string>(
  fileName: string,
  buffer: Buffer,
  headers: Record<K, readonly string[]>,
  key: NoInfer<K>,
  keyLabel: string,
): Promise<TableFile<K>> {
  const ext = fileName.toLowerCase().split('.').pop();
  let table: Cell[][];
  if (ext === 'csv' || ext === 'txt') table = parseCsv(decodeText(buffer));
  else if (ext === 'xlsx') table = await readXlsx(buffer);
  else throw new TableFileError('รองรับเฉพาะไฟล์ .csv และ .xlsx (ถ้าเป็น .xls ให้บันทึกใหม่เป็น .xlsx)');

  const find = (row: Cell[], names: readonly string[]) => row.findIndex((c) => names.includes(normalizeCell(c)));
  const headerIndex = table.slice(0, 20).findIndex((r) => find(r, headers[key]) >= 0);
  if (headerIndex < 0) throw new TableFileError(`ไม่พบคอลัมน์ "${keyLabel}" ใน 20 แถวแรก`);
  const columns = Object.fromEntries(
    Object.entries(headers).map(([k, names]) => [k, find(table[headerIndex], names as readonly string[])]),
  ) as Record<K, number>;

  const rows = table
    .slice(headerIndex + 1)
    .map((cells, i) => ({ row: headerIndex + 2 + i, cells }))
    .filter(({ cells }) => cells.some((c) => !isBlank(c)));
  if (rows.length === 0) throw new TableFileError('ไฟล์ไม่มีข้อมูลใต้หัวตาราง');
  if (rows.length > MAX_ROWS) throw new TableFileError(`ไฟล์ยาวเกิน ${MAX_ROWS} แถว กรุณาแบ่งไฟล์`);
  return { columns, rows };
}

/** multer อ่านชื่อไฟล์เป็น latin1 ทำให้ชื่อภาษาไทยเพี้ยน */
export function decodeFileName(name: string): string {
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return (decoded.includes('\uFFFD') ? name : decoded).slice(0, 255);
}
