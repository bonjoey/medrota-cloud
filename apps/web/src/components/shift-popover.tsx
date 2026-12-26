'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CalendarIcon, ClockIcon, DocumentDuplicateIcon, PencilSquareIcon, PlusIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import type { ShiftType } from '@/lib/api-client';
import { OFF_STYLE, formatShiftTime, OVERTIME_TEXT, styleOfShift } from '@/lib/shift-style';
import { dateKey, weekdayOf, type RosterPerson, type RosterShift } from '@/components/roster-grid';
import { Avatar } from '@/components/ui';

const formatDate = (key: string) =>
  new Intl.DateTimeFormat('th-TH', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${key}T00:00:00Z`));

/** กล่องลอยข้างช่องที่กด อยู่ในจอเสมอ ปิดด้วย Esc หรือกดด้านนอก */
export function Popover({ anchor, label, onClose, children }: { anchor: DOMRect; label: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const box = ref.current!.getBoundingClientRect();
      const right = anchor.right + 8;
      const left = right + box.width <= window.innerWidth - 8 ? right : anchor.left - box.width - 8;
      setPos({
        left: Math.max(8, Math.min(left, window.innerWidth - box.width - 8)),
        top: Math.max(8, Math.min(anchor.top - 8, window.innerHeight - box.height - 8)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [anchor]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      before?.focus?.();
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className="fixed z-50 max-h-[calc(100vh-16px)] w-[320px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-[#0085FF] bg-[#FAFAFA] shadow-[0_0_8px_rgba(0,0,0,0.3)] outline-none"
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
    >
      {children}
    </div>
  );
}

const iconButton = 'rounded p-1 text-ink-muted hover:bg-gray-200 hover:text-ink';

export function ShiftCard({
  person,
  position,
  date,
  shifts,
  wardName,
  onEdit,
  onDelete,
  onAdd,
  claims,
  onClose,
}: {
  person: RosterPerson;
  position?: string;
  date: string;
  shifts: RosterShift[];
  wardName?: string;
  onEdit?: (id: string) => void;
  onDelete?: (id: string) => void;
  onAdd?: () => void;
  /** ตารางที่ประกาศแล้ว: ติ๊ก OT เพื่อรายงาน OT เท่านั้น */
  claims?: { ids: Set<string>; onToggle: (id: string, claimed: boolean) => void };
  onClose: () => void;
}) {
  const claimable = claims ? shifts.filter((s) => !s.overtime) : [];
  const which = (s: RosterShift) => (shifts.length > 1 ? s.shift.name : 'เวรนี้');
  return (
    <div className="p-3">
      <div className="flex justify-end gap-1">
        <button className={iconButton} onClick={onClose} aria-label="ปิด">
          <XMarkIcon className="h-5 w-5" />
        </button>
      </div>
      <div className="mt-1 flex items-center gap-3">
        <Avatar name={person.name} />
        <div className="min-w-0">
          <p className="truncate font-medium">{person.name}</p>
          <p className="text-sm text-ink-muted">{position ?? person.sub}</p>
        </div>
      </div>
      {wardName && <p className="mt-2 text-sm text-ink-muted">{wardName}</p>}
      <ul className="mt-2 space-y-2">
        {shifts.map((s) => {
          const c = styleOfShift(s.shift);
          return (
            <li key={s.id} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5" style={{ background: c.bg, borderColor: c.bar, color: c.text }}>
              <span>
                <span className="block text-base">
                  {s.shift.name}
                  {s.overtime && <span className="font-bold" style={{ color: OVERTIME_TEXT }}> (OT)</span>}
                </span>
                <span className="block text-sm font-medium">{formatShiftTime(s.shift)}</span>
              </span>
              <span className="flex shrink-0">
                {onEdit && (
                  <button className={iconButton} onClick={() => onEdit(s.id)} aria-label={`แก้ไข${which(s)}`}>
                    <PencilSquareIcon className="h-5 w-5" />
                  </button>
                )}
                {onDelete && (
                  <button className={iconButton} onClick={() => onDelete(s.id)} aria-label={`ลบ${which(s)}`}>
                    <TrashIcon className="h-5 w-5" />
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 flex items-center gap-2 text-sm font-medium">
        <CalendarIcon className="h-4 w-4" /> {formatDate(date)}
      </p>
      {claims && claimable.length > 0 && (
        <div className="mt-3 border-t border-gray-200 pt-2">
          {claimable.map((s) => (
            <label key={s.id} className="flex items-center gap-2 py-1 text-base">
              <input type="checkbox" className="h-5 w-5" checked={claims.ids.has(s.id)} onChange={(e) => claims.onToggle(s.id, e.target.checked)} />
              นับ{s.shift.name}เป็น OT
            </label>
          ))}
          <p className="text-xs text-ink-muted">มีผลเฉพาะรายงาน OT ตารางเวรและรายงานปฏิบัติงานไม่เปลี่ยน ต้องคำนวณ OT ของเดือนนี้ใหม่จึงจะขึ้นในรายงาน</p>
        </div>
      )}
      {onAdd && (
        <button type="button" onClick={onAdd} className="mt-3 flex w-full items-center justify-center gap-1 rounded-lg border border-brand px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand-mist">
          <PlusIcon className="h-4 w-4" /> เพิ่มเวรในวันนี้
        </button>
      )}
    </div>
  );
}

const HEADERS = ['จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส', 'อา'];
type Repeat = 'none' | 'daily' | 'weekly';

/** กำหนดเวรให้คนเดียวหลายวันพร้อมกัน เลือก "วันหยุด" เพื่อเอาเวรออก ส่วน taken = เพิ่มเวรในวันที่มีเวรอยู่แล้ว (ติ๊ก OT ให้ก่อน) */
export function ShiftEditor({
  person,
  date,
  current,
  currentOvertime = false,
  taken,
  shiftTypes,
  occupied,
  onSave,
  onClose,
}: {
  person: RosterPerson;
  date: string;
  current?: ShiftType;
  currentOvertime?: boolean;
  /** รหัสประเภทเวรที่วันนั้นมีอยู่แล้ว */
  taken?: string[];
  shiftTypes: ShiftType[];
  /** วันที่คนนี้มีเวรอยู่แล้ว */
  occupied: Set<string>;
  onSave: (dates: string[], shiftTypeId: string | null, isOvertime: boolean) => Promise<string | null>;
  onClose: () => void;
}) {
  const [year, month] = date.split('-').map(Number);
  const last = new Date(year, month, 0).getDate();
  const all = Array.from({ length: last }, (_, i) => dateKey(year, month, i + 1));
  const adding = taken !== undefined;
  const choices = shiftTypes.filter((s) => !taken?.includes(s.id));
  const [shiftId, setShiftId] = useState<string | null>(current?.id ?? choices[0]?.id ?? null);
  const [dates, setDates] = useState<Set<string>>(() => new Set([date]));
  const [repeat, setRepeat] = useState<Repeat>('none');
  const [overtime, setOvertime] = useState(currentOvertime || adding);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shift = shiftTypes.find((s) => s.id === shiftId);
  const blanks = (weekdayOf(all[0]) + 6) % 7;
  const replaced = adding ? 0 : [...dates].filter((d) => occupied.has(d) && d !== date).length;

  function applyRepeat(mode: Repeat) {
    setRepeat(mode);
    const step = mode === 'daily' ? 1 : 7;
    setDates(new Set(mode === 'none' ? [date] : all.filter((d, i) => d >= date && (i + 1 - Number(date.slice(8))) % step === 0)));
  }
  function toggle(d: string) {
    setDates((prev) => {
      const next = new Set(prev);
      if (!next.delete(d)) next.add(d);
      return next;
    });
  }
  async function save() {
    setSaving(true);
    setError(null);
    const problem = await onSave([...dates].sort(), shiftId, overtime && shiftId !== null);
    setSaving(false);
    if (problem) setError(problem);
    else onClose();
  }
  const chip = (selected: boolean, style: { bg: string; bar: string; text: string }) => ({
    className: `rounded border px-2.5 py-1 text-sm ${selected ? 'font-medium' : 'border-gray-400 bg-white text-ink-muted hover:bg-gray-50'}`,
    style: selected ? { background: style.bg, borderColor: style.bar, color: style.text } : undefined,
    'aria-pressed': selected,
    type: 'button' as const,
  });

  return (
    <div className="p-4">
      <div className="flex items-start justify-between gap-2">
        <p className="text-lg text-ink">{adding && 'เพิ่ม'}{shift ? `${shift.name} ${formatShiftTime(shift)}` : 'วันหยุด'}</p>
        <button className={iconButton} onClick={onClose} aria-label="ปิด">
          <XMarkIcon className="h-5 w-5" />
        </button>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Avatar name={person.name} size={28} />
        <p className="min-w-0 truncate text-sm">
          <span className="font-medium">{person.name}</span> <span className="text-ink-muted">{person.sub}</span>
        </p>
      </div>
      <div className="mt-3 flex gap-2">
        <ClockIcon className="mt-1 h-5 w-5 shrink-0 text-ink-muted" />
        <div className="flex flex-wrap gap-1.5">
          {choices.map((s) => (
            <button key={s.id} {...chip(shiftId === s.id, styleOfShift(s))} onClick={() => setShiftId(s.id)}>
              {s.name}
            </button>
          ))}
          {!adding && (
            <button {...chip(shiftId === null, OFF_STYLE)} onClick={() => setShiftId(null)}>
              วันหยุด
            </button>
          )}
        </div>
      </div>

      <div className="mt-3 rounded bg-white p-2">
        <div className="grid grid-cols-7 text-center text-xs font-medium text-[#513BF6]">
          {HEADERS.map((h) => (
            <span key={h} className="py-1">
              {h}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {Array.from({ length: blanks }, (_, i) => (
            <span key={i} />
          ))}
          {all.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={dates.has(d)}
              aria-label={`${formatDate(d)}${occupied.has(d) ? ' มีเวรแล้ว' : ''}`}
              onClick={() => toggle(d)}
              className={`mx-auto flex h-8 w-8 flex-col items-center justify-center rounded-full text-sm font-medium leading-none ${dates.has(d) ? 'bg-brand text-white' : 'hover:bg-brand-mist'}`}
            >
              {Number(d.slice(8))}
              {occupied.has(d) && <span className={`mt-0.5 h-1 w-1 rounded-full ${dates.has(d) ? 'bg-white' : 'bg-brand-sky'}`} />}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-1 text-xs text-ink-muted">จุดใต้วันที่ = มีเวรอยู่แล้ว</p>

      <div className="mt-2 flex items-center justify-between gap-3">
      <label className="flex items-center gap-2 text-sm">
        <DocumentDuplicateIcon className="h-5 w-5 text-ink-muted" />
        <span className="sr-only">ทำซ้ำ</span>
        <select
          value={repeat}
          onChange={(e) => applyRepeat(e.target.value as Repeat)}
          className="rounded-lg border border-field-border bg-field px-2 py-1.5"
        >
          <option value="none">ไม่ซ้ำวัน</option>
          <option value="daily">ทุกวันถึงสิ้นเดือน</option>
          <option value="weekly">ทุกสัปดาห์ถึงสิ้นเดือน</option>
        </select>
      </label>
      <label className={`flex items-center gap-2 text-base font-bold ${shiftId === null ? 'opacity-40' : ''}`} style={{ color: OVERTIME_TEXT }}>
        <input
          type="checkbox"
          className="h-5 w-5"
          checked={overtime && shiftId !== null}
          disabled={shiftId === null}
          onChange={(e) => setOvertime(e.target.checked)}
        />
        OT
      </label>
      </div>
      {overtime && shiftId !== null && <p className="mt-1 text-xs text-ink-muted">ชั่วโมงที่ทำจริงทั้งเวรจะนับเป็น OT</p>}

      {adding && <p className="mt-1 text-xs text-ink-muted">ขึ้นเวรต่อเนื่องกันได้ไม่เกินที่กฎการจัดเวรกำหนด (ปกติ 3 เวร)</p>}
      {replaced > 0 && <p className="mt-2 text-sm text-[#8A4B08]">จะแทนที่เวรเดิมอีก {replaced} วัน</p>}
      {error && <p className="mt-2 text-sm text-risk-critical">{error}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="rounded bg-risk-critical px-4 py-1.5 text-sm font-medium text-white hover:opacity-90">
          ยกเลิก
        </button>
        <button
          type="button"
          onClick={save}
          disabled={saving || dates.size === 0}
          className="rounded bg-[#15803D] px-4 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {saving ? 'กำลังบันทึก...' : `บันทึก ${dates.size} วัน`}
        </button>
      </div>
    </div>
  );
}
