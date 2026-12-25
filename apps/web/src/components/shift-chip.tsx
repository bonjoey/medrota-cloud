import type { ShiftType } from '@/lib/api-client';
import { styleOfShift } from '@/lib/shift-style';

export function ShiftChip({ shift, children }: { shift: Pick<ShiftType, 'startTime'>; children: React.ReactNode }) {
  const s = styleOfShift(shift);
  return (
    <span
      className="inline-flex items-center rounded border-l-[3px] px-2 py-0.5 text-sm font-medium"
      style={{ background: s.bg, borderColor: s.bar, color: s.text }}
    >
      {children}
    </span>
  );
}
