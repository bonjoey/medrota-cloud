import { isBlank, normalizeCell, parseDateCell, readTableFile, TableFileError } from '../common/utils/table-file.util';

/**
 * INT-06 (ผ่านไฟล์): หอผู้ป่วย | วันที่ | ผู้ป่วยเฉลี่ย | นัดรับผู้ป่วย (ไม่บังคับ) | แหล่งข้อมูล (ไม่บังคับ)
 * แถววันล่วงหน้าเว้น "ผู้ป่วยเฉลี่ย" ได้ถ้ามียอดนัด
 */
const HEADERS = {
  ward: ['ward', 'wardname', 'หอผู้ป่วย', 'ชื่อหอผู้ป่วย', 'หน่วยงาน'],
  date: ['date', 'censusdate', 'วันที่'],
  adc: ['adc', 'census', 'averagedailycensus', 'patients', 'ผู้ป่วยเฉลี่ย', 'จำนวนผู้ป่วย', 'ผู้ป่วยคงพยาบาล'],
  planned: ['plannedadmissions', 'booked', 'นัดรับผู้ป่วย', 'นัดล่วงหน้า', 'ยอดนัด'],
  source: ['source', 'แหล่งข้อมูล'],
} as const;

export interface CensusRow {
  row: number;
  wardName: string;
  date: string;
  adc: number | null;
  plannedAdmissions: number | null;
  isDemo: boolean;
}

export interface CensusError {
  row: number;
  wardName: string;
  message: string;
}

export async function parseCensusFile(fileName: string, buffer: Buffer) {
  const { columns: col, rows } = await readTableFile(fileName, buffer, HEADERS, 'ward', 'หอผู้ป่วย');
  if (col.date < 0 || col.adc < 0) throw new TableFileError('ต้องมีคอลัมน์ "วันที่" และ "ผู้ป่วยเฉลี่ย" (ADC)');

  const errors: CensusError[] = [];
  const records: CensusRow[] = [];
  const seen = new Set<string>();
  const number = (v: unknown) => {
    const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) && n >= 0 && n < 100_000 ? n : NaN;
  };
  for (const { row, cells } of rows) {
    const wardName = String(cells[col.ward] ?? '').trim();
    const fail = (message: string) => errors.push({ row, wardName, message });
    const date = parseDateCell(cells[col.date] ?? null);
    const rawPlanned = col.planned >= 0 ? cells[col.planned] : null;
    const adc = isBlank(cells[col.adc]) ? null : number(cells[col.adc]);
    const planned = isBlank(rawPlanned) ? null : number(rawPlanned);
    if (!wardName) fail('ไม่มีชื่อหอผู้ป่วย');
    else if (!date) fail('อ่านวันที่ไม่ได้ (ใช้ วัน/เดือน/ปี หรือ ปี-เดือน-วัน)');
    else if (Number.isNaN(adc)) fail('ผู้ป่วยเฉลี่ยต้องเป็นตัวเลขตั้งแต่ 0');
    else if (Number.isNaN(planned) || (planned !== null && !Number.isInteger(planned))) fail('ยอดนัดต้องเป็นจำนวนเต็ม');
    else if (adc === null && planned === null) fail('ไม่มีทั้งผู้ป่วยเฉลี่ยและยอดนัด');
    else if (seen.has(`${wardName}|${date}`)) fail('หอผู้ป่วยและวันที่ซ้ำกันในไฟล์');
    else {
      seen.add(`${wardName}|${date}`);
      const source = col.source >= 0 ? normalizeCell(cells[col.source] ?? null) : '';
      records.push({ row, wardName, date, adc, plannedAdmissions: planned, isDemo: /demo|จำลอง/.test(source) });
    }
  }
  return { totalRows: rows.length, records, errors };
}
