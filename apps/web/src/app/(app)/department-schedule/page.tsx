'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, nursePortalApi, usersApi, type DepartmentScheduleResponse, type ShiftType } from '@/lib/api-client';
import { sortShiftTypes } from '@/lib/shift-style';
import { Alert, EmptyState, Spinner } from '@/components/ui';
import { RosterGrid, RosterToolbar, ShiftLegend, todayKey, weeksOfMonth, type RosterPerson, type RosterShift, type RosterView } from '@/components/roster-grid';
import { Popover, ShiftCard } from '@/components/shift-popover';

const parse = (key: string) => {
  const [year, month] = key.split('-').map(Number);
  return { year, month };
};

/** FR-U01: ตารางเวรของหอผู้ป่วยตนเองที่ประกาศใช้แล้ว ทุกคนในหอดูได้ */
export default function DepartmentSchedulePage() {
  const [{ year, month }, setPeriod] = useState(() => parse(todayKey()));
  const [view, setView] = useState<RosterView>('month');
  const [weekIndex, setWeekIndex] = useState(0);
  const [shiftFilter, setShiftFilter] = useState('');
  const [data, setData] = useState<DepartmentScheduleResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ person: RosterPerson; date: string; anchor: DOMRect } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  useEffect(() => {
    usersApi.wardPhotos().then(setPhotos).catch(() => undefined);
  }, []);

  const weeks = useMemo(() => weeksOfMonth(year, month), [year, month]);
  useEffect(() => {
    let current = true;
    setData(null);
    setError(null);
    nursePortalApi
      .departmentSchedule(month, year)
      .then((d) => current && setData(d))
      .catch((err) => current && setError(err instanceof ApiError ? err.message : 'โหลดข้อมูลไม่สำเร็จ'));
    return () => {
      current = false;
    };
  }, [month, year]);

  const vacationKeys = useMemo(() => new Set(data?.vacations.map((v) => `${v.user.id}_${v.date}`)), [data]);
  const { people, cells, shiftTypes } = useMemo(() => {
    const persons = new Map<string, RosterPerson>();
    const map = new Map<string, RosterShift[]>();
    const types = new Map<string, ShiftType>();
    sortShiftTypes(data?.assignments.map((a) => ({ ...a, startTime: a.shiftType.startTime })) ?? []).forEach((a) => {
      persons.set(a.userId, { id: a.userId, name: a.user.fullName, sub: a.user.employeeCode });
      const key = `${a.userId}_${a.date.slice(0, 10)}`;
      map.set(key, [...(map.get(key) ?? []), { id: a.id, shift: a.shiftType, overtime: a.isOvertime }]);
      types.set(a.shiftType.id, a.shiftType);
    });
    data?.vacations.forEach((v) => persons.set(v.user.id, { id: v.user.id, name: v.user.fullName, sub: v.user.employeeCode }));
    return {
      people: [...persons.values()].map((p) => ({ ...p, photo: photos[p.id] })).sort((a, b) => a.name.localeCompare(b.name, 'th')),
      cells: map,
      shiftTypes: sortShiftTypes([...types.values()]),
    };
  }, [data, photos]);

  function move(step: 1 | -1) {
    if (view === 'week' && weeks[weekIndex + step]) {
      setWeekIndex(weekIndex + step);
      return;
    }
    const d = new Date(year, month - 1 + step, 1);
    const target = { year: d.getFullYear(), month: d.getMonth() + 1 };
    setPeriod(target);
    setWeekIndex(step === 1 ? 0 : weeksOfMonth(target.year, target.month).length - 1);
  }
  function goToday() {
    const now = parse(todayKey());
    setPeriod(now);
    setWeekIndex(weeksOfMonth(now.year, now.month).findIndex((w) => w.includes(todayKey())));
  }
  const openShifts = open && cells.get(`${open.person.id}_${open.date}`);

  return (
    <div>
      <RosterToolbar
        title="ตารางเวรหน่วยงาน"
        month={month}
        year={year}
        view={view}
        onView={setView}
        onToday={goToday}
        onPrev={() => move(-1)}
        onNext={() => move(1)}
        shiftTypes={shiftTypes}
        shiftFilter={shiftFilter}
        onShiftFilter={setShiftFilter}
      />
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <Spinner />}
      {data && !data.schedule && <EmptyState label="ยังไม่ประกาศตารางเวรของเดือนนี้" />}
      {data?.schedule && (
        <>
          <RosterGrid
            people={people}
            days={view === 'week' ? (weeks[weekIndex] ?? []) : weeks.flat()}
            view={view}
            shiftFilter={shiftFilter}
            emptyLabel="ไม่มีเวรในเดือนนี้"
            cellOf={(id, date) => ({ shifts: cells.get(`${id}_${date}`), off: true, leave: vacationKeys.has(`${id}_${date}`) ? 'VACATION' : undefined })}
            onCellClick={(person, date, anchor) => cells.has(`${person.id}_${date}`) && setOpen({ person, date, anchor })}
          />
          <div className="mt-4">
            <ShiftLegend shiftTypes={shiftTypes} showLeave={false} />
          </div>
        </>
      )}
      {open && openShifts && (
        <Popover key={`${open.person.id}${open.date}`} anchor={open.anchor} label="รายละเอียดเวร" onClose={close}>
          <ShiftCard person={open.person} date={open.date} shifts={openShifts} onClose={close} />
        </Popover>
      )}
    </div>
  );
}
