'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, holidaysApi, type PublicHoliday } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { canManageOrgStructure } from '@/lib/roles';
import { formatDay } from '@/lib/overtime-format';
import { Alert, Button, Card, EmptyState, PageHeader, Spinner, inputClass } from '@/components/ui';

/** ปฏิทินวันหยุด ใช้กับการคาดการณ์ผู้ป่วยและการกระจายเวรวันหยุด */
export default function HolidaysPage() {
  const { user } = useAuth();
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [list, setList] = useState<PublicHoliday[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const load = useCallback(
    () => holidaysApi.list(year).then(setList).catch((e) => setError(e instanceof ApiError ? e.message : 'โหลดข้อมูลไม่สำเร็จ')),
    [year],
  );
  useEffect(() => {
    setList(null);
    load();
  }, [load]);
  if (!user) return null;
  if (!canManageOrgStructure(user.role)) return <Alert>หน้านี้สำหรับผู้ดูแลระบบ</Alert>;

  async function act(run: () => Promise<unknown>) {
    setError(null);
    try {
      await run();
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'บันทึกไม่สำเร็จ');
    }
  }
  return (
    <div className="space-y-4">
      <PageHeader
        title="วันหยุดราชการ"
        description="ใช้ช่วยคาดการณ์ผู้ป่วยและกระจายเวรวันหยุดให้เท่ากัน"
        actions={
          <>
            <select aria-label="ปี" className={`${inputClass} min-w-28`} value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {[-2, -1, 0, 1].map((n) => {
                const y = new Date().getFullYear() + n;
                return (
                  <option key={y} value={y}>
                    {y + 543}
                  </option>
                );
              })}
            </select>
            <Button variant="secondary" className="whitespace-nowrap" onClick={() => act(holidaysApi.loadDefaults)}>
              เติมวันหยุดราชการ
            </Button>
          </>
        }
      />
      {error && <Alert>{error}</Alert>}
      {year === 2027 && <Alert kind="info">ครม. ยังไม่ประกาศวันหยุดราชการปี 2570 ครบถ้วน ตรวจอีกครั้งเมื่อประกาศ</Alert>}
      <Card>
        <form
          className="mb-4 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            act(async () => {
              await holidaysApi.create(date, name);
              setDate('');
              setName('');
            });
          }}
        >
          <input type="date" aria-label="วันที่" required className={`${inputClass} max-w-[180px]`} value={date} onChange={(e) => setDate(e.target.value)} />
          <input aria-label="ชื่อวันหยุด" placeholder="ชื่อวันหยุด" required maxLength={100} className={`${inputClass} max-w-xs`} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit">เพิ่ม</Button>
        </form>
        {!list && !error && <Spinner />}
        {list?.length === 0 && <EmptyState label="ยังไม่มีวันหยุดของปีนี้" />}
        <ul>
          {list?.map((h) => (
            <li key={h.id} className="flex items-center gap-4 border-t border-gray-100 py-1 text-sm">
              <span className="w-16">{formatDay(h.date)}</span>
              <span className="flex-1">{h.name}</span>
              <Button variant="ghost" onClick={() => act(() => holidaysApi.remove(h.id))}>
                ลบ
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
