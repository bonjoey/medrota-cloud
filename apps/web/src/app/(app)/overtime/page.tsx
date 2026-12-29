'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  positionLabel,
  ApiError,
  overtimeApi,
  usersApi,
  type OvertimeLine,
  type OvertimePolicy,
  type OvertimeRecordDetail,
  type UserRecord,
} from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { canManagePayroll, canReviewOvertime } from '@/lib/roles';
import { STATUS_LABELS, THAI_MONTHS, formatDateTime, formatDay, formatMoney } from '@/lib/overtime-format';
import { Alert, Badge, Button, Card, EmptyState, Field, Modal, PageHeader, Spinner, inputClass } from '@/components/ui';
import { OvertimeLinesTable } from '@/components/overtime-lines';
import { PeriodPicker, previousMonth, type Period } from '@/components/period-picker';

type Overview = Awaited<ReturnType<typeof overtimeApi.overview>>;
type Dialog = 'policy' | 'close' | 'adjustment' | null;
const messageOf = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** FR-A14, FR-R03, BP-04: คำนวณ ตรวจ อนุมัติ ปิดรอบ และส่งออกให้ Payroll */
export default function OvertimePage() {
  const { user } = useAuth();
  const [period, setPeriod] = useState<Period>(previousMonth);
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [openRecordId, setOpenRecordId] = useState<string | null>(null);

  const load = useCallback(
    () =>
      overtimeApi
        .overview(period.month, period.year)
        .then(setData)
        .catch((e) => setError(messageOf(e, 'โหลดข้อมูลไม่สำเร็จ'))),
    [period],
  );
  useEffect(() => {
    setData(null);
    setError(null);
    setNotice(null);
    load();
  }, [load]);

  if (!user) return null;
  if (!canReviewOvertime(user.role)) return <Alert>หน้านี้สำหรับหัวหน้าพยาบาลและผู้ดูแลระบบ</Alert>;

  const isAdmin = canManagePayroll(user.role);
  const closed = data?.period?.status === 'CLOSED';
  const records = data?.records ?? [];
  const approved = records.filter((r) => r.status === 'APPROVED' || r.status === 'LOCKED').length;
  const allApproved = records.length > 0 && approved === records.length;
  const total = records.reduce((s, r) => s + Number(r.otAmount), 0);

  async function run(action: () => Promise<string | void>, fallback: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      await load();
      if (message) setNotice(message);
    } catch (e) {
      setError(messageOf(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  const calculate = () =>
    run(async () => {
      const r = await overtimeApi.calculate(period.month, period.year);
      return `คำนวณแล้ว ${r.people} คน มี ${r.needsReview} คนที่ต้องตัดสินรายการ${r.reopened ? ` และ ${r.reopened} คนที่อนุมัติไปแล้วต้องตรวจใหม่เพราะข้อมูลเปลี่ยน` : ''}`;
    }, 'คำนวณไม่สำเร็จ');

  return (
    <div className="space-y-4">
      <PageHeader
        title="ตรวจและเบิก OT"
        description="คำนวณจากเวลาลงงานจริงเทียบกับตารางเวรที่ประกาศแล้ว"
        actions={<PeriodPicker value={period} onChange={setPeriod} />}
      />

      {isAdmin && (
        <div className="flex flex-wrap gap-2">
          {!closed && (
            <Button onClick={calculate} disabled={busy}>
              {data?.period?.lastCalculatedAt ? 'คำนวณใหม่' : 'คำนวณ OT'}
            </Button>
          )}
          {!closed && allApproved && (
            <Button onClick={() => setDialog('close')} disabled={busy}>
              ปิดรอบ
            </Button>
          )}
          {closed && (
            <>
              <Button disabled={busy} onClick={() => run(() => overtimeApi.download(period.month, period.year, 'xlsx'), 'ส่งออกไม่สำเร็จ')}>
                ส่งออก Excel
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => run(() => overtimeApi.download(period.month, period.year, 'csv'), 'ส่งออกไม่สำเร็จ')}>
                ส่งออก CSV
              </Button>
            </>
          )}
          {!closed && (
            <Button variant="secondary" onClick={() => setDialog('adjustment')}>
              เพิ่มรายการปรับปรุง
            </Button>
          )}
          <Button variant="secondary" onClick={() => setDialog('policy')}>
            หลักเกณฑ์และอัตรา
          </Button>
        </div>
      )}

      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {!data && !error && <Spinner />}

      {data && records.length === 0 && (
        <EmptyState label={isAdmin ? 'ยังไม่มีผลคำนวณของเดือนนี้ นำเข้าเวลาลงงานแล้วกด "คำนวณ OT"' : 'ยังไม่มีผลคำนวณของเดือนนี้'} />
      )}
      {data && records.length > 0 && (
        <>
          <p className="text-sm text-gray-600">
            {closed ? `ปิดรอบเมื่อ ${formatDateTime(data.period!.closedAt)}` : `อนุมัติแล้ว ${approved} จาก ${records.length} คน`}
            {' · '}ค่า OT รวม {formatMoney(total)} บาท
            {data.period?.lastCalculatedAt && ` · คำนวณล่าสุด ${formatDateTime(data.period.lastCalculatedAt)}`}
          </p>
          <Card className="overflow-x-auto p-0">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-3 py-2 font-medium">บุคลากร</th>
                  <th className="px-3 py-2 font-medium">หอผู้ป่วย</th>
                  <th className="px-3 py-2 text-right font-medium">แผน (ชม.)</th>
                  <th className="px-3 py-2 text-right font-medium">จริง (ชม.)</th>
                  <th className="px-3 py-2 text-right font-medium">OT (ชม.)</th>
                  <th className="px-3 py-2 text-right font-medium">บาท</th>
                  <th className="px-3 py-2 font-medium">สถานะ</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {records.map((r) => (
                  <tr key={r.id} className="border-t border-gray-100">
                    <td className="px-3 py-2">
                      {r.user.fullName}
                      <span className="block text-gray-500">
                        {r.user.employeeCode} · {positionLabel(r.positionLevel)}
                      </span>
                    </td>
                    <td className="px-3 py-2">{r.ward?.name ?? '–'}</td>
                    <td className="px-3 py-2 text-right">{r.plannedHours}</td>
                    <td className="px-3 py-2 text-right">{r.actualHours}</td>
                    <td className="px-3 py-2 text-right">{r.otHours}</td>
                    <td className="px-3 py-2 text-right">{formatMoney(r.otAmount)}</td>
                    <td className="px-3 py-2">
                      <Badge color={STATUS_LABELS[r.status].color}>{STATUS_LABELS[r.status].label}</Badge>
                      {r.unresolvedCount > 0 && <span className="block text-amber-800">ต้องตัดสิน {r.unresolvedCount} รายการ</span>}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button variant="secondary" onClick={() => setOpenRecordId(r.id)}>
                        {closed ? 'ดู' : 'ตรวจ'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}

      {data && data.adjustments.length > 0 && (
        <Card>
          <h2 className="mb-2 text-base font-semibold">รายการปรับปรุงที่จ่ายในรอบนี้</h2>
          <ul className="space-y-1 text-sm">
            {data.adjustments.map((a) => (
              <li key={a.id}>
                {a.user?.fullName} — จากรอบ {a.originalMonth}/{a.originalYear + 543}: {a.hoursDelta} ชม. {formatMoney(a.amountDelta)} บาท ({a.reason})
              </li>
            ))}
          </ul>
        </Card>
      )}

      {openRecordId && (
        <RecordPanel
          id={openRecordId}
          selfId={user.id}
          onClose={() => setOpenRecordId(null)}
          onChanged={load}
        />
      )}
      {dialog === 'policy' && <PolicyModal onClose={() => setDialog(null)} onSaved={() => { setDialog(null); setNotice('บันทึกหลักเกณฑ์แล้ว ต้องคำนวณใหม่จึงจะมีผล'); }} />}
      {dialog === 'adjustment' && <AdjustmentModal period={period} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load(); }} />}
      {dialog === 'close' && (
        <Modal title="ปิดรอบ" onClose={() => setDialog(null)}>
          <p className="text-sm">
            ปิดรอบ {THAI_MONTHS[period.month - 1]} {period.year + 543} รวม {records.length} คน {formatMoney(total)} บาท หลังปิดแล้วจะแก้ย้อนหลังไม่ได้
            ถ้าพบข้อผิดพลาดต้องลงเป็นรายการปรับปรุงในรอบถัดไป
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)}>
              ยกเลิก
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setDialog(null);
                run(async () => {
                  await overtimeApi.close(period.month, period.year);
                  return 'ปิดรอบแล้ว ส่งออกไฟล์ให้ Payroll ได้';
                }, 'ปิดรอบไม่สำเร็จ');
              }}
            >
              ยืนยันปิดรอบ
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function RecordPanel({ id, selfId, onClose, onChanged }: { id: string; selfId: string; onClose: () => void; onChanged: () => void }) {
  const [record, setRecord] = useState<OvertimeRecordDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [line, setLine] = useState<OvertimeLine | null>(null);
  const [otHours, setOtHours] = useState('0');
  const [reason, setReason] = useState('');
  const [returning, setReturning] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => overtimeApi.record(id).then(setRecord).catch((e) => setError(messageOf(e, 'โหลดข้อมูลไม่สำเร็จ'))),
    [id],
  );
  useEffect(() => {
    load();
  }, [load]);

  async function act(action: () => Promise<unknown>, closeAfter = false) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
      if (closeAfter) return onClose();
      await load();
      setLine(null);
      setReturning(false);
      setReason('');
    } catch (e) {
      setError(messageOf(e, 'บันทึกไม่สำเร็จ'));
    } finally {
      setBusy(false);
    }
  }

  const isSelf = record?.userId === selfId;
  const reviewable = !!record && !isSelf && (record.status === 'PENDING_REVIEW' || record.status === 'DISPUTED');
  const unresolved = record?.lines.filter((l) => l.needsReview && !l.resolvedAt).length ?? 0;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/40" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="ตรวจ OT รายบุคคล"
        className="flex h-full w-full max-w-4xl flex-col bg-white shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-gray-200 p-4">
          <div>
            <h2 className="text-lg font-semibold">{record?.user.fullName ?? 'กำลังโหลด...'}</h2>
            {record && (
              <p className="text-sm text-gray-600">
                {record.user.employeeCode} · อัตรา {formatMoney(String(Number(record.hourlyRate) * 8))} บาท/เวร (8 ชม.) · OT {record.otHours} ชม. · {formatMoney(record.otAmount)} บาท
              </p>
            )}
          </div>
          <Button variant="ghost" onClick={onClose}>
            ปิด
          </Button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {error && <Alert>{error}</Alert>}
          {record?.returnReason && <Alert kind="info">ส่งกลับมาตรวจ: {record.returnReason}</Alert>}
          {record?.explanationNote && <Alert kind="info">คำชี้แจงจากบุคลากร: {record.explanationNote}</Alert>}
          {isSelf && <Alert kind="info">นี่คือ OT ของคุณเอง ต้องให้ผู้อื่นเป็นผู้ตรวจและอนุมัติ</Alert>}
          {line && (
            <Card className="border border-gray-300">
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  act(() => overtimeApi.resolveLine(line.id, Math.round(Number(otHours) * 60), reason));
                }}
              >
                <p className="text-sm font-medium">ตัดสินรายการวันที่ {formatDay(line.workDate)}</p>
                <div className="grid gap-3 sm:grid-cols-[140px_1fr]">
                  <Field label="ให้ OT (ชม.)">
                    <input type="number" min={0} max={24} step={0.25} required className={inputClass} value={otHours} onChange={(e) => setOtHours(e.target.value)} />
                  </Field>
                  <Field label="เหตุผล">
                    <input className={inputClass} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} />
                  </Field>
                </div>
                <div className="flex gap-2">
                  <Button type="submit" disabled={busy}>
                    บันทึกผลตัดสิน
                  </Button>
                  <Button variant="ghost" onClick={() => setLine(null)}>
                    ยกเลิก
                  </Button>
                </div>
              </form>
            </Card>
          )}
          {!record && !error && <Spinner />}
          {record && (
            <OvertimeLinesTable
              lines={record.lines}
              renderAction={
                reviewable
                  ? (l) =>
                      l.kind === 'LEAVE' ? null : (
                        <Button
                          variant={l.needsReview && !l.resolvedAt ? 'secondary' : 'ghost'}
                          onClick={() => {
                            setLine(l);
                            setOtHours(String(Math.round((l.otMinutes / 60) * 100) / 100));
                            setReason(l.resolutionReason ?? '');
                          }}
                        >
                          {l.needsReview && !l.resolvedAt ? 'ตัดสิน' : 'แก้ OT'}
                        </Button>
                      )
                  : undefined
              }
            />
          )}
        </div>
        {record && !isSelf && record.status !== 'LOCKED' && (
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-gray-200 p-4">
            {reviewable && (
              <>
                {unresolved > 0 && <span className="text-sm text-amber-800">ยังต้องตัดสิน {unresolved} รายการก่อนอนุมัติ</span>}
                <Button disabled={busy || unresolved > 0} onClick={() => act(() => overtimeApi.approve(id), true)}>
                  อนุมัติ
                </Button>
              </>
            )}
            {record.status === 'APPROVED' &&
              (returning ? (
                <form
                  className="flex w-full gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    act(() => overtimeApi.returnForReview(id, reason));
                  }}
                >
                  <input aria-label="เหตุผลที่ส่งกลับ" placeholder="เหตุผลที่ส่งกลับ" className={inputClass} required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                  <Button type="submit" disabled={busy}>
                    ยืนยัน
                  </Button>
                </form>
              ) : (
                <Button variant="secondary" onClick={() => setReturning(true)}>
                  ส่งกลับมาตรวจใหม่
                </Button>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

const EMPTY_POLICY = {
  method: 'TICKED_SHIFT' as OvertimePolicy['method'],
  monthlyStandardHours: '',
  hourlyRateRn: '',
  hourlyRatePn: '',
  hourlyRateNa: '',
  hourlyRateStaff: '',
  withholdingTaxPercent: '7',
  graceMinutes: '15',
  minOtMinutes: '30',
  roundingMinutes: '30',
  midnightShiftNextDay: true,
};

/** วิธีติ๊กเวรกรอกเป็นบาทต่อเวร (8 ชม.) วิธีอื่นกรอกเป็นบาทต่อชั่วโมง ฐานข้อมูลเก็บต่อชั่วโมงเสมอ */
const rateUnit = (method: OvertimePolicy['method']) => (method === 'TICKED_SHIFT' ? 8 : 1);
const shown = (method: OvertimePolicy['method'], hourly: string) => String(Math.round(Number(hourly) * rateUnit(method) * 100) / 100);

function PolicyModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<typeof EMPTY_POLICY | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    overtimeApi
      .policy()
      .then(({ policy: p }) =>
        setForm(
          p
            ? {
                ...EMPTY_POLICY,
                method: p.method,
                monthlyStandardHours: p.monthlyStandardHours ?? '',
                hourlyRateRn: shown(p.method, p.hourlyRateRn),
                hourlyRatePn: shown(p.method, p.hourlyRatePn),
                hourlyRateNa: shown(p.method, p.hourlyRateNa),
                hourlyRateStaff: shown(p.method, p.hourlyRateStaff ?? p.hourlyRateNa),
                withholdingTaxPercent: p.withholdingTaxPercent,
                graceMinutes: String(p.graceMinutes),
                minOtMinutes: String(p.minOtMinutes),
                roundingMinutes: String(p.roundingMinutes),
                midnightShiftNextDay: p.midnightShiftNextDay,
              }
            : EMPTY_POLICY,
        ),
      )
      .catch((e) => setError(messageOf(e, 'โหลดหลักเกณฑ์ไม่สำเร็จ')));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      await overtimeApi.savePolicy({
        method: form.method,
        ...(form.method === 'MONTHLY_THRESHOLD' ? { monthlyStandardHours: Number(form.monthlyStandardHours) } : {}),
        hourlyRateRn: Math.round((Number(form.hourlyRateRn) / rateUnit(form.method)) * 1000) / 1000,
        hourlyRatePn: Math.round((Number(form.hourlyRatePn) / rateUnit(form.method)) * 1000) / 1000,
        hourlyRateNa: Math.round((Number(form.hourlyRateNa) / rateUnit(form.method)) * 1000) / 1000,
        hourlyRateStaff: Math.round((Number(form.hourlyRateStaff) / rateUnit(form.method)) * 1000) / 1000,
        withholdingTaxPercent: Number(form.withholdingTaxPercent),
        graceMinutes: Number(form.graceMinutes),
        minOtMinutes: Number(form.minOtMinutes),
        roundingMinutes: Number(form.roundingMinutes),
        midnightShiftNextDay: form.midnightShiftNextDay,
      });
      onSaved();
    } catch (err) {
      setError(messageOf(err, 'บันทึกไม่สำเร็จ'));
      setSaving(false);
    }
  }

  /** เปลี่ยนวิธีแล้วหน่วยเปลี่ยน แปลงตัวเลขที่กรอกไว้ให้เป็นเงินเท่าเดิม */
  function changeMethod(method: OvertimePolicy['method']) {
    const convert = (v: string) => (v === '' ? '' : String(Math.round((Number(v) / rateUnit(form!.method)) * rateUnit(method) * 1000) / 1000));
    setForm({
      ...form!,
      method,
      hourlyRateRn: convert(form!.hourlyRateRn),
      hourlyRatePn: convert(form!.hourlyRatePn),
      hourlyRateNa: convert(form!.hourlyRateNa),
      hourlyRateStaff: convert(form!.hourlyRateStaff),
    });
  }

  const numberField = (key: keyof typeof EMPTY_POLICY, label: string, step = '1', min = '0') => (
    <Field label={label}>
      <input
        type="number"
        step={step}
        min={min}
        required
        className={inputClass}
        value={form![key] as string}
        onChange={(e) => setForm({ ...form!, [key]: e.target.value })}
      />
    </Field>
  );

  return (
    <Modal title="หลักเกณฑ์และอัตรา OT" onClose={onClose}>
      {!form && !error && <Spinner />}
      {error && <Alert>{error}</Alert>}
      {form && (
        <form onSubmit={save} className="space-y-4">
          <Field label="วิธีนับ OT">
            <select className={inputClass} value={form.method} onChange={(e) => changeMethod(e.target.value as OvertimePolicy['method'])}>
              <option value="TICKED_SHIFT">เฉพาะเวรที่ติ๊ก OT ในตารางเวร (จ่ายเต็มเวร)</option>
              <option value="AFTER_SHIFT">เวลาที่ทำเกินเวลาเลิกเวร</option>
              <option value="MONTHLY_THRESHOLD">ชั่วโมงทั้งเดือนส่วนที่เกินมาตรฐาน</option>
            </select>
          </Field>
          {form.method === 'MONTHLY_THRESHOLD' && numberField('monthlyStandardHours', 'ชั่วโมงมาตรฐานต่อเดือน', '0.5', '1')}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {numberField('hourlyRateRn', `RN (บาท/${rateUnit(form.method) === 8 ? 'เวร' : 'ชม.'})`, 'any', '0.01')}
            {numberField('hourlyRatePn', `PN (บาท/${rateUnit(form.method) === 8 ? 'เวร' : 'ชม.'})`, 'any', '0.01')}
            {numberField('hourlyRateNa', `NA (บาท/${rateUnit(form.method) === 8 ? 'เวร' : 'ชม.'})`, 'any', '0.01')}
            {numberField('hourlyRateStaff', `จนท. (บาท/${rateUnit(form.method) === 8 ? 'เวร' : 'ชม.'})`, 'any', '0.01')}
          </div>
          <p className="text-sm text-gray-500">
            {form.method === 'TICKED_SHIFT'
              ? 'ค่า OT = จำนวนเวรที่ติ๊ก × อัตรานี้ เท่ากันทุกประเภทเวร (1 เวร = 8 ชม.) อยู่ต่อหลังเลิกเวรไม่นับ'
              : 'ค่า OT = ชั่วโมง × อัตรานี้ × ตัวคูณของประเภทเวร'}
          </p>
          {numberField('withholdingTaxPercent', 'ภาษีหัก ณ ที่จ่าย (%)', '0.01')}
          <div className="grid grid-cols-3 items-end gap-3">
            {numberField('graceMinutes', 'ผ่อนผันสาย (นาที)')}
            {numberField('minOtMinutes', 'OT ขั้นต่ำ (นาที)')}
            <Field label="ปัดลงทุก (นาที)">
              <select className={inputClass} value={form.roundingMinutes} onChange={(e) => setForm({ ...form, roundingMinutes: e.target.value })}>
                {[1, 5, 10, 15, 30, 60].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="เวรดึก 00:00–08:00 ที่ลงในตารางวันที่ 1 หมายถึง">
            <select
              className={inputClass}
              value={form.midnightShiftNextDay ? 'next' : 'same'}
              onChange={(e) => setForm({ ...form, midnightShiftNextDay: e.target.value === 'next' })}
            >
              <option value="next">เช้ามืดของวันที่ 2 (ต่อจากคืนวันที่ 1)</option>
              <option value="same">เช้ามืดของวันที่ 1</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={saving}>
              บันทึก
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function AdjustmentModal({ period, onClose, onSaved }: { period: Period; onClose: () => void; onSaved: () => void }) {
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [userId, setUserId] = useState('');
  const [original, setOriginal] = useState<Period>(() => previousMonth(new Date(period.year, period.month - 1, 1)));
  const [hoursDelta, setHoursDelta] = useState('');
  const [amountDelta, setAmountDelta] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    usersApi.list().then(setUsers).catch(() => setError('โหลดรายชื่อไม่สำเร็จ'));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await overtimeApi.createAdjustment({
        userId,
        originalMonth: original.month,
        originalYear: original.year,
        ...period,
        hoursDelta: Number(hoursDelta),
        amountDelta: Number(amountDelta),
        reason,
      });
      onSaved();
    } catch (err) {
      setError(messageOf(err, 'บันทึกไม่สำเร็จ'));
      setSaving(false);
    }
  }

  return (
    <Modal title="เพิ่มรายการปรับปรุง" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <p className="text-sm text-gray-600">
          ใช้แก้ยอดของรอบที่ปิดแล้ว โดยจ่ายหรือหักในรอบ {THAI_MONTHS[period.month - 1]} {period.year + 543}
        </p>
        <Field label="บุคลากร">
          <select className={inputClass} required value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">เลือกบุคลากร</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.employeeCode} {u.fullName}
              </option>
            ))}
          </select>
        </Field>
        <Field label="รอบเดิมที่ผิดพลาด">
          <PeriodPicker value={original} onChange={setOriginal} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="ชั่วโมง (ติดลบ = หัก)">
            <input type="number" step="0.01" required className={inputClass} value={hoursDelta} onChange={(e) => setHoursDelta(e.target.value)} />
          </Field>
          <Field label="บาท (ติดลบ = หัก)">
            <input type="number" step="0.01" required className={inputClass} value={amountDelta} onChange={(e) => setAmountDelta(e.target.value)} />
          </Field>
        </div>
        <Field label="เหตุผล">
          <textarea className={inputClass} rows={2} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            ยกเลิก
          </Button>
          <Button type="submit" disabled={saving}>
            บันทึก
          </Button>
        </div>
      </form>
    </Modal>
  );
}
