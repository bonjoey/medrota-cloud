import { toMinutes } from './zoned-time.util';

export type ShiftKind = 'MORNING' | 'AFTERNOON' | 'NIGHT';
export const SHIFT_KINDS: ShiftKind[] = ['MORNING', 'AFTERNOON', 'NIGHT'];
export const SHIFT_LETTERS: Record<ShiftKind, string> = { MORNING: 'ช', AFTERNOON: 'บ', NIGHT: 'ด' };

/** จัดกลุ่มเวรจากเวลาเริ่ม ไม่ใช่รหัส เพราะแต่ละโรงพยาบาลตั้งรหัสเวรเอง (เว็บใช้กติกาเดียวกันใน lib/shift-style.ts) */
export function shiftKindOf(startTime: string): ShiftKind {
  const hour = toMinutes(startTime) / 60;
  if (hour >= 5 && hour < 12) return 'MORNING';
  return hour >= 12 && hour < 19 ? 'AFTERNOON' : 'NIGHT';
}
