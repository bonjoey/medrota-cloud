import type { ShiftType } from '@/lib/api-client';
import { OVERTIME_TEXT, styleOfShift } from '@/lib/shift-style';

export function ShiftChip({ shift, overtime = false, children }: { shift: Pick<ShiftType, 'startTime' | 'endTime'>; overtime?: boolean; children: React.ReactNode }) {
  const s = styleOfShift(shift);
  return (
    <span
      className="inline-flex items-center rounded border-l-[3px] px-2 py-0.5 text-sm font-medium"
      style={{ background: s.bg, borderColor: s.bar, color: overtime ? OVERTIME_TEXT : s.text }}
    >
      {children}
    </span>
  );
}
