import { createHash } from 'crypto';
import {
  DAY_MS,
  MINUTE_MS,
  monthRange,
  shiftDateKey,
  toMinutes,
  zonedDateKey,
  zonedToUtc,
} from '../common/utils/zoned-time.util';

/**
 * FR-A14 / FR-U06 / BP-04: เทียบเวรตามแผนกับเวลาลงงานจริง แล้วคำนวณ OT ของ 1 คนใน 1 เดือน
 * เป็นฟังก์ชันล้วน (ไม่แตะฐานข้อมูล) คิดเป็นนาทีและสตางค์จำนวนเต็มทั้งหมดเพื่อไม่ให้เศษเพี้ยน
 */
export interface PolicyInput {
  /** TICKED_SHIFT = เฉพาะเวรที่ติ๊ก OT จ่ายเต็มเวรอัตราเดียวทุกประเภทเวร อยู่ต่อหลังเลิกเวรไม่นับ */
  method: 'TICKED_SHIFT' | 'AFTER_SHIFT' | 'MONTHLY_THRESHOLD';
  monthlyStandardMinutes: number | null;
  graceMinutes: number;
  minOtMinutes: number;
  roundingMinutes: number;
  midnightShiftNextDay: boolean;
}

export interface AssignmentInput {
  id: string;
  wardId: string | null;
  date: string;
  shiftCode: string;
  shiftName: string;
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  multiplier: number;
  /** ติ๊ก OT ไว้ในตารางเวร */
  isOvertime?: boolean;
}

export interface AttendanceInput {
  id: string;
  clockIn: Date | null;
  clockOut: Date | null;
  /** มีปัญหาคุณภาพข้อมูล ห้ามนำมาคิดชั่วโมง */
  flagged: boolean;
}

export type LineKind = 'WORKED' | 'ABSENT' | 'LEAVE' | 'UNPLANNED' | 'DATA_ISSUE';

export interface CalculatedLine {
  lineKey: string;
  kind: LineKind;
  workDate: string;
  assignmentId: string | null;
  wardId: string | null;
  shiftCode: string | null;
  shiftName: string | null;
  plannedStart: Date | null;
  plannedEnd: Date | null;
  clockIn: Date | null;
  clockOut: Date | null;
  plannedMinutes: number;
  actualMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  calculatedOtMinutes: number;
  multiplier: number;
  needsReview: boolean;
}

export interface CalculationInput {
  month: number;
  year: number;
  timeZone: string;
  policy: PolicyInput;
  hourlyRateSatang: number;
  /** ควรรวมเวรก่อน/หลังเดือนอย่างน้อย 2 วัน เพื่อไม่ให้เวลาที่คาบเกี่ยวกลายเป็นงานนอกแผน */
  assignments: AssignmentInput[];
  attendance: AttendanceInput[];
  isOnLeave: (dateKey: string) => boolean;
}

const minutesBetween = (a: number, b: number) => Math.max(0, Math.floor((b - a) / MINUTE_MS));

export function shiftWindow(a: AssignmentInput, timeZone: string, midnightShiftNextDay: boolean) {
  const start = toMinutes(a.startTime);
  let end = toMinutes(a.endTime);
  // เวรที่เริ่มหลังเที่ยงคืนแต่ติดธงข้ามคืน (ดึก 00:00-08:00) — ดู OvertimePolicy.midnightShiftNextDay
  const startsNextDay = a.crossesMidnight && end > start && midnightShiftNextDay;
  if (end <= start) end += 1440;
  const day = startsNextDay ? shiftDateKey(a.date, 1) : a.date;
  return { start: zonedToUtc(day, start, timeZone), end: zonedToUtc(day, end, timeZone) };
}

/** จำนวนเงิน (สตางค์) = นาที × อัตราต่อชั่วโมง × ตัวคูณเวร ปัดครึ่งขึ้นที่สตางค์ */
export function otAmountSatang(minutes: number, hourlyRateSatang: number, multiplier: number): number {
  const hundredths = Math.round(multiplier * 100);
  return Math.floor((minutes * hourlyRateSatang * hundredths + 3000) / 6000);
}

/** เวร OT ที่ทำขาดเกินเท่านี้ ให้ผู้ตรวจยืนยันก่อนจ่ายเต็มเวร */
const SHORT_SHIFT_MINUTES = 60;

function roundOt(minutes: number, policy: PolicyInput): number {
  if (minutes < Math.max(policy.minOtMinutes, 1)) return 0;
  return Math.floor(minutes / policy.roundingMinutes) * policy.roundingMinutes;
}

function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

const overlap = (a: [number, number], b: [number, number]) => Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));

export function calculateMonth(input: CalculationInput): CalculatedLine[] {
  const { policy, timeZone } = input;
  const range = monthRange(input.year, input.month);
  const planned = input.assignments
    .map((a) => {
      const w = shiftWindow(a, timeZone, policy.midnightShiftNextDay);
      return { a, start: w.start.getTime(), end: w.end.getTime(), pieces: [] as Array<[number, number]>, issue: null as AttendanceInput | null };
    })
    .sort((x, y) => x.start - y.start);

  const tickedOnly = policy.method === 'TICKED_SHIFT';
  const lines: CalculatedLine[] = [];
  const unplanned = (r: AttendanceInput, kind: LineKind) => {
    const workDate = zonedDateKey((r.clockIn ?? r.clockOut)!, timeZone);
    if (!range.inMonth(workDate)) return;
    const worked = kind === 'UNPLANNED' ? minutesBetween(r.clockIn!.getTime(), r.clockOut!.getTime()) : 0;
    lines.push({
      lineKey: '',
      kind,
      workDate,
      assignmentId: null,
      wardId: null,
      shiftCode: null,
      shiftName: null,
      plannedStart: null,
      plannedEnd: null,
      clockIn: r.clockIn,
      clockOut: r.clockOut,
      plannedMinutes: 0,
      actualMinutes: worked,
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      // ไม่ตีเป็น OT ให้เอง ผู้อนุมัติต้องเป็นคนกำหนดชั่วโมงพร้อมเหตุผล
      calculatedOtMinutes: 0,
      multiplier: 1,
      needsReview: true,
    });
  };

  // 1) จับคู่เวลาที่ครบคู่กับเวร: ซ้อนเกินครึ่งเวรหรือ 1 ชม. ขึ้นไปจับได้หลายเวร (ควงเวร) ไม่ถึงเลยเลือกเวรที่ซ้อนมากสุด
  for (const r of input.attendance.filter((x) => !x.flagged && x.clockIn && x.clockOut)) {
    const span: [number, number] = [r.clockIn!.getTime(), r.clockOut!.getTime()];
    const hits = planned.map((p) => ({ p, ms: overlap(span, [p.start, p.end]) })).filter((h) => h.ms > 0);
    const covered = hits.filter((h) => h.ms * 2 > h.p.end - h.p.start || h.ms >= 60 * MINUTE_MS);
    const targets = covered.length > 0 ? covered : hits.sort((x, y) => y.ms - x.ms).slice(0, 1);
    if (targets.length === 0) unplanned(r, 'UNPLANNED');
    for (const t of targets) t.p.pieces.push([...span]);
  }

  // 2) เวลาที่มีปัญหา ผูกกับเวรที่ใกล้ที่สุดเพื่อให้ผู้ตรวจเห็นบริบท แต่ไม่นำมาคิดชั่วโมง
  for (const r of input.attendance.filter((x) => x.flagged && (x.clockIn || x.clockOut))) {
    const distance = (p: (typeof planned)[number]) =>
      Math.min(
        r.clockIn ? Math.abs(r.clockIn.getTime() - p.start) : Infinity,
        r.clockOut ? Math.abs(r.clockOut.getTime() - p.end) : Infinity,
      );
    const nearest = planned
      .filter((p) => p.pieces.length === 0 && !p.issue && distance(p) <= 4 * 60 * MINUTE_MS)
      .sort((x, y) => distance(x) - distance(y))[0];
    if (nearest) nearest.issue = r;
    else unplanned(r, 'DATA_ISSUE');
  }

  // 3) สรุปรายเวร
  planned.forEach((p, i) => {
    if (!range.inMonth(p.a.date)) return;
    const plannedMinutes = minutesBetween(p.start, p.end);
    const base = {
      lineKey: '',
      workDate: p.a.date,
      assignmentId: p.a.id,
      wardId: p.a.wardId,
      shiftCode: p.a.shiftCode,
      shiftName: p.a.shiftName,
      plannedStart: new Date(p.start),
      plannedEnd: new Date(p.end),
      plannedMinutes,
      multiplier: tickedOnly ? 1 : p.a.multiplier,
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      actualMinutes: 0,
      calculatedOtMinutes: 0,
    };
    if (p.pieces.length === 0) {
      const kind: LineKind = p.issue ? 'DATA_ISSUE' : input.isOnLeave(p.a.date) ? 'LEAVE' : 'ABSENT';
      lines.push({
        ...base,
        kind,
        clockIn: p.issue?.clockIn ?? null,
        clockOut: p.issue?.clockOut ?? null,
        needsReview: kind !== 'LEAVE',
      });
      return;
    }

    const pieces = mergeIntervals(p.pieces);
    const first = pieces[0][0];
    const last = pieces[pieces.length - 1][1];
    const late = minutesBetween(p.start, first);
    const early = minutesBetween(last, p.end);
    const forgive = (m: number) => (m <= policy.graceMinutes ? m : 0);
    const inside = Math.floor(pieces.reduce((sum, piece) => sum + overlap(piece, [p.start, p.end]), 0) / MINUTE_MS);
    const regular = Math.min(plannedMinutes, inside + forgive(late) + forgive(early));

    // เวลาหลังเลิกเวรนับถึงแค่ก่อนเวรถัดไปของคนเดียวกัน ไม่ให้ชั่วโมงเวรถัดไปถูกนับเป็น OT ซ้ำ
    const nextStart = planned[i + 1]?.start ?? Infinity;
    const after = Math.floor(
      pieces.reduce((sum, piece) => sum + overlap(piece, [p.end, Math.max(p.end, nextStart)]), 0) / MINUTE_MS,
    );
    const extra = roundOt(after, policy);
    lines.push({
      ...base,
      kind: 'WORKED',
      clockIn: new Date(first),
      clockOut: new Date(last),
      actualMinutes: regular + extra,
      lateMinutes: late > policy.graceMinutes ? late : 0,
      earlyLeaveMinutes: early > policy.graceMinutes ? early : 0,
      calculatedOtMinutes: tickedOnly ? (p.a.isOvertime ? plannedMinutes : 0) : p.a.isOvertime ? roundOt(regular, policy) + extra : policy.method === 'AFTER_SHIFT' ? extra : 0,
      needsReview: tickedOnly && !!p.a.isOvertime && plannedMinutes - regular > SHORT_SHIFT_MINUTES,
    });
  });

  lines.sort(
    (x, y) =>
      x.workDate.localeCompare(y.workDate) ||
      (x.plannedStart ?? x.clockIn ?? x.clockOut!).getTime() - (y.plannedStart ?? y.clockIn ?? y.clockOut!).getTime(),
  );

  // 4) แบบสะสมทั้งเดือน: ชั่วโมงส่วนที่เกินมาตรฐาน นับไล่ตามวันที่ ใช้ตัวคูณของเวรที่ทำให้เกิน
  if (policy.method === 'MONTHLY_THRESHOLD') {
    let remaining = policy.monthlyStandardMinutes ?? 0;
    // เวรที่ติ๊ก OT เป็น OT อยู่แล้ว ไม่นำมากินชั่วโมงมาตรฐานของเดือน
    const overtimeShiftIds = new Set(input.assignments.filter((a) => a.isOvertime).map((a) => a.id));
    for (const line of lines.filter((l) => l.kind === 'WORKED' && !overtimeShiftIds.has(l.assignmentId ?? ''))) {
      const used = Math.min(remaining, line.actualMinutes);
      remaining -= used;
      line.calculatedOtMinutes = line.actualMinutes - used;
    }
  }

  const seen = new Map<string, number>();
  for (const l of lines) {
    const key = [l.kind, l.workDate, l.shiftCode, l.clockIn?.getTime(), l.clockOut?.getTime(), l.calculatedOtMinutes].join('|');
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    l.lineKey = n ? `${key}#${n}` : key;
  }
  return lines;
}

/** เปลี่ยนเมื่อข้อมูลหรือหลักเกณฑ์ที่มีผลต่อเงินเปลี่ยน — ใช้ตัดสินว่ารายการที่อนุมัติแล้วต้องตรวจใหม่ไหม */
export function calculationHash(lines: CalculatedLine[], hourlyRateSatang: number): string {
  const body = lines.map((l) => [l.lineKey, l.plannedMinutes, l.actualMinutes, l.multiplier]);
  return createHash('sha256').update(JSON.stringify([hourlyRateSatang, body])).digest('hex');
}

export const PLANNED_LOOKAROUND_DAYS = 2;
export const lookaroundRange = (year: number, month: number) => {
  const r = monthRange(year, month);
  return {
    from: new Date(Date.parse(`${r.first}T00:00:00Z`) - PLANNED_LOOKAROUND_DAYS * DAY_MS),
    to: new Date(Date.parse(`${r.next}T00:00:00Z`) + PLANNED_LOOKAROUND_DAYS * DAY_MS),
  };
};
