/**
 * ตัวสร้างข้อมูลจำลอง (ไม่แตะฐานข้อมูล) — ใช้สาธิตและทดสอบเท่านั้น
 *
 * จำนวนผู้ป่วยมาจากสูตร: ฐาน × วันในสัปดาห์ × ฤดูกาล × วันหยุด × แนวโน้ม + ความผันผวนสุ่ม
 * ความแม่นยำที่โมเดลทำได้กับข้อมูลชุดนี้จึงไม่ใช่หลักฐานว่าจะแม่นกับโรงพยาบาลจริง
 */
import { THAI_HOLIDAYS } from '../src/holidays/thai-holidays';

const DAY = 86_400_000;
export const keyOf = (t: number) => new Date(t).toISOString().slice(0, 10);

export interface WardProfile {
  name: string;
  prefix: string;
  base: number;
  beds: number;
  weekend: number;
  winterRain: number;
  holiday: number;
  noise: number;
  planned: number;
  staff: { RN: number; PN: number; NA: number };
  ratio: Record<string, number>;
  mix: [number, number, number];
  planLevel: 'P50' | 'P90';
}

/** จำนวนคนรวมของเดิมจาก seed-test-data แล้ว */
export const WARDS: WardProfile[] = [
  { name: 'หอผู้ป่วยอายุรกรรม 1', prefix: 'MED1', base: 23, beds: 30, weekend: 0.94, winterRain: 0.13, holiday: 0.95, noise: 1.3, planned: 0, staff: { RN: 11, PN: 5, NA: 3 }, ratio: { MORNING: 5, AFTERNOON: 6, NIGHT: 8 }, mix: [60, 25, 15], planLevel: 'P50' },
  { name: 'หอผู้ป่วยอายุรกรรม 2', prefix: 'MED2', base: 21, beds: 28, weekend: 0.95, winterRain: 0.15, holiday: 0.96, noise: 1.3, planned: 0, staff: { RN: 11, PN: 5, NA: 3 }, ratio: { MORNING: 5, AFTERNOON: 6, NIGHT: 8 }, mix: [60, 25, 15], planLevel: 'P50' },
  { name: 'หอผู้ป่วยศัลยกรรม', prefix: 'SURG', base: 20, beds: 28, weekend: 0.78, winterRain: -0.04, holiday: 0.7, noise: 1.2, planned: 5, staff: { RN: 11, PN: 5, NA: 3 }, ratio: { MORNING: 5, AFTERNOON: 6, NIGHT: 8 }, mix: [60, 25, 15], planLevel: 'P50' },
  { name: 'หอผู้ป่วยวิกฤต (ICU)', prefix: 'ICU', base: 6.4, beds: 8, weekend: 0.97, winterRain: 0.08, holiday: 1.03, noise: 0.55, planned: 0, staff: { RN: 18, PN: 3, NA: 0 }, ratio: { MORNING: 2, AFTERNOON: 2, NIGHT: 2 }, mix: [90, 10, 0], planLevel: 'P90' },
  { name: 'ห้องฉุกเฉิน (ER)', prefix: 'ER', base: 13, beds: 16, weekend: 1.12, winterRain: 0.1, holiday: 1.3, noise: 1.3, planned: 0, staff: { RN: 13, PN: 4, NA: 3 }, ratio: { MORNING: 4, AFTERNOON: 4, NIGHT: 5 }, mix: [65, 20, 15], planLevel: 'P90' },
];

/** สุ่มแบบกำหนด seed ได้ เพื่อให้รันกี่ครั้งก็ได้ชุดเดิม */
export function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()) };
}

export interface CensusRow {
  wardName: string;
  date: string;
  adc: number | null;
  plannedAdmissions: number | null;
}

/** ย้อนหลัง `days` วันถึงเมื่อวาน และยอดนัดล่วงหน้า 60 วันของหอที่มีการนัด */
export function generateCensus(todayKey: string, days = 730): CensusRow[] {
  const holidays = new Set(THAI_HOLIDAYS.map((h) => h.date));
  const today = Date.parse(`${todayKey}T00:00:00Z`);
  const rows: CensusRow[] = [];
  WARDS.forEach((w, wi) => {
    const rnd = random(1000 + wi);
    let drift = 0;
    for (let i = -days; i < 60; i += 1) {
      const t = today + i * DAY;
      const date = keyOf(t);
      const d = new Date(t);
      const dow = d.getUTCDay();
      const dayOfYear = (t - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY;
      // ช่วงฝน (ก.ค.-ต.ค.) สูงสุดราวต้น ก.ย. ตามฤดูไข้หวัดใหญ่และไข้เลือดออก
      const season = 1 + w.winterRain * Math.cos((2 * Math.PI * (dayOfYear - 245)) / 365.25);
      const off = holidays.has(date);
      const calendar = off ? w.holiday : dow === 0 || dow === 6 ? w.weekend : 1;
      const planned = w.planned
        ? Math.max(0, Math.round((off || dow === 0 || dow === 6 ? 0.2 : 1.2) * w.planned + rnd.normal() * 1.1))
        : null;
      drift = drift * 0.85 + rnd.normal() * w.noise * 0.5;
      const trend = 1 + (0.03 * (i + days)) / 365;
      const adc = w.base * season * calendar * trend + drift + rnd.normal() * w.noise * 0.6 + (planned === null ? 0 : (planned - w.planned) * 0.45);
      if (i < 0) rows.push({ wardName: w.name, date, adc: Math.round(Math.min(w.beds * 1.15, Math.max(0.5, adc)) * 10) / 10, plannedAdmissions: planned });
      else if (planned !== null) rows.push({ wardName: w.name, date, adc: null, plannedAdmissions: planned });
    }
  });
  return rows;
}

const cell = (v: string | number | null) => (v === null ? '' : String(v));

export function censusCsv(rows: CensusRow[]): string {
  return `\uFEFF${['หอผู้ป่วย,วันที่,ผู้ป่วยเฉลี่ย,นัดรับผู้ป่วย,แหล่งข้อมูล', ...rows.map((r) => [r.wardName, r.date, cell(r.adc), cell(r.plannedAdmissions), 'ข้อมูลจำลอง'].join(','))].join('\r\n')}\r\n`;
}

export type ShiftCode = 'MORNING' | 'AFTERNOON' | 'NIGHT';
export interface Person {
  id: string;
  code: string;
  level: 'RN' | 'PN' | 'NA';
}

/**
 * ตารางหมุนเวรอย่างง่าย: เลือกคนที่ชั่วโมงน้อยสุดและพักครบก่อน ไม่ใช่ผลของ AI
 * `overload` คือคนที่จงใจให้เวรดึกติดกันและพักสั้น เพื่อให้เห็นการเตือนความเหนื่อยล้า
 */
export function generateRoster(people: Person[], dates: string[], need: Record<ShiftCode, Record<Person['level'], number>>, seed: number, overload: Set<string>) {
  const rnd = random(seed);
  const count = new Map(people.map((p) => [p.id, 0]));
  const nights = new Map(people.map((p) => [p.id, 0]));
  const history = new Map<string, Array<ShiftCode | null>>(people.map((p) => [p.id, []]));
  const out: Array<{ userId: string; date: string; code: ShiftCode }> = [];
  dates.forEach((date, i) => {
    const today = new Map<string, ShiftCode>();
    const pick = (code: ShiftCode, level: Person['level'], n: number) => {
      const free = people
        .filter((p) => p.level === level && !today.has(p.id))
        .filter((p) => {
          const h = history.get(p.id)!;
          const last = h[h.length - 1];
          if (overload.has(p.id)) return true;
          if (last === 'NIGHT' && code !== 'NIGHT') return false;
          if (last === 'AFTERNOON' && code === 'MORNING') return false;
          if (code === 'NIGHT' && h.slice(-2).filter((x) => x === 'NIGHT').length === 2) return false;
          return h.slice(-5).filter(Boolean).length < 5;
        })
        .map((p) => {
          const load = count.get(p.id)! * 2 + (code === 'NIGHT' ? nights.get(p.id)! * 3 : 0) + rnd.next();
          const forced = overload.has(p.id) && ((code === 'NIGHT' && i % 9 < 5) || (code !== 'NIGHT' && i % 9 > 5));
          return { p, load: forced ? -100 : load };
        })
        .sort((a, b) => a.load - b.load);
      for (const { p } of free.slice(0, n)) {
        today.set(p.id, code);
        count.set(p.id, count.get(p.id)! + 1);
        if (code === 'NIGHT') nights.set(p.id, nights.get(p.id)! + 1);
        out.push({ userId: p.id, date, code });
      }
    };
    for (const code of ['NIGHT', 'AFTERNOON', 'MORNING'] as ShiftCode[]) {
      for (const level of ['RN', 'PN', 'NA'] as const) pick(code, level, need[code][level]);
    }
    for (const p of people) history.get(p.id)!.push(today.get(p.id) ?? null);
  });
  return out;
}

const START: Record<ShiftCode, number> = { MORNING: 8, AFTERNOON: 16, NIGHT: 24 };
const wall = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

/** เวลาลงงานจากตาราง: ส่วนใหญ่ปกติ มี OT สาย ลืมสแกน และขาดงานปนตามสัดส่วนที่พบได้ */
export function generateAttendance(roster: Array<{ code: string; date: string; shift: ShiftCode }>, seed: number) {
  const rnd = random(seed);
  return roster.flatMap(({ code, date, shift }) => {
    const roll = rnd.next();
    if (roll < 0.012) return [];
    const start = Date.parse(`${date}T00:00:00Z`) + START[shift] * 3_600_000;
    const late = roll < 0.05 ? 20 + rnd.next() * 30 : -rnd.next() * 14;
    const extra = roll > 0.86 ? 60 + rnd.next() * 120 : rnd.next() * 14;
    const clockIn = wall(start + late * 60_000);
    const clockOut = wall(start + (8 * 60 + extra) * 60_000);
    return [{ code, clockIn, clockOut: roll > 0.05 && roll < 0.056 ? '' : clockOut }];
  });
}

export const attendanceCsv = (rows: Array<{ code: string; clockIn: string; clockOut: string }>) =>
  `\uFEFF${['รหัสพนักงาน,เข้างาน,ออกงาน', ...rows.map((r) => `${r.code},${r.clockIn},${r.clockOut}`)].join('\r\n')}\r\n`;
