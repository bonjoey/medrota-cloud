import { computeShiftHours } from './shift-time.util';
import { toMinutes } from './zoned-time.util';

interface ShiftTimes {
  startTime: string;
  endTime: string;
}

export const isLongShift = (s: ShiftTimes) => computeShiftHours(s.startTime, s.endTime) >= 12;

/** เวรที่ใช้กับขนาดที่เลือก: 8 = ทุกเวรที่สั้นกว่า 12 ชม. */
export const shiftsOfSize = <T extends ShiftTimes>(types: T[], sizes: number[]) => types.filter((s) => sizes.includes(isLongShift(s) ? 12 : 8));

const SLOT_MINUTES = 30;
/** ช่วงครึ่งชั่วโมงของวันที่เวรนี้มีคนอยู่ */
export function slotsOf(s: ShiftTimes): number[] {
  const first = Math.floor(toMinutes(s.startTime) / SLOT_MINUTES);
  const count = Math.round((computeShiftHours(s.startTime, s.endTime) * 60) / SLOT_MINUTES);
  return Array.from({ length: count }, (_, i) => (first + i) % (1440 / SLOT_MINUTES));
}

/** จำนวนคนน้อยที่สุดในช่วงที่กำหนด คน 12 ชม. นับทุกช่วงที่อยู่จริง (ความหมายเดียวกับ coverage_segments ใน services/ai) */
export function leastStaffed(slots: number[], onDuty: ShiftTimes[]): number {
  const present = onDuty.map((s) => new Set(slotsOf(s)));
  return Math.min(...slots.map((slot) => present.filter((p) => p.has(slot)).length));
}
