'use client';

import { useRef, useState } from 'react';
import { formatDay } from '@/lib/overtime-format';

/** คู่สีที่ผ่านการตรวจตาบอดสีแล้ว (ฟ้า/ส้ม) */
const ACTUAL = '#257de0';
const FORECAST = '#f47230';
const W = 860;
const H = 260;
const PAD = { left: 40, right: 16, top: 12, bottom: 28 };

export interface ChartPoint {
  date: string;
  actual?: number;
  p50?: number;
  p90?: number;
}

/** จำนวนผู้ป่วยจริงต่อด้วยค่าคาดการณ์ (เส้น P50 และแถบถึง P90) */
export function ForecastChart({ points }: { points: ChartPoint[] }) {
  const svg = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const top = Math.max(...points.flatMap((p) => [p.actual ?? 0, p.p90 ?? 0]), 1);
  const step = [1, 2, 5, 10, 20, 50, 100, 200].find((s) => top / s <= 5) ?? 500;
  const max = Math.ceil(top / step) * step;
  const x = (i: number) => PAD.left + (i / Math.max(points.length - 1, 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => H - PAD.bottom - (v / max) * (H - PAD.top - PAD.bottom);
  const line = (pick: (p: ChartPoint) => number | undefined) => {
    let pen = 'M';
    return points
      .map((p, i) => {
        const v = pick(p);
        if (v === undefined) {
          pen = 'M';
          return '';
        }
        const s = `${pen}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        pen = 'L';
        return s;
      })
      .join('');
  };
  const future = points.map((p, i) => ({ p, i })).filter(({ p }) => p.p90 !== undefined);
  const band =
    future.length > 1
      ? `M${future.map(({ p, i }) => `${x(i)},${y(p.p90!)}`).join('L')}L${[...future].reverse().map(({ p, i }) => `${x(i)},${y(p.p50!)}`).join('L')}Z`
      : '';
  const ticks = points.map((_, i) => i).filter((i) => points[i].date.endsWith('-01') || points[i].date.endsWith('-15'));
  const h = hover === null ? null : points[hover];

  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-4 text-sm text-gray-600">
        <span className="flex items-center gap-2">
          <span className="h-0.5 w-5" style={{ background: ACTUAL }} /> ผู้ป่วยจริง
        </span>
        <span className="flex items-center gap-2">
          <span className="h-0.5 w-5" style={{ background: FORECAST }} /> คาดการณ์ (P50)
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-5" style={{ background: FORECAST, opacity: 0.18 }} /> ช่วงถึงกรณีผู้ป่วยมาก (P90)
        </span>
      </div>
      <div className="relative overflow-x-auto">
        <svg
          ref={svg}
          viewBox={`0 0 ${W} ${H}`}
          className="w-full min-w-[560px]"
          role="img"
          aria-label="กราฟจำนวนผู้ป่วยจริงและคาดการณ์รายวัน"
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const box = svg.current!.getBoundingClientRect();
            const px = ((e.clientX - box.left) / box.width) * W;
            const i = Math.round(((px - PAD.left) / (W - PAD.left - PAD.right)) * (points.length - 1));
            setHover(Math.min(points.length - 1, Math.max(0, i)));
          }}
        >
          {Array.from({ length: max / step + 1 }, (_, i) => i * step).map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke="#E5E7EB" />
              <text x={PAD.left - 8} y={y(v) + 4} textAnchor="end" fontSize="12" fill="#6B7280">
                {v}
              </text>
            </g>
          ))}
          {ticks.map((i) => (
            <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="12" fill="#6B7280">
              {formatDay(points[i].date)}
            </text>
          ))}
          <path d={band} fill={FORECAST} opacity="0.18" />
          <path d={line((p) => p.actual)} fill="none" stroke={ACTUAL} strokeWidth="2" strokeLinejoin="round" />
          <path d={line((p) => p.p50)} fill="none" stroke={FORECAST} strokeWidth="2" strokeLinejoin="round" />
          {h && hover !== null && (
            <>
              <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} stroke="#9CA3AF" />
              <circle
                cx={x(hover)}
                cy={y(h.actual ?? h.p50 ?? 0)}
                r="4"
                fill={h.actual !== undefined ? ACTUAL : FORECAST}
                stroke="#fff"
                strokeWidth="2"
              />
            </>
          )}
        </svg>
        {h && hover !== null && (
          <div
            className="pointer-events-none absolute top-2 rounded-md border border-gray-200 bg-white px-3 py-2 text-sm shadow-sm"
            style={{ left: `${(x(hover) / W) * 100}%`, transform: hover > points.length / 2 ? 'translateX(-110%)' : 'translateX(10%)' }}
          >
            <p className="font-medium">{formatDay(h.date)}</p>
            {h.actual !== undefined && <p>จริง {h.actual}</p>}
            {h.p50 !== undefined && (
              <p>
                P50 {h.p50} · P90 {h.p90}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
