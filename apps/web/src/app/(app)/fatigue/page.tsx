'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChartPieIcon } from '@heroicons/react/24/outline';
import {
  ApiError,
  fatigueApi,
  type FatiguePerson,
  type FatigueThresholds,
  type FatigueWardSummary,
  type WardType,
} from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { canReviewOvertime } from '@/lib/roles';
import { formatDay } from '@/lib/overtime-format';
import { ALERT_STATUS, LEVELS, USAGE_NOTE } from '@/lib/fatigue-format';
import { Alert, Badge, Button, Card, EmptyState, Field, Modal, PageHeader, Spinner, inputClass } from '@/components/ui';
import { WorkloadPanel } from '@/components/workload-panel';
import { PeriodPicker, type Period } from '@/components/period-picker';

const messageOf = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** FR-R04, BP-05: หัวหน้าตึกเห็นรายบุคคลใน Ward ของตน ผู้ดูแลระบบเห็นเฉพาะจำนวนรวม */
export default function FatiguePage() {
  const { user } = useAuth();
  const [period, setPeriod] = useState<Period>(() => ({ month: new Date().getMonth() + 1, year: new Date().getFullYear() }));
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [policyOpen, setPolicyOpen] = useState(false);

  if (!user) return null;
  if (!canReviewOvertime(user.role)) return <Alert>หน้านี้สำหรับหัวหน้าพยาบาลและผู้ดูแลระบบ</Alert>;
  const isHead = user.role === 'HEAD_NURSE';

  async function calculate() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await fatigueApi.calculate(period.month, period.year);
      setNotice(`คำนวณแล้ว ${r.people} คน เกินเกณฑ์ ${r.atRisk} คน`);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(messageOf(e, 'คำนวณไม่สำเร็จ'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="รายงาน/วิเคราะห์ความเหนื่อยล้า"
        icon={ChartPieIcon}
        description={isHead ? 'ดูว่าใครควรได้พัก และเพราะอะไร' : 'ภาพรวมรายหอผู้ป่วย ไม่แสดงรายบุคคลเพื่อความเป็นส่วนตัว'}
        actions={<PeriodPicker value={period} onChange={setPeriod} />}
      />
      <div className="flex flex-wrap gap-2">
        <Button onClick={calculate} disabled={busy}>
          {busy ? 'กำลังคำนวณ...' : 'คำนวณความเหนื่อยล้า'}
        </Button>
        {!isHead && (
          <Button variant="secondary" onClick={() => setPolicyOpen(true)}>
            เกณฑ์เตือน
          </Button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      <WorkloadPanel period={period} />
      {isHead ? <TeamView key={`h${version}`} period={period} /> : <WardOverview key={`w${version}`} period={period} />}
      <p className="text-sm text-gray-500">{USAGE_NOTE}</p>
      {policyOpen && (
        <PolicyModal
          onClose={() => setPolicyOpen(false)}
          onSaved={() => {
            setPolicyOpen(false);
            setNotice('บันทึกเกณฑ์แล้ว ต้องคำนวณใหม่จึงจะมีผล');
          }}
        />
      )}
    </div>
  );
}

function WardOverview({ period }: { period: Period }) {
  const [rows, setRows] = useState<FatigueWardSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRows(null);
    fatigueApi.overview(period.month, period.year).then(setRows).catch((e) => setError(messageOf(e, 'โหลดข้อมูลไม่สำเร็จ')));
  }, [period]);
  if (error) return <Alert>{error}</Alert>;
  if (!rows) return <Spinner />;
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-sm">
        <thead className="text-left text-gray-600">
          <tr>
            <th className="py-2 font-medium">หอผู้ป่วย</th>
            <th className="py-2 text-right font-medium">คำนวณแล้ว (คน)</th>
            <th className="py-2 text-right font-medium">เกินเกณฑ์</th>
            <th className="py-2 text-right font-medium">รอหัวหน้าตัดสิน</th>
            <th className="py-2 pl-6 font-medium">สัญญาณ</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((r) => (
            <tr key={r.wardId} className="border-t border-gray-100">
              <td className="py-2">{r.wardName}</td>
              <td className="py-2 text-right">{r.people}</td>
              <td className="py-2 text-right">{r.atRisk ?? 'คนน้อย ไม่แสดง'}</td>
              <td className="py-2 text-right">{r.undecided ?? '–'}</td>
              <td className="py-2 pl-6">{r.structural ? 'เกินเกณฑ์หลายคนพร้อมกัน กำลังคนอาจไม่พอ' : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

type Acting = { kind: 'ADJUSTED' | 'NOT_ADJUSTED' | 'review'; id: string; name: string };

function TeamView({ period }: { period: Period }) {
  const [people, setPeople] = useState<FatiguePerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<Acting | null>(null);
  const load = useCallback(
    () => fatigueApi.ward(period.month, period.year).then(setPeople).catch((e) => setError(messageOf(e, 'โหลดข้อมูลไม่สำเร็จ'))),
    [period],
  );
  useEffect(() => {
    setPeople(null);
    load();
  }, [load]);
  if (error) return <Alert>{error}</Alert>;
  if (!people) return <Spinner />;
  if (people.length === 0) return <EmptyState label="ยังไม่มีคะแนนของเดือนนี้ กดคำนวณเพื่อเริ่ม" />;
  const alerts = people.filter((p) => p.alert);
  const reviews = people.flatMap((p) => p.reviews.filter((r) => !r.response).map((r) => ({ ...r, name: p.fullName })));
  return (
    <>
      {reviews.map((r) => (
        <Card key={r.id} className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            <span className="font-medium">{r.name}</span> ขอทบทวน: {r.note}
          </p>
          <Button variant="secondary" onClick={() => setActing({ kind: 'review', id: r.id, name: r.name })}>
            ตอบ
          </Button>
        </Card>
      ))}
      {alerts.length === 0 && <Alert kind="success">ไม่มีใครเกินเกณฑ์ในเดือนนี้</Alert>}
      {alerts.map(({ alert: a, ...p }) => (
        <Card key={p.id}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-medium">
                {p.fullName} <span className="font-normal text-gray-500">{p.employeeCode}</span>
              </p>
              <p className="mt-1 text-sm">
                เสี่ยงที่สุดวันที่ {formatDay(a!.peakDate)} ({a!.peakScore} คะแนน{a!.isEstimate ? ' ประมาณจากแผน' : ''})
              </p>
              {p.peakScore > a!.peakScore && (
                <p className="mt-1 text-sm text-gray-600">
                  คะแนนสูงสุดของเดือนคือ {p.peakScore} แต่วันที่ {formatDay(a!.peakDate)} มีระดับความเสี่ยงสูงกว่า จากสาเหตุด้านล่าง
                </p>
              )}
              <ul className="mt-1 list-disc pl-5 text-sm text-gray-700">
                {a!.causes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              {a!.decisionReason && (
                <p className="mt-1 text-sm text-gray-600">
                  {ALERT_STATUS[a!.status]}: {a!.decisionReason}
                </p>
              )}
            </div>
            <div className="flex flex-col items-end gap-2">
              <Badge color={LEVELS[a!.riskLevel].color}>{LEVELS[a!.riskLevel].label}</Badge>
              {a!.status === 'OPEN' && (
                <div className="flex gap-2">
                  <Button onClick={() => setActing({ kind: 'ADJUSTED', id: a!.id, name: p.fullName })}>ปรับแล้ว</Button>
                  <Button variant="secondary" onClick={() => setActing({ kind: 'NOT_ADJUSTED', id: a!.id, name: p.fullName })}>
                    ยังไม่ปรับ
                  </Button>
                </div>
              )}
            </div>
          </div>
        </Card>
      ))}
      <Card>
        <h2 className="mb-2 text-base font-semibold">ทั้งทีม</h2>
        <ul className="space-y-2">
          {people.map((p) => (
            <li key={p.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_36px] items-center gap-3 text-sm">
              <span className="truncate">{p.fullName}</span>
              <span className="h-2 rounded-full bg-gray-100">
                <span
                  className="block h-2 rounded-full"
                  style={{ width: `${p.peakScore}%`, background: LEVELS[p.alert?.riskLevel ?? 'NORMAL'].color }}
                />
              </span>
              <span className="text-right tabular-nums">{p.peakScore}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm text-gray-500">คะแนนสูงสุดของเดือน เต็ม 100</p>
      </Card>
      {acting && (
        <ActModal
          acting={acting}
          onClose={() => setActing(null)}
          onSaved={() => {
            setActing(null);
            load();
          }}
        />
      )}
    </>
  );
}

function ActModal({ acting, onClose, onSaved }: { acting: Acting; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const text = {
    ADJUSTED: { title: 'บันทึกว่าปรับแล้ว', label: 'ปรับหรือดูแลอย่างไร' },
    NOT_ADJUSTED: { title: 'บันทึกว่ายังไม่ปรับ', label: 'เหตุผลที่ยังไม่ปรับ' },
    review: { title: 'ตอบคำขอทบทวน', label: 'คำตอบ' },
  }[acting.kind];
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (acting.kind === 'review') await fatigueApi.answerReview(acting.id, reason);
      else await fatigueApi.decide(acting.id, acting.kind, reason);
      onSaved();
    } catch (err) {
      setError(messageOf(err, 'บันทึกไม่สำเร็จ'));
      setSaving(false);
    }
  }
  return (
    <Modal title={`${text.title} — ${acting.name}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {acting.kind === 'review' && (
          <p className="text-sm text-gray-600">ถ้าเวลาลงงานผิด ให้แก้ที่หน้า &quot;เวลาลงงาน&quot; ก่อน ระบบจะคำนวณใหม่เมื่อส่งคำตอบ</p>
        )}
        <Field label={text.label}>
          <textarea className={inputClass} rows={3} required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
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

const WARD_TYPES: Array<{ key: WardType; label: string }> = [
  { key: 'ICU', label: 'ICU' },
  { key: 'ER', label: 'ห้องฉุกเฉิน' },
  { key: 'GENERAL', label: 'หอทั่วไป' },
  { key: 'OTHER', label: 'อื่น ๆ' },
];

function PolicyModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [t, setT] = useState<FatigueThresholds | null>(null);
  const [isDefault, setIsDefault] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fatigueApi
      .policy()
      .then((p) => {
        setT(p.thresholds);
        setIsDefault(p.isDefault);
      })
      .catch((e) => setError(messageOf(e, 'โหลดเกณฑ์ไม่สำเร็จ')));
  }, []);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await fatigueApi.savePolicy(t!);
      onSaved();
    } catch (err) {
      setError(messageOf(err, 'บันทึกไม่สำเร็จ'));
    }
  }
  return (
    <Modal title="เกณฑ์เตือนความเหนื่อยล้า" onClose={onClose}>
      {error && <Alert>{error}</Alert>}
      {!t && !error && <Spinner />}
      {t && (
        <form onSubmit={save} className="space-y-3">
          {isDefault && <Alert kind="info">ยังเป็นค่าตั้งต้น ควรสอบเทียบกับหัวหน้าตึกก่อนใช้จริง</Alert>}
          <div className="grid grid-cols-[1fr_100px_100px] items-center gap-2 text-sm">
            <span />
            <span>ควรระวัง</span>
            <span>เสี่ยงสูง</span>
            {WARD_TYPES.map(({ key, label }) => (
              <div key={key} className="contents">
                <span>{label}</span>
                {(['WARNING', 'CRITICAL'] as const).map((level) => (
                  <input
                    key={level}
                    type="number"
                    min={1}
                    max={100}
                    required
                    aria-label={`${label} ${level === 'WARNING' ? 'ควรระวัง' : 'เสี่ยงสูง'}`}
                    className={inputClass}
                    value={t[key][level]}
                    onChange={(e) => setT({ ...t, [key]: { ...t[key], [level]: Number(e.target.value) } })}
                  />
                ))}
              </div>
            ))}
          </div>
          <p className="text-sm text-gray-500">เวรดึกติดกัน 4 คืน หรือพักไม่ถึง 11 ชม. 3 ครั้งใน 14 วัน จะเตือนเสมอ</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              ยกเลิก
            </Button>
            <Button type="submit">บันทึก</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
