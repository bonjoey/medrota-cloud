'use client';

import { useEffect, useMemo, useState } from 'react';
import { ApiError, nursePortalApi, type CalendarEntry, type LeaveType } from '@/lib/api-client';
import { OVERTIME_TEXT, LEAVE_STYLE, VACATION_STYLE, sortShiftTypes, styleOfShift } from '@/lib/shift-style';
import { PeriodPicker } from '@/components/period-picker';
import { Alert, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';

const THAI_WEEKDAYS = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

/** FR-U05: Personal Calendar — มุมมองปฏิทินรายเดือนของเวรตนเอง */
export default function MyCalendarPage() {
  const now = useMemo(() => new Date(), []);
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [entries, setEntries] = useState<CalendarEntry[] | null>(null);
  const [leaves, setLeaves] = useState<Array<{ date: string; leaveType: LeaveType }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    nursePortalApi
      .myCalendar(month, year)
      .then((d) => {
        setEntries(d.entries);
        setLeaves(d.leaves);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'โหลดข้อมูลไม่สำเร็จ'))
      .finally(() => setLoading(false));
  }, [month, year]);

  const byDay = useMemo(() => {
    const map = new Map<number, CalendarEntry[]>();
    sortShiftTypes(entries ?? []).forEach((e) => {
      const day = new Date(e.date).getDate();
      map.set(day, [...(map.get(day) ?? []), e]);
    });
    return map;
  }, [entries]);

  const daysInMonth = new Date(year, month, 0).getDate();
  const firstWeekday = new Date(year, month - 1, 1).getDay();

  return (
    <div>
      <PageHeader title="ปฏิทินของฉัน" description="มุมมองปฏิทินรายเดือนของเวรที่ประกาศใช้แล้ว" />

      <div className="mb-4 flex gap-2">
        <PeriodPicker value={{ month, year }} onChange={(p) => { setMonth(p.month); setYear(p.year); }} />
      </div>

      {error && <Alert kind="error">{error}</Alert>}

      {loading ? (
        <Spinner />
      ) : !entries ? null : entries.length + leaves.length === 0 ? (
        <EmptyState label="ไม่มีเวรที่ประกาศใช้ในเดือนนี้" />
      ) : (
        <Card>
          <div className="grid grid-cols-7 gap-1 text-center text-sm text-ink-muted">
            {THAI_WEEKDAYS.map((w) => (
              <div key={w} className="py-1">
                {w}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: firstWeekday }).map((_, i) => (
              <div key={`blank-${i}`} />
            ))}
            {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => (
                <div key={day} className="min-h-16 rounded-md border border-gray-200 p-1 text-sm md:min-h-24">
                  <div className="text-ink-muted">{day}</div>
                  {leaves
                    .filter((l) => Number(l.date.slice(8)) === day)
                    .map(({ leaveType }) => {
                      const s = leaveType === 'VACATION' ? VACATION_STYLE : LEAVE_STYLE;
                      return (
                        <div key={leaveType} className="mt-1 truncate rounded border-l-[3px] px-1 py-0.5 font-medium" style={{ background: s.bg, borderColor: s.bar, color: s.text }}>
                          {s.letter}
                          {leaveType === 'VACATION' && <span className="hidden sm:inline"> ลาพักร้อน</span>}
                        </div>
                      );
                    })}
                  {byDay.get(day)?.map((entry) => (
                    <div
                      key={entry.shiftTypeCode}
                      className="mt-1 truncate rounded border-l-[3px] px-1 py-0.5 font-medium"
                      style={{ background: styleOfShift(entry).bg, borderColor: styleOfShift(entry).bar, color: entry.isOvertime ? OVERTIME_TEXT : styleOfShift(entry).text }}
                      title={`${entry.shiftTypeName}${entry.isOvertime ? ' (OT)' : ''} ${entry.startTime}-${entry.endTime}`}
                    >
                      <span className="sm:hidden">{styleOfShift(entry).letter}</span>
                      <span className="hidden sm:inline">
                        {entry.shiftTypeName}
                        {entry.isOvertime && ' (OT)'}
                      </span>
                    </div>
                  ))}
                </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
