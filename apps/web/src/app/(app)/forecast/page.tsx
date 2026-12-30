'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  forecastApi,
  shiftTypesApi,
  type CensusImportResult,
  type ForecastDetail,
  type ForecastWard,
  type ShiftType,
  type StaffingStandardPayload,
} from '@/lib/api-client';
import { sizeOfShift } from '@/lib/shift-style';
import { useAuth } from '@/lib/auth-context';
import { canManagePayroll, canReviewOvertime } from '@/lib/roles';
import { THAI_MONTHS, formatDay } from '@/lib/overtime-format';
import { ForecastChart } from '@/components/line-chart';
import { Alert, Button, Card, EmptyState, Field, Modal, PageHeader, Spinner, inputClass } from '@/components/ui';

const messageOf = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const DEMO_NOTE = 'ใช้ข้อมูลจำลอง ไม่ใช่ข้อมูลผู้ป่วยจริง ห้ามใช้ตัดสินใจอัตรากำลัง';

/** INT-06 (ผ่านไฟล์), FR-AI02, FR-R05 */
export default function ForecastPage() {
  const { user } = useAuth();
  const [wards, setWards] = useState<ForecastWard[] | null>(null);
  const [wardId, setWardId] = useState('');
  const [detail, setDetail] = useState<ForecastDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'standard' | 'import' | null>(null);

  const loadWards = useCallback(
    () =>
      forecastApi
        .wards()
        .then((list) => {
          setWards(list);
          setWardId((id) => id || (list[0]?.wardId ?? ''));
        })
        .catch((e) => setError(messageOf(e, 'โหลดข้อมูลไม่สำเร็จ'))),
    [],
  );
  const loadDetail = useCallback(async () => {
    if (!wardId) return;
    try {
      setDetail(await forecastApi.detail(wardId));
    } catch (e) {
      setError(messageOf(e, 'โหลดผลคาดการณ์ไม่สำเร็จ'));
    }
  }, [wardId]);
  useEffect(() => {
    loadWards();
  }, [loadWards]);
  useEffect(() => {
    setDetail(null);
    loadDetail();
  }, [loadDetail]);

  if (!user) return null;
  if (!canReviewOvertime(user.role)) return <Alert>หน้านี้สำหรับหัวหน้าพยาบาลและผู้ดูแลระบบ</Alert>;
  const isAdmin = canManagePayroll(user.role);
  const ward = wards?.find((w) => w.wardId === wardId);

  async function run(targets: ForecastWard[]) {
    setError(null);
    setNotice(null);
    const failed: string[] = [];
    for (const [i, w] of targets.entries()) {
      setProgress(`กำลังคาดการณ์ ${w.wardName} (${i + 1}/${targets.length})`);
      try {
        await forecastApi.run(w.wardId);
      } catch (e) {
        failed.push(`${w.wardName}: ${messageOf(e, 'ไม่สำเร็จ')}`);
      }
    }
    setProgress(null);
    if (failed.length) setError(failed.join(' · '));
    if (failed.length < targets.length) setNotice(`คาดการณ์เสร็จ ${targets.length - failed.length} หอ`);
    await loadDetail();
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="คาดการณ์กำลังคน"
        description="คาดการณ์ผู้ป่วยล่วงหน้า 60 วัน และจำนวนพยาบาลที่ต้องใช้"
        actions={
          <select aria-label="หอผู้ป่วย" className={`${inputClass} w-60`} value={wardId} onChange={(e) => setWardId(e.target.value)}>
            {wards?.map((w) => (
              <option key={w.wardId} value={w.wardId}>
                {w.wardName}
              </option>
            ))}
          </select>
        }
      />
      {isAdmin && wards && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={!!progress || !ward} onClick={() => ward && run([ward])}>
            คาดการณ์หอนี้
          </Button>
          <Button variant="secondary" disabled={!!progress} onClick={() => run(wards)}>
            คาดการณ์ทุกหอ
          </Button>
          <Button variant="secondary" onClick={() => setDialog('import')}>
            นำเข้าข้อมูลผู้ป่วย
          </Button>
          <Button variant="secondary" disabled={!ward} onClick={() => setDialog('standard')}>
            เกณฑ์อัตรากำลัง
          </Button>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {progress && <Spinner label={progress} />}
      {ward && (
        <p className="text-sm text-gray-600">
          {ward.census.days > 0
            ? `ข้อมูลผู้ป่วย ${ward.census.days} วัน ถึง ${formatDay(ward.census.to!)}`
            : 'ยังไม่มีข้อมูลผู้ป่วยของหอนี้'}
          {!ward.standard && ' · ยังไม่ได้ตั้งเกณฑ์อัตรากำลัง'}
        </p>
      )}
      {!detail && !error && <Spinner />}
      {detail && !detail.run && <EmptyState label="ยังไม่มีผลคาดการณ์ของหอนี้" />}
      {detail?.run && <Result detail={detail} run={detail.run} />}

      {dialog === 'standard' && ward && (
        <StandardModal
          ward={ward}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setNotice('บันทึกเกณฑ์แล้ว ต้องคาดการณ์ใหม่จึงจะมีผล');
            loadWards();
          }}
        />
      )}
      {dialog === 'import' && (
        <ImportModal
          onClose={() => setDialog(null)}
          onSaved={() => {
            setNotice('นำเข้าข้อมูลแล้ว ต้องคาดการณ์ใหม่จึงจะมีผล');
            loadWards();
          }}
        />
      )}
    </div>
  );
}

function Result({ detail, run }: { detail: ForecastDetail; run: NonNullable<ForecastDetail['run']> }) {
  const m = run.metrics;
  const [shiftNames, setShiftNames] = useState<Record<string, string>>({});
  useEffect(() => {
    shiftTypesApi.list().then((list) => setShiftNames(Object.fromEntries(list.map((s) => [s.code, s.name])))).catch(() => undefined);
  }, []);
  const better = m.mape !== null && m.baseline_mape ? Math.round((1 - m.mape / m.baseline_mape) * 100) : null;
  const usesModel = run.modelVersion.startsWith('lightgbm');
  const factors = Object.entries(run.featureImportance)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);
  return (
    <>
      {run.usesDemoData && <Alert>{DEMO_NOTE}</Alert>}
      {run.warnings.map((w) => (
        <Alert key={w} kind="info">
          {w}
        </Alert>
      ))}
      <Card>
        <ForecastChart
          points={[
            ...detail.history.map((h) => ({ date: h.date, actual: h.adc })),
            ...run.points
              .filter((p) => p.date.slice(0, 10) > (detail.history[detail.history.length - 1]?.date ?? ''))
              .map((p) => ({ date: p.date.slice(0, 10), p50: Number(p.p50), p90: Number(p.p90) })),
          ]}
        />
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-2 text-base font-semibold">กำลังคนที่ต้องใช้เทียบกับที่มี</h2>
          <table className="w-full text-sm">
            <thead className="text-left text-gray-600">
              <tr>
                <th className="py-1 font-medium">เดือน</th>
                <th className="py-1 font-medium">ระดับ</th>
                <th className="py-1 text-right font-medium">ต้องใช้ (คน)</th>
                <th className="py-1 text-right font-medium">มี</th>
                <th className="py-1 text-right font-medium">ส่วนต่าง</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {detail.gap.flatMap((g) =>
                g.levels.map((l, i) => (
                  <tr key={`${g.year}-${g.month}-${l.level}`} className={i === 0 ? 'border-t border-gray-200' : ''}>
                    <td className="py-1">
                      {i === 0 && THAI_MONTHS[g.month - 1]}
                      {i === 1 && g.coveredDays < g.daysInMonth && <span className="text-gray-500">คาดการณ์ {g.coveredDays} วัน</span>}
                    </td>
                    <td className="py-1">{l.level}</td>
                    <td className="py-1 text-right">{l.needed}</td>
                    <td className="py-1 text-right">{l.available}</td>
                    <td className={`py-1 text-right ${l.gap < 0 ? 'font-medium text-risk-critical' : ''}`}>
                      {l.gap < 0 ? `ขาด ${Math.abs(l.gap)}` : `เกิน ${l.gap}`}
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </Card>
        <Card>
          <h2 className="mb-2 text-base font-semibold">เชื่อได้แค่ไหน</h2>
          <dl className="space-y-2 text-sm">
            <Row label="วิธีที่ใช้" value={usesModel ? 'LightGBM' : 'ค่าเฉลี่ย 4 สัปดาห์'} />
            <Row label="คลาดเคลื่อนเฉลี่ย (ทดสอบย้อนหลัง 30 วัน)" value={m.mape === null ? 'ยังวัดไม่ได้' : `${m.mape}% (เกณฑ์ไม่เกิน ${m.target_mape}%)`} />
            {usesModel && better !== null && <Row label="แม่นกว่าค่าเฉลี่ย 4 สัปดาห์" value={`${better}%`} />}
            <Row label="วันที่ผู้ป่วยไม่เกินค่า P90" value={m.p90_coverage === null ? 'ยังวัดไม่ได้' : `${m.p90_coverage}% (เกณฑ์ 90%)`} />
          </dl>
          {factors.length > 0 && (
            <>
              <h3 className="mb-1 mt-4 text-sm font-medium">ปัจจัยที่มีผลมากที่สุด</h3>
              <ul className="space-y-1 text-sm">
                {factors.map(([name, share]) => (
                  <li key={name} className="flex justify-between">
                    <span>{name}</span>
                    <span className="tabular-nums">{Math.round(share * 100)}%</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {detail.accuracy.length > 0 && (
            <>
              <h3 className="mb-1 mt-4 text-sm font-medium">เทียบกับผู้ป่วยจริงหลังคาดการณ์</h3>
              <ul className="space-y-1 text-sm">
                {detail.accuracy.map((a) => (
                  <li key={a.month} className="flex justify-between tabular-nums">
                    <span>
                      {a.month} ({a.days} วัน)
                    </span>
                    <span>คลาดเคลื่อน {a.mape}%</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>
      <details className="rounded-xl bg-white p-4 shadow-sm">
        <summary className="cursor-pointer text-sm font-medium">ตัวเลขรายวันและจำนวนคนต่อเวร</summary>
        <div className="mt-3 max-h-96 overflow-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-3 py-2 font-medium">วันที่</th>
                <th className="px-3 py-2 text-right font-medium">P50</th>
                <th className="px-3 py-2 text-right font-medium">P90</th>
                {Object.keys(run.points[0]?.required ?? {}).map((c) => (
                  <th key={c} className="px-3 py-2 font-medium">
                    {shiftNames[c] ?? c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {run.points.map((p) => (
                <tr key={p.date} className="border-t border-gray-100">
                  <td className="px-3 py-2">{formatDay(p.date)}</td>
                  <td className="px-3 py-2 text-right">{p.p50}</td>
                  <td className="px-3 py-2 text-right">{p.p90}</td>
                  {Object.entries(p.required).map(([c, n]) => (
                    <td key={c} className="px-3 py-2">
                      RN {n.RN} · PN {n.PN} · NA {n.NA}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-gray-600">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

const SUGGESTED: Record<string, { ratio: number; mix: [number, number, number]; plan: 'P50' | 'P90' }> = {
  ICU: { ratio: 2, mix: [90, 10, 0], plan: 'P90' },
  ER: { ratio: 4, mix: [65, 20, 15], plan: 'P90' },
  GENERAL: { ratio: 6, mix: [60, 25, 15], plan: 'P50' },
  OTHER: { ratio: 6, mix: [60, 25, 15], plan: 'P50' },
};

function StandardModal({ ward, onClose, onSaved }: { ward: ForecastWard; onClose: () => void; onSaved: () => void }) {
  const [shifts, setShifts] = useState<ShiftType[]>([]);
  const [form, setForm] = useState<StaffingStandardPayload>(() => {
    const s = SUGGESTED[ward.wardType];
    const current = ward.standard;
    return {
      beds: current?.beds ?? 30,
      patientsPerNurse: current?.patientsPerNurse ?? {},
      skillMixRn: current?.skillMixRn ?? s.mix[0],
      skillMixPn: current?.skillMixPn ?? s.mix[1],
      skillMixNa: current?.skillMixNa ?? s.mix[2],
      minPerShift: current?.minPerShift ?? 2,
      planLevel: current?.planLevel ?? s.plan,
      monthlyHoursPerFte: current?.monthlyHoursPerFte ?? 176,
    };
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    shiftTypesApi
      .list()
      .then((all) => {
        // เกณฑ์ตั้งต่อเวร 8 ชม. ส่วนเวร 12 ชม. นับจากช่วงเวลาที่ครอบคลุม
        const short = all.filter((s) => sizeOfShift(s) === 8);
        const list = short.length > 0 ? short : all;
        setShifts(list);
        setForm((f) => ({
          ...f,
          patientsPerNurse: Object.fromEntries(list.map((s) => [s.code, f.patientsPerNurse[s.code] ?? SUGGESTED[ward.wardType].ratio])),
        }));
      })
      .catch((e) => setError(messageOf(e, 'โหลดประเภทเวรไม่สำเร็จ')));
  }, [ward.wardType]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await forecastApi.saveStandard(ward.wardId, form);
      onSaved();
    } catch (err) {
      setError(messageOf(err, 'บันทึกไม่สำเร็จ'));
      setSaving(false);
    }
  }
  const number = (label: string, value: number, set: (n: number) => void, step = 1, min = 0) => (
    <Field label={label}>
      <input type="number" className={inputClass} required min={min} step={step} value={value} onChange={(e) => set(Number(e.target.value))} />
    </Field>
  );

  return (
    <Modal title={`เกณฑ์อัตรากำลัง — ${ward.wardName}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {!ward.standard && <Alert kind="info">ตัวเลขที่เติมให้เป็นค่าเริ่มต้น กรุณาแก้ให้ตรงกับเกณฑ์ของโรงพยาบาล</Alert>}
        <div>
          <p className="mb-1 text-sm font-medium text-gray-700">ผู้ป่วยต่อพยาบาล 1 คน</p>
          <div className="grid grid-cols-3 gap-3">
            {shifts.map((s) => (
              <div key={s.code}>
                {number(s.name, form.patientsPerNurse[s.code] ?? 6, (n) => setForm({ ...form, patientsPerNurse: { ...form.patientsPerNurse, [s.code]: n } }), 0.5, 0.5)}
              </div>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1 text-sm font-medium text-gray-700">สัดส่วนทีม (รวม 100%)</p>
          <div className="grid grid-cols-3 gap-3">
            {number('RN (%)', form.skillMixRn, (n) => setForm({ ...form, skillMixRn: n }))}
            {number('PN (%)', form.skillMixPn, (n) => setForm({ ...form, skillMixPn: n }))}
            {number('NA (%)', form.skillMixNa, (n) => setForm({ ...form, skillMixNa: n }))}
          </div>
        </div>
        <div className="grid grid-cols-3 items-end gap-3">
          {number('จำนวนเตียง', form.beds, (n) => setForm({ ...form, beds: n }), 1, 1)}
          {number('ขั้นต่ำต่อเวร', form.minPerShift, (n) => setForm({ ...form, minPerShift: n }), 1, 1)}
          {number('ชม./คน/เดือน', form.monthlyHoursPerFte, (n) => setForm({ ...form, monthlyHoursPerFte: n }), 1, 80)}
        </div>
        <Field label="วางแผนเผื่อระดับไหน">
          <select className={inputClass} value={form.planLevel} onChange={(e) => setForm({ ...form, planLevel: e.target.value as 'P50' | 'P90' })}>
            <option value="P50">P50 ค่ากลาง เรียกคนเสริมเมื่อผู้ป่วยมาก</option>
            <option value="P90">P90 เผื่อวันที่ผู้ป่วยมาก เหมาะกับ ICU และ ER</option>
          </select>
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            ยกเลิก
          </Button>
          <Button type="submit" disabled={saving || shifts.length === 0}>
            บันทึก
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ImportModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<CensusImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(target: File, dryRun: boolean) {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await forecastApi.importCensus(target, dryRun));
      if (!dryRun) onSaved();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 413 ? 'ไฟล์ใหญ่เกิน 4 MB' : messageOf(e, 'อ่านไฟล์ไม่สำเร็จ'));
    } finally {
      setBusy(false);
    }
  }
  const changes = result ? result.createdRows + result.updatedRows : 0;

  return (
    <Modal title="นำเข้าข้อมูลผู้ป่วยจาก HIS" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-gray-600">
          ไฟล์ .xlsx หรือ .csv มีคอลัมน์ หอผู้ป่วย, วันที่, ผู้ป่วยเฉลี่ย และถ้ามี นัดรับผู้ป่วย ชื่อหอต้องตรงกับในระบบ ควรย้อนหลังอย่างน้อย 24 เดือน
        </p>
        <input
          type="file"
          accept=".xlsx,.csv"
          aria-label="เลือกไฟล์ข้อมูลผู้ป่วย"
          className="text-sm"
          onChange={(e) => {
            const next = e.target.files?.[0] ?? null;
            setFile(next);
            if (next) send(next, true);
          }}
        />
        {busy && <Spinner label="กำลังอ่านไฟล์..." />}
        {error && <Alert>{error}</Alert>}
        {result?.hasDemoData && <Alert>ไฟล์นี้เป็นข้อมูลจำลอง</Alert>}
        {result && (
          <Alert kind={result.dryRun ? 'info' : 'success'}>
            {result.dryRun ? 'ผลตรวจไฟล์ (ยังไม่บันทึก): ' : 'บันทึกแล้ว: '}
            ใหม่ {result.createdRows} · แก้ไข {result.updatedRows} · เหมือนเดิม {result.unchangedRows} · ผิดพลาด {result.errorRows} แถว
          </Alert>
        )}
        {result && result.errors.length > 0 && (
          <ul className="max-h-40 overflow-auto text-sm">
            {result.errors.map((e, i) => (
              <li key={i}>
                แถว {e.row} {e.wardName}: {e.message}
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            ปิด
          </Button>
          {result?.dryRun && file && (
            <Button disabled={changes === 0 || busy} onClick={() => send(file, false)}>
              {changes > 0 ? `บันทึก ${changes} แถว` : 'ไม่มีข้อมูลใหม่'}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
