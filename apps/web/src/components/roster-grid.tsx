'use client';

import { ChevronLeftIcon, ChevronRightIcon, CalendarDaysIcon } from '@heroicons/react/24/outline';
import type { ShiftType } from '@/lib/api-client';
import { LEAVE_STYLE, OFF_STYLE, OVERTIME_TEXT, VACATION_STYLE, formatShiftTime, styleOfShift } from '@/lib/shift-style';
import { THAI_MONTHS } from '@/lib/overtime-format';
import { Avatar, FilterSelect, Segmented } from '@/components/ui';

export type RosterView = 'week' | 'month';
export interface RosterPerson {
  id: string;
  name: string;
  sub: string;
  photo?: string;
}
export interface RosterShift {
  id: string;
  shift: ShiftType;
  /** เวร OT แสดงตัวอักษรสีแดง */
  overtime: boolean;
}
export interface RosterCell {
  /** เวรของวันนั้น เรียงเช้า บ่าย ดึก (หนึ่งคนขึ้นได้หลายเวร) */
  shifts?: RosterShift[];
  /** ลาที่อนุมัติแล้ว: V = ลาพักร้อน แสดงคู่กับเวรในวันเดียวกันได้ */
  leave?: 'VACATION' | 'OTHER';
  /** วันว่างของคนที่จัดเวรแล้ว */
  off?: boolean;
  /** รหัสเวรที่ AI เสนอแต่ยังไม่บันทึก */
  proposed?: ShiftType;
  violation?: boolean;
}

const WEEKDAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัส', 'ศุกร์', 'เสาร์'];
const WEEKDAYS_SHORT = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

export const dateKey = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
export const weekdayOf = (key: string) => new Date(`${key}T00:00:00Z`).getUTCDay();
/** วันนี้ตามเวลาโรงพยาบาล ไม่ใช่เวลาของเครื่องผู้ใช้ */
export const todayKey = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok' }).format(new Date());

/** แบ่งวันในเดือนเป็นสัปดาห์ จันทร์-อาทิตย์ (สัปดาห์หัวท้ายเดือนอาจไม่ครบ 7 วัน) */
export function weeksOfMonth(year: number, month: number): string[][] {
  const days = Array.from({ length: new Date(year, month, 0).getDate() }, (_, i) => dateKey(year, month, i + 1));
  const weeks: string[][] = [];
  for (const d of days) {
    if (weeks.length === 0 || weekdayOf(d) === 1) weeks.push([]);
    weeks[weeks.length - 1].push(d);
  }
  return weeks;
}

export function RosterToolbar({
  title,
  month,
  year,
  view,
  onView,
  onToday,
  onPrev,
  onNext,
  shiftTypes,
  shiftFilter,
  onShiftFilter,
  subtitle,
}: {
  title: string;
  subtitle?: string;
  month: number;
  year: number;
  view: RosterView;
  onView: (v: RosterView) => void;
  onToday?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  shiftTypes: ShiftType[];
  shiftFilter: string;
  onShiftFilter: (id: string) => void;
}) {
  const arrow = 'rounded p-2 hover:bg-brand-mist disabled:cursor-not-allowed disabled:opacity-30';
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-3">
      <div>
        <h1 className="flex items-center gap-3 text-2xl font-bold text-brand md:text-[32px] md:leading-tight">
          <CalendarDaysIcon className="h-9 w-9" /> {title}
        </h1>
        {subtitle && <p className="text-base text-ink-muted">{subtitle}</p>}
      </div>
      <button
        onClick={onToday}
        disabled={!onToday}
        title={onToday ? undefined : 'ยังไม่มีตารางเวรของเดือนนี้'}
        className="h-[46px] rounded-lg bg-brand px-8 text-lg font-medium text-white hover:bg-brand/90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        วันนี้
      </button>
      <div className="flex">
        <button className={arrow} onClick={onPrev} disabled={!onPrev} aria-label="ก่อนหน้า">
          <ChevronLeftIcon className="h-6 w-6" strokeWidth={3} />
        </button>
        <button className={arrow} onClick={onNext} disabled={!onNext} aria-label="ถัดไป">
          <ChevronRightIcon className="h-6 w-6" strokeWidth={3} />
        </button>
      </div>
      <p className="text-xl font-bold md:text-[28px]">
        {THAI_MONTHS[month - 1]} {year + 543}
      </p>
      <div className="flex flex-wrap items-center gap-3 lg:ml-auto">
        <FilterSelect label="เวร" value={shiftFilter} onChange={onShiftFilter}>
          <option value="">-- เวรทั้งหมด --</option>
          {shiftTypes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </FilterSelect>
        <Segmented
          label="มุมมอง"
          value={view}
          onChange={onView}
          options={[
            { value: 'week', label: 'สัปดาห์' },
            { value: 'month', label: 'เดือน' },
          ]}
        />
      </div>
    </div>
  );
}

export function RosterGrid({
  people,
  days,
  view,
  cellOf,
  shiftFilter,
  onCellClick,
  onDropShift,
  emptyLabel,
  className = '',
}: {
  people: RosterPerson[];
  days: string[];
  view: RosterView;
  cellOf: (personId: string, date: string) => RosterCell;
  shiftFilter: string;
  onCellClick?: (person: RosterPerson, date: string, anchor: DOMRect) => void;
  onDropShift?: (personId: string, date: string, shiftTypeId: string) => void;
  emptyLabel: string;
  /** กำหนดความสูงเมื่อต้องการให้เลื่อนในกรอบ หัวตารางจะตรึงไว้ */
  className?: string;
}) {
  const today = todayKey();
  const weekend = (d: string) => weekdayOf(d) === 0 || weekdayOf(d) === 6;
  const line = 'border-b border-r border-[#E0E0E0]';
  return (
    <div className={`overflow-x-auto ${className}`}>
      <table className="w-full table-fixed border-separate border-spacing-0 text-sm" style={{ minWidth: 190 + days.length * (view === 'week' ? 92 : 36) }}>
        <thead>
          <tr>
            <th className="sticky left-0 top-0 z-30 w-[150px] border-b border-[#E0E0E0] bg-white md:w-[190px]">
              <span className="sr-only">บุคลากร</span>
            </th>
            {days.map((d) => {
              const w = weekdayOf(d);
              return (
                <th
                  key={d}
                  aria-current={d === today ? 'date' : undefined}
                  className={`${line} sticky top-0 z-20 px-1 py-2 font-normal ${view === 'week' ? 'text-left md:px-2' : 'text-center'} ${weekend(d) ? 'bg-gray-50' : 'bg-white'}`}
                >
                  <span className="block truncate text-xs text-ink-muted">{view === 'week' ? WEEKDAYS[w] : WEEKDAYS_SHORT[w]}</span>
                  <span
                    className={`inline-block font-bold ${view === 'week' ? 'text-xl' : 'text-base'} ${
                      d === today ? 'rounded-full bg-[#513BF6] px-1.5 text-white' : w === 0 ? 'text-[#513BF6]' : 'text-ink'
                    }`}
                  >
                    {Number(d.slice(8))}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {people.length === 0 && (
            <tr>
              <td colSpan={days.length + 1} className="px-4 py-8 text-center text-ink-muted">
                {emptyLabel}
              </td>
            </tr>
          )}
          {people.map((p) => (
            <tr key={p.id}>
              <th scope="row" className="sticky left-0 z-10 border-b border-[#E0E0E0] bg-white py-1.5 pr-2 text-left font-normal">
                <span className="flex items-center gap-2">
                  <Avatar name={p.name} photo={p.photo} size={view === 'week' ? 40 : 32} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium" title={p.name}>
                      {p.name}
                    </span>
                    <span className="block truncate text-xs text-ink-muted">{p.sub}</span>
                  </span>
                </span>
              </th>
              {days.map((d) => {
                const cell = cellOf(p.id, d);
                const shifts = cell.proposed ? [{ id: 'proposed', shift: cell.proposed, overtime: false }] : (cell.shifts ?? []);
                const leave = cell.leave && (cell.leave === 'VACATION' ? VACATION_STYLE : LEAVE_STYLE);
                const plain = (style: typeof OFF_STYLE) => ({ key: style.label, style, name: style.label, overtime: false, dimmed: shiftFilter !== '' });
                const working = shifts.map((s) => ({ key: s.id, style: styleOfShift(s.shift), name: s.shift.name, overtime: s.overtime, dimmed: shiftFilter !== '' && s.shift.id !== shiftFilter }));
                const strips = [...(leave ? [plain(leave)] : []), ...working, ...(!leave && !shifts.length && cell.off ? [plain(OFF_STYLE)] : [])];
                const label =
                  [...(leave ? [leave.label] : []), ...shifts.map((s) => `${s.shift.name}${s.overtime ? ' (OT)' : ''} ${formatShiftTime(s.shift)}`)].join(' + ') ||
                  (cell.off ? 'วันหยุด' : 'ยังไม่มีเวร');
                return (
                  <td
                    key={d}
                    className={`${line} p-0 align-top ${weekend(d) ? 'bg-gray-50' : ''} ${d === today ? 'border-r-2 border-r-[#513BF6]/50' : ''}`}
                    style={d === today ? { borderRightStyle: 'dashed' } : undefined}
                    onDragOver={onDropShift ? (e) => e.preventDefault() : undefined}
                    onDrop={
                      onDropShift
                        ? (e) => {
                            e.preventDefault();
                            const id = e.dataTransfer.getData('shiftTypeId');
                            if (id) onDropShift(p.id, d, id);
                          }
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      disabled={!onCellClick}
                      onClick={(e) => onCellClick?.(p, d, e.currentTarget.getBoundingClientRect())}
                      title={label}
                      aria-label={`${p.name} วันที่ ${Number(d.slice(8))} ${label}${cell.proposed ? ' (AI เสนอ)' : ''}${cell.violation ? ' ขัดกับกฎ' : ''}`}
                      className={`flex h-[52px] w-full flex-col ${onCellClick ? 'hover:bg-brand-mist/70 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand' : ''}`}
                    >
                      {strips.map(({ key, style, name, overtime, dimmed }) => (
                        <span
                          key={key}
                          className={`flex w-full items-center overflow-hidden ${strips.length === 1 ? 'h-8' : 'min-h-0 flex-1 border-b border-b-white leading-none'} ${overtime ? `${strips.length > 2 ? 'text-sm' : 'text-base'} font-extrabold` : `${strips.length > 2 ? 'text-xs' : 'text-sm'} font-medium`} ${view === 'week' ? 'justify-start px-2' : 'justify-center'} ${
                            cell.proposed ? 'border-2 border-dashed' : 'border-l-[3px]'
                          } ${cell.violation ? 'ring-2 ring-inset ring-risk-critical' : ''} ${dimmed ? 'opacity-20' : ''}`}
                          style={{ background: style.bg, [cell.proposed ? 'borderColor' : 'borderLeftColor']: style === OFF_STYLE ? 'transparent' : style.bar, color: overtime ? OVERTIME_TEXT : style.text }}
                        >
                          <span className="truncate">{view === 'month' ? style.letter : style === OFF_STYLE ? `O ${name}` : name}</span>
                        </span>
                      ))}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** คำอธิบายสี — ถ้า draggable ใช้ลากไปวางบนตารางได้ด้วย */
export function ShiftLegend({ shiftTypes, draggable = false, showLeave = true }: { shiftTypes: ShiftType[]; draggable?: boolean; showLeave?: boolean }) {
  return (
    <ul className="flex flex-wrap gap-3">
      {shiftTypes.map((s) => {
        const c = styleOfShift(s);
        return (
          <li
            key={s.id}
            draggable={draggable}
            onDragStart={(e) => e.dataTransfer.setData('shiftTypeId', s.id)}
            className={`min-w-[143px] select-none rounded border-l-[3px] px-2 py-1 leading-tight ${draggable ? 'cursor-grab active:cursor-grabbing' : ''}`}
            style={{ background: c.bg, borderColor: c.bar, color: c.text }}
          >
            <span className="block text-base">
              {s.name} <span className="text-sm">({c.letter})</span>
            </span>
            <span className="block text-sm font-bold">{formatShiftTime(s)}</span>
          </li>
        );
      })}
      {[OFF_STYLE, VACATION_STYLE, ...(showLeave ? [LEAVE_STYLE] : [])].map((c) => (
        <li key={c.label} className="flex min-w-[80px] items-center rounded border-l-[3px] px-2 py-1 text-base" style={{ background: c.bg, borderColor: c.bar, color: c.text }}>
          {c.label}
          {c !== LEAVE_STYLE && <span className="ml-1 text-sm">({c.letter})</span>}
        </li>
      ))}
      <li className="flex min-w-[80px] items-center gap-2 rounded border border-[#E0E0E0] px-2 py-1 text-base">
        <span className="font-extrabold" style={{ color: OVERTIME_TEXT }}>
          ช บ ด
        </span>
        เวร OT
      </li>
    </ul>
  );
}

