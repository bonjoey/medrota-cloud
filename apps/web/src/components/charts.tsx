'use client';

import { useState } from 'react';

export interface Series {
  key: string;
  label: string;
  color: string;
}

export function ChartLegend({ series }: { series: Series[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-muted">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm" style={{ background: s.color }} /> {s.label}
        </li>
      ))}
    </ul>
  );
}

/** กราฟแท่งแบบกลุ่ม แกนเดียว แสดงค่าครบเมื่อชี้หรือโฟกัสกลุ่ม */
export function GroupedBars({
  label,
  groups,
  series,
  unit,
}: {
  label: string;
  groups: Array<{ label: string; section?: string; values: Record<string, number | null> }>;
  series: Series[];
  unit: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const top = Math.max(1, ...groups.flatMap((g) => series.map((s) => g.values[s.key] ?? 0)));
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((s) => top / s <= 4) ?? Math.ceil(top / 4);
  const max = Math.ceil(top / step) * step;
  const ticks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
  const active = hover === null ? null : groups[hover];
  return (
    <figure aria-label={label}>
      <ChartLegend series={series} />
      <div className="relative mt-3 pl-9">
        <div className="relative h-[210px]">
          {ticks.map((t) => (
            <div key={t} className="absolute inset-x-0 border-t border-gray-200" style={{ bottom: `${(t / max) * 100}%` }}>
              <span className="absolute -left-9 -top-2.5 w-7 text-right text-xs tabular-nums text-ink-muted">{t}</span>
            </div>
          ))}
          <div className="absolute inset-0 flex">
            {groups.map((g, i) => (
              <button
                key={`${g.section}${g.label}`}
                type="button"
                className={`flex h-full flex-1 cursor-default items-end justify-center gap-0.5 px-1 outline-none ${hover === i ? 'bg-brand-mist' : ''} ${i > 0 && g.section !== groups[i - 1].section ? 'border-l border-gray-200' : ''}`}
                aria-label={`${g.section ?? ''} ${g.label}: ${series.map((s) => `${s.label} ${g.values[s.key] ?? 'ไม่มีข้อมูล'}`).join(', ')} ${unit}`}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              >
                {series.map((s) => (
                  <span key={s.key} className="w-full max-w-[18px] rounded-t" style={{ height: `${((g.values[s.key] ?? 0) / max) * 100}%`, background: s.color }} />
                ))}
              </button>
            ))}
          </div>
          {active && hover !== null && (
            <div
              className="pointer-events-none absolute top-0 z-10 w-max rounded-lg border border-field-border bg-white px-3 py-2 text-sm shadow"
              style={
                hover < groups.length / 2
                  ? { left: `${((hover + 1) / groups.length) * 100}%` }
                  : { right: `${(1 - hover / groups.length) * 100}%` }
              }
            >
              <p className="font-medium">
                {active.section} {active.label}
              </p>
              {series.map((s) => (
                <p key={s.key} className="flex items-center gap-2 tabular-nums">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
                  {s.label} {active.values[s.key] ?? 'ไม่มีข้อมูล'}
                </p>
              ))}
            </div>
          )}
        </div>
        <div className="mt-1 flex">
          {groups.map((g) => (
            <span key={`${g.section}${g.label}`} className="flex-1 truncate text-center text-xs text-ink-muted">
              {g.label}
            </span>
          ))}
        </div>
        {groups[0]?.section && (
          <div className="flex text-sm font-medium">
            {[...new Set(groups.map((g) => g.section))].map((name) => (
              <span key={name} className="text-center" style={{ flex: groups.filter((g) => g.section === name).length }}>
                {name}
              </span>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}

/** โดนัท พร้อมตัวเลขทุกส่วนในคำอธิบาย จึงไม่ต้องอ่านจากสีอย่างเดียว */
export function Donut({ label, parts, unit, empty }: { label: string; parts: Array<{ label: string; value: number; color: string }>; unit: string; empty: string }) {
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  const R = 46;
  const C = 2 * Math.PI * R;
  let offset = 0;
  const shown = parts.filter((p) => p.value > 0);
  return (
    <figure aria-label={label} className="flex flex-wrap items-center justify-center gap-5">
      <svg viewBox="0 0 120 120" className="h-36 w-36" role="img" aria-label={`${label} รวม ${total} ${unit}`}>
        <circle cx="60" cy="60" r={R} fill="none" stroke="#E5E7EB" strokeWidth="18" />
        {shown.map((p) => {
          const length = (p.value / total) * C;
          const gap = shown.length > 1 ? 2 : 0;
          const arc = (
            <circle
              key={p.label}
              cx="60"
              cy="60"
              r={R}
              fill="none"
              stroke={p.color}
              strokeWidth="18"
              strokeDasharray={`${Math.max(length - gap, 1)} ${C}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 60 60)"
            >
              <title>{`${p.label} ${p.value} ${unit}`}</title>
            </circle>
          );
          offset += length;
          return arc;
        })}
        <text x="60" y="62" textAnchor="middle" fontSize="24" fontWeight="700" fill="#1C2A3A">
          {total}
        </text>
        <text x="60" y="78" textAnchor="middle" fontSize="11" fill="#5F6368">
          {unit}
        </text>
      </svg>
      {total === 0 ? (
        <p className="max-w-[140px] text-sm text-ink-muted">{empty}</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {parts.map((p) => (
            <li key={p.label} className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm" style={{ background: p.color }} />
              <span className="min-w-[72px]">{p.label}</span>
              <span className="font-bold tabular-nums">{p.value}</span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}
