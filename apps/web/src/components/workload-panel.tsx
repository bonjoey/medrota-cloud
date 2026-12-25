'use client';

import { useEffect, useState } from 'react';
import { dashboardApi, type DashboardSummary } from '@/lib/api-client';
import { STREAK_COLORS } from '@/lib/chart-colors';
import type { Period } from '@/components/period-picker';
import { Card } from '@/components/ui';

/** ภาพรวมภาระงานจากตารางเวร แสดงเฉพาะจำนวนรวม ไม่ระบุตัวบุคคล */
export function WorkloadPanel({ period }: { period: Period }) {
  const [data, setData] = useState<DashboardSummary | null>(null);
  useEffect(() => {
    let current = true;
    setData(null);
    dashboardApi.summary(period.month, period.year).then((d) => current && setData(d)).catch(() => undefined);
    return () => {
      current = false;
    };
  }, [period]);
  if (!data || data.workload.people === 0) return null;
  const { streaks, maxStreak, nightPercent, averageOtHours } = data.workload;
  const bars = [
    { label: 'ไม่ถึง 3 เวร', value: streaks.under3 },
    { label: '3 เวร', value: streaks.three },
    { label: '4 เวร', value: streaks.four },
    { label: 'เกิน 4 เวร', value: streaks.over4 },
  ];
  const peak = Math.max(...bars.map((b) => b.value), 1);
  return (
    <div className="grid gap-4 xl:grid-cols-[3fr_2fr]">
      <Card>
        <h2 className="text-lg font-bold">การกระจายตามจำนวนเวรติดต่อกัน</h2>
        <p className="text-sm text-ink-muted">ช่วงที่ขึ้นเวรติดกันนานที่สุดของแต่ละคนในเดือนนี้</p>
        <ul className="mt-4 flex h-52 items-end gap-3 border-b border-gray-300 sm:gap-6">
          {bars.map((b, i) => (
            <li key={b.label} className="flex h-full flex-1 flex-col justify-end text-center">
              <span className="text-base font-bold tabular-nums">{b.value} คน</span>
              <span className="mx-auto w-full max-w-[96px] rounded-t" style={{ height: `${(b.value / peak) * 80}%`, background: STREAK_COLORS[i] }} />
            </li>
          ))}
        </ul>
        <div className="mt-1 flex gap-3 text-center text-sm sm:gap-6">
          {bars.map((b) => (
            <span key={b.label} className="flex-1">
              {b.label}
            </span>
          ))}
        </div>
      </Card>
      <div className="grid gap-4 sm:grid-cols-3 xl:grid-cols-1">
        <Gauge label="OT เฉลี่ยต่อคน" value={averageOtHours} max={80} unit="ชม./เดือน" missing="ยังไม่คำนวณ OT" />
        <Gauge label="เวรติดต่อกันสูงสุด" value={maxStreak} max={14} unit="วัน" missing="ไม่มีข้อมูล" />
        <Gauge label="สัดส่วนเวรดึก" value={nightPercent} max={100} unit="%" missing="ไม่มีข้อมูล" />
      </div>
    </div>
  );
}

function Gauge({ label, value, max, unit, missing }: { label: string; value: number | null; max: number; unit: string; missing: string }) {
  const arc = 'M10,50 A40,40 0 0 1 90,50';
  const length = Math.PI * 40;
  return (
    <Card className="flex items-center gap-4 sm:flex-col sm:text-center xl:flex-row xl:text-left">
      <svg viewBox="0 0 100 56" className="w-28 shrink-0" aria-hidden>
        <path d={arc} fill="none" stroke="#E5E7EB" strokeWidth="10" strokeLinecap="round" />
        {!!value && (
          <path d={arc} fill="none" stroke="#1467B3" strokeWidth="10" strokeLinecap="round" strokeDasharray={`${Math.min(value / max, 1) * length} ${length}`} />
        )}
      </svg>
      <div>
        <p className="text-base">{label}</p>
        {value === null ? (
          <p className="text-base text-ink-muted">{missing}</p>
        ) : (
          <p className="text-2xl font-bold tabular-nums">
            {value} <span className="text-base font-normal">{unit}</span>
          </p>
        )}
      </div>
    </Card>
  );
}
