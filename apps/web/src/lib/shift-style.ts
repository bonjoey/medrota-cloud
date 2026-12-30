import type { ShiftType } from './api-client';

export type ShiftKind = 'MORNING' | 'AFTERNOON' | 'NIGHT';

/** จัดกลุ่มเวรจากเวลาเริ่ม ไม่ใช่รหัส เพราะแต่ละโรงพยาบาลตั้งรหัสเวรเอง (กติกาเดียวกับ shift-kind.util.ts ฝั่ง API) */
export function shiftKindOf(startTime: string): ShiftKind {
  const hour = Number(startTime.slice(0, 2));
  if (hour >= 5 && hour < 12) return 'MORNING';
  return hour >= 12 && hour < 19 ? 'AFTERNOON' : 'NIGHT';
}

interface CellStyle {
  label: string;
  letter: string;
  /** พื้นช่อง */
  bg: string;
  /** ขอบซ้ายและเส้น */
  bar: string;
  /** ตัวอักษรบนพื้นช่อง (contrast >= 4.5:1) */
  text: string;
  /** สีทึบในกราฟ — ผ่านการตรวจตาบอดสีทั้งชุด */
  chart: string;
}

export const SHIFT_KINDS: ShiftKind[] = ['MORNING', 'AFTERNOON', 'NIGHT'];
export const SHIFT_STYLE: Record<ShiftKind, CellStyle> = {
  MORNING: { label: 'เช้า', letter: 'ช', bg: '#DDF1FB', bar: '#0EA5E9', text: '#075985', chart: '#0284C7' },
  AFTERNOON: { label: 'บ่าย', letter: 'บ', bg: '#FEF0D5', bar: '#F6A927', text: '#8A4B08', chart: '#E08A00' },
  NIGHT: { label: 'ดึก', letter: 'ด', bg: '#E8DFFD', bar: '#8B5CF6', text: '#5B21B6', chart: '#7C3AED' },
};
/** O = Off ตรงกับรายงานตารางเวร */
export const OFF_STYLE: CellStyle = { label: 'วันหยุด', letter: 'O', bg: '#FFD9D9', bar: '#FF0606', text: '#B91C1C', chart: '#DC2626' };
/** V = ลาพักร้อน เห็นได้ทุกคนในหอ */
export const VACATION_STYLE: CellStyle = { label: 'ลาพักร้อน', letter: 'V', bg: '#DCFCE7', bar: '#16A34A', text: '#166534', chart: '#16A34A' };
export const LEAVE_STYLE: CellStyle = { label: 'ลาอื่น', letter: 'ลา', bg: '#E5E7EB', bar: '#6B7280', text: '#374151', chart: '#6B7280' };

/** ตัวอักษรของเวรที่เป็น OT ใช้สีเดียวกันทุกประเภทเวร */
export const OVERTIME_TEXT = '#C00000';

export const styleOfShift = (s: Pick<ShiftType, 'startTime'>) => SHIFT_STYLE[shiftKindOf(s.startTime)];
export const formatShiftTime = (s: Pick<ShiftType, 'startTime' | 'endTime'>) => `${s.startTime} น. - ${s.endTime} น.`;
/** เช้า บ่าย ดึก แล้วตามเวลาเริ่มภายในกลุ่ม */
export const sortShiftTypes = <T extends Pick<ShiftType, 'startTime'>>(types: T[]) =>
  [...types].sort(
    (a, b) =>
      SHIFT_KINDS.indexOf(shiftKindOf(a.startTime)) - SHIFT_KINDS.indexOf(shiftKindOf(b.startTime)) || a.startTime.localeCompare(b.startTime),
  );
