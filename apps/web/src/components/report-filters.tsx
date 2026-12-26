'use client';

import { useEffect, useState } from 'react';
import { wardsApi, type Ward } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { FilterSelect } from '@/components/ui';
import { PeriodPicker, type Period } from '@/components/period-picker';

export interface ReportFilter {
  period: Period;
  position: string;
  wardId: string;
}

/** แถวตัวกรองของรายงานตาม Prototype: เดือน ประเภทเจ้าหน้าที่ หน่วยงาน (หัวหน้าพยาบาลล็อกไว้ที่ Ward ตนเอง) */
export function ReportFilters({ value, onChange }: { value: ReportFilter; onChange: (f: ReportFilter) => void }) {
  const { user } = useAuth();
  const [wards, setWards] = useState<Ward[]>([]);
  const isHead = user?.role === 'HEAD_NURSE';
  useEffect(() => {
    wardsApi.list().then(setWards).catch(() => undefined);
  }, []);
  return (
    <div className="mb-4 flex flex-wrap gap-3">
      <PeriodPicker value={value.period} onChange={(period) => onChange({ ...value, period })} />
      <FilterSelect label="ประเภทเจ้าหน้าที่" value={value.position} onChange={(position) => onChange({ ...value, position })}>
        <option value="">ประเภทเจ้าหน้าที่ทั้งหมด</option>
        <option value="RN">RN</option>
        <option value="PN">PN</option>
        <option value="NA">NA</option>
        <option value="STAFF">เจ้าหน้าที่ประจำแผนก</option>
      </FilterSelect>
      {!isHead && (
        <FilterSelect label="หน่วยงาน" value={value.wardId} onChange={(wardId) => onChange({ ...value, wardId })}>
          <option value="">เลือกหน่วยงาน</option>
          {wards.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </FilterSelect>
      )}
    </div>
  );
}
