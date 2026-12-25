'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, overtimeApi } from '@/lib/api-client';
import { STATUS_LABELS, formatMoney } from '@/lib/overtime-format';
import { Alert, Badge, Button, Card, EmptyState, Field, PageHeader, Spinner, inputClass } from '@/components/ui';
import { OvertimeLinesTable } from '@/components/overtime-lines';
import { PeriodPicker, previousMonth } from '@/components/period-picker';

type Mine = Awaited<ReturnType<typeof overtimeApi.mine>>;

/** FR-U06, FR-U07, BP-04 ขั้นที่ 3 */
export default function MyOvertimePage() {
  const [period, setPeriod] = useState(previousMonth);
  const [data, setData] = useState<Mine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  const load = useCallback(
    () =>
      overtimeApi
        .mine(period.month, period.year)
        .then((d) => {
          setData(d);
          setNote(d.record?.explanationNote ?? '');
        })
        .catch((e) => setError(e instanceof ApiError ? e.message : 'โหลดข้อมูลไม่สำเร็จ')),
    [period],
  );

  useEffect(() => {
    setData(null);
    setError(null);
    setSent(false);
    load();
  }, [load]);

  async function explain(e: React.FormEvent) {
    e.preventDefault();
    if (!data?.record) return;
    setSending(true);
    setError(null);
    try {
      await overtimeApi.explain(data.record.id, note);
      await load();
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ส่งคำชี้แจงไม่สำเร็จ');
    } finally {
      setSending(false);
    }
  }

  const record = data?.record;
  const open = data?.period?.status === 'OPEN';
  return (
    <div className="space-y-4">
      <PageHeader
        title="OT ของฉัน"
        description="เทียบเวรตามตารางกับเวลาลงงานจริง และสถานะการเบิก OT"
        actions={<PeriodPicker value={period} onChange={setPeriod} />}
      />
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner />}
      {data && !record && <EmptyState label="ยังไม่มีผลคำนวณ OT ของเดือนนี้" />}
      {record && (
        <>
          <Card>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
              <Stat label="ชั่วโมงตามแผน" value={record.plannedHours} />
              <Stat label="ชั่วโมงจริง" value={record.actualHours} />
              <Stat label="OT (ชม.)" value={record.otHours} />
              <Stat label="ค่า OT (บาท)" value={formatMoney(record.otAmount)} />
              <Badge color={STATUS_LABELS[record.status].color}>{STATUS_LABELS[record.status].label}</Badge>
            </div>
          </Card>
          {data.adjustments.map((a) => (
            <Alert key={a.id} kind="info">
              ปรับปรุงจากรอบ {a.originalMonth}/{a.originalYear + 543}: {a.hoursDelta} ชม. {formatMoney(a.amountDelta)} บาท —{' '}
              {a.reason}
            </Alert>
          ))}
          <Card className="p-0">
            <OvertimeLinesTable lines={record.lines} />
          </Card>
          {open ? (
            <Card>
              <form onSubmit={explain} className="space-y-3">
                <Field label="เวลาไม่ตรงกับความจริง? ชี้แจงให้หัวหน้าตรวจ">
                  <textarea
                    className={inputClass}
                    rows={3}
                    maxLength={500}
                    required
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </Field>
                {sent && <Alert kind="success">ส่งคำชี้แจงแล้ว หัวหน้าจะตรวจก่อนอนุมัติ</Alert>}
                <Button type="submit" disabled={sending || !note.trim()}>
                  ส่งคำชี้แจง
                </Button>
              </form>
            </Card>
          ) : (
            <p className="text-sm text-gray-500">
              รอบนี้ปิดแล้ว ถ้าพบข้อผิดพลาด แจ้งหัวหน้าเพื่อทำรายการปรับปรุงในรอบถัดไป
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-sm text-gray-500">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}
