'use client';

import { THAI_MONTHS } from '@/lib/overtime-format';
import { inputClass } from '@/components/ui';

export interface Period {
  month: number;
  year: number;
}

/** ค่าเริ่มต้นเป็นเดือนที่แล้ว เพราะงาน OT ทำหลังสิ้นเดือน */
export function previousMonth(now = new Date()): Period {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return { month: d.getMonth() + 1, year: d.getFullYear() };
}

export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const thisYear = new Date().getFullYear();
  return (
    <div className="flex gap-2">
      <select
        aria-label="เดือน"
        className={`${inputClass} min-w-[136px]`}
        value={value.month}
        onChange={(e) => onChange({ ...value, month: Number(e.target.value) })}
      >
        {THAI_MONTHS.map((m, i) => (
          <option key={m} value={i + 1}>
            {m}
          </option>
        ))}
      </select>
      <select
        aria-label="ปี"
        className={`${inputClass} min-w-[92px]`}
        value={value.year}
        onChange={(e) => onChange({ ...value, year: Number(e.target.value) })}
      >
        {[thisYear - 2, thisYear - 1, thisYear, thisYear + 1].map((y) => (
          <option key={y} value={y}>
            {y + 543}
          </option>
        ))}
      </select>
    </div>
  );
}
