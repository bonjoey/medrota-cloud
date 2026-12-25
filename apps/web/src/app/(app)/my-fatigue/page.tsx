'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, fatigueApi } from '@/lib/api-client';
import { formatDay } from '@/lib/overtime-format';
import { ALERT_STATUS, LEVELS, USAGE_NOTE } from '@/lib/fatigue-format';
import { Alert, Badge, Button, Card, EmptyState, Field, PageHeader, Spinner, inputClass } from '@/components/ui';
import { PeriodPicker, type Period } from '@/components/period-picker';

type Mine = Awaited<ReturnType<typeof fatigueApi.mine>>;
const thisMonth = (): Period => ({ month: new Date().getMonth() + 1, year: new Date().getFullYear() });

/** FR-AI03: เจ้าตัวเห็นคะแนน ที่มา และขอทบทวนได้ (สิทธิในการโต้แย้ง) */
export default function MyFatiguePage() {
  const [period, setPeriod] = useState(thisMonth);
  const [data, setData] = useState<Mine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);

  const load = useCallback(
    () =>
      fatigueApi
        .mine(period.month, period.year)
        .then(setData)
        .catch((e) => setError(e instanceof ApiError ? e.message : 'โหลดข้อมูลไม่สำเร็จ')),
    [period],
  );
  useEffect(() => {
    setData(null);
    setError(null);
    load();
  }, [load]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      await fatigueApi.requestReview(period.month, period.year, note);
      setNote('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ส่งคำขอไม่สำเร็จ');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="ความเหนื่อยล้าของฉัน"
        description="คำนวณจากตารางเวรและเวลาลงงาน มีเพียงคุณและหัวหน้าตึกที่เห็นคะแนนนี้"
        actions={<PeriodPicker value={period} onChange={setPeriod} />}
      />
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner />}
      {data && data.scores.length === 0 && <EmptyState label="ยังไม่มีคะแนนของเดือนนี้" />}
      {data && data.scores.length > 0 && (
        <>
          {data.alert ? (
            <Alert kind="info">
              <p className="font-medium">
                {LEVELS[data.alert.riskLevel].label} ช่วงวันที่ {formatDay(data.alert.peakDate)} — {ALERT_STATUS[data.alert.status]}
              </p>
              <p>{data.alert.causes.join(', ')}</p>
              {data.alert.decisionReason && <p>หัวหน้าบันทึกไว้ว่า: {data.alert.decisionReason}</p>}
            </Alert>
          ) : (
            <Alert kind="success">เดือนนี้ไม่มีวันที่เกินเกณฑ์เตือน</Alert>
          )}
          <Card>
            <ul className="space-y-2">
              {data.scores.map((s) => (
                <li key={s.scoreDate} className="grid grid-cols-[56px_1fr_36px_84px] items-center gap-2 text-sm">
                  <span>{formatDay(s.scoreDate)}</span>
                  <span className="h-2 rounded-full bg-gray-100">
                    <span className="block h-2 rounded-full" style={{ width: `${s.score}%`, background: LEVELS[s.riskLevel].color }} />
                  </span>
                  <span className="text-right tabular-nums">{s.score}</span>
                  <span className="justify-self-start">
                    <Badge color={LEVELS[s.riskLevel].color}>{LEVELS[s.riskLevel].label}</Badge>
                  </span>
                </li>
              ))}
            </ul>
            {data.scores.some((s) => s.isEstimate) && (
              <p className="mt-3 text-sm text-gray-500">บางวันเป็นค่าประมาณจากตารางเวร เพราะยังไม่มีเวลาลงงานจริง</p>
            )}
          </Card>
          <Card>
            <form onSubmit={send} className="space-y-3">
              <Field label="ข้อมูลไม่ตรงกับที่ทำงานจริง? ขอให้หัวหน้าทบทวน">
                <textarea className={inputClass} rows={2} maxLength={500} required value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <Button type="submit" disabled={sending || !note.trim()}>
                ส่งคำขอทบทวน
              </Button>
            </form>
            {data.reviews.length > 0 && (
              <ul className="mt-4 space-y-2 text-sm">
                {data.reviews.map((r) => (
                  <li key={r.id}>
                    <p>คุณขอ: {r.note}</p>
                    <p className="text-gray-600">{r.response ? `หัวหน้าตอบ: ${r.response}` : 'รอหัวหน้าตอบ'}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
      <p className="text-sm text-gray-500">{USAGE_NOTE}</p>
    </div>
  );
}
