/**
 * แปลงระหว่าง "เวลาท้องถิ่นของโรงพยาบาล" (Hospital.timezone) กับ UTC ที่เก็บในฐานข้อมูล
 * container/serverless รันที่ UTC เสมอ จึงห้ามพึ่ง timezone ของเครื่อง
 */
export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;

function offsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** "YYYY-MM-DD" + นาทีนับจากเที่ยงคืน (เกิน 1440 ได้ = วันถัดไป) -> UTC */
export function zonedToUtc(dateKey: string, minutes: number, timeZone: string): Date {
  const wall = Date.parse(`${dateKey}T00:00:00.000Z`) + minutes * MINUTE_MS;
  const guess = new Date(wall - offsetMs(new Date(wall), timeZone));
  return new Date(wall - offsetMs(guess, timeZone));
}

/** UTC -> "YYYY-MM-DD" ตามเวลาท้องถิ่น */
export function zonedDateKey(instant: Date, timeZone: string): string {
  return new Date(instant.getTime() + offsetMs(instant, timeZone)).toISOString().slice(0, 10);
}

export function dateFromKey(dateKey: string): Date {
  return new Date(`${dateKey}T00:00:00.000Z`);
}

export function shiftDateKey(dateKey: string, days: number): string {
  return new Date(Date.parse(`${dateKey}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function monthRange(year: number, month: number) {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  return { first, next, inMonth: (key: string) => key >= first && key < next };
}

/** UTC -> เวลาท้องถิ่นแบบไม่มี offset "YYYY-MM-DDTHH:MM:SS" (services/ai ใช้รูปแบบนี้) */
export function zonedWallTime(instant: Date, timeZone: string): string {
  return new Date(instant.getTime() + offsetMs(instant, timeZone)).toISOString().slice(0, 19);
}

export const dateKeyOf = (d: Date) => d.toISOString().slice(0, 10);

export function monthsBetween(fromKey: string, toKey: string): Array<{ year: number; month: number }> {
  const out: Array<{ year: number; month: number }> = [];
  let [year, month] = fromKey.split('-').map(Number);
  while (`${year}-${String(month).padStart(2, '0')}` <= toKey.slice(0, 7)) {
    out.push({ year, month });
    month += 1;
    if (month > 12) [year, month] = [year + 1, 1];
  }
  return out;
}

const THAI_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
/** "2027-01-05" → "5 ม.ค." สำหรับข้อความที่ผู้ใช้อ่าน */
export const thaiDay = (dateKey: string) => `${Number(dateKey.slice(8, 10))} ${THAI_MONTHS_SHORT[Number(dateKey.slice(5, 7)) - 1]}`;
