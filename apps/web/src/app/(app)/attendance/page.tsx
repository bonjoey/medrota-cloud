'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  attendanceApi,
  usersApi,
  type AttendanceImportRecord,
  type AttendanceImportResult,
  type AttendanceRecord,
  type UserRecord,
} from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { canManagePayroll, canReviewOvertime } from '@/lib/roles';
import { formatDateTime, formatDay, toLocalInput } from '@/lib/overtime-format';
import { Alert, Button, Card, EmptyState, Field, Modal, PageHeader, Spinner, inputClass } from '@/components/ui';
import { PeriodPicker, previousMonth } from '@/components/period-picker';

const TEMPLATE = '\uFEFFรหัสพนักงาน,วันที่,เวลาเข้า,เวลาออก\r\nMED1-01,01/11/2569,07:55,16:10\r\nMED1-02,01/11/2569,15:50,00:05\r\n';
const messageOf = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** INT-01 (ผ่านไฟล์), BP-04 ขั้นที่ 1-2 และ EX-1 */
export default function AttendancePage() {
  const { user } = useAuth();
  if (!user) return null;
  if (!canReviewOvertime(user.role)) return <Alert>หน้านี้สำหรับหัวหน้าพยาบาลและผู้ดูแลระบบ</Alert>;
  return (
    <div className="space-y-6">
      <PageHeader title="เวลาลงงาน" description="นำเข้าไฟล์จากเครื่องลงเวลา และแก้รายการที่ข้อมูลไม่ครบ" />
      {canManagePayroll(user.role) && <ImportSection />}
      <IssuesSection />
    </div>
  );
}

function ImportSection() {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<AttendanceImportResult | null>(null);
  const [history, setHistory] = useState<AttendanceImportRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(() => attendanceApi.imports().then(setHistory).catch(() => undefined), []);
  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  async function send(target: File, dryRun: boolean) {
    setBusy(true);
    setError(null);
    try {
      setResult(await attendanceApi.importFile(target, dryRun));
      if (!dryRun) {
        setFile(null);
        if (input.current) input.current.value = '';
        await loadHistory();
      }
    } catch (e) {
      setResult(null);
      setError(e instanceof ApiError && e.status === 413 ? 'ไฟล์ใหญ่เกิน 4 MB กรุณาแบ่งไฟล์' : messageOf(e, 'อ่านไฟล์ไม่สำเร็จ'));
    } finally {
      setBusy(false);
    }
  }

  function choose(next: File | null) {
    setFile(next);
    setResult(null);
    setError(null);
    if (next) send(next, true);
  }

  function downloadTemplate() {
    const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'attendance-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const savable = result ? result.createdRows + result.updatedRows : 0;
  return (
    <Card>
      <h2 className="text-base font-semibold">นำเข้าไฟล์</h2>
      <p className="mt-1 text-sm text-gray-500">
        รองรับ .xlsx และ .csv วันที่แบบ วัน/เดือน/ปี (พ.ศ. หรือ ค.ศ.) นำเข้าไฟล์เดิมซ้ำได้ ระบบจะข้ามรายการที่มีแล้ว
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <input
          ref={input}
          type="file"
          accept=".xlsx,.csv"
          aria-label="เลือกไฟล์ลงเวลา"
          className="text-sm"
          onChange={(e) => choose(e.target.files?.[0] ?? null)}
        />
        <Button variant="ghost" onClick={downloadTemplate}>
          ดาวน์โหลดไฟล์ตัวอย่าง
        </Button>
      </div>
      <div className="mt-3 space-y-3">
        {busy && <Spinner label="กำลังอ่านไฟล์..." />}
        {error && <Alert>{error}</Alert>}
        {result && !busy && (
          <>
            <Alert kind={result.dryRun ? 'info' : 'success'}>
              {result.dryRun ? 'ผลตรวจไฟล์ (ยังไม่บันทึก): ' : 'บันทึกแล้ว: '}
              ใหม่ {result.createdRows} · เติมให้ครบ {result.updatedRows} · มีอยู่แล้ว {result.duplicateRows} · ผิดพลาด{' '}
              {result.errorRows} แถว
              {result.flaggedRows > 0 && ` · เวลาไม่ครบ ${result.flaggedRows} รายการ ต้องแก้ด้านล่างหลังบันทึก`}
            </Alert>
            {result.errors.length > 0 && (
              <div className="max-h-56 overflow-auto rounded-md border border-gray-200">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left text-gray-600">
                    <tr>
                      <th className="px-3 py-2 font-medium">แถว</th>
                      <th className="px-3 py-2 font-medium">รหัส</th>
                      <th className="px-3 py-2 font-medium">ปัญหา</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.errors.map((e, i) => (
                      <tr key={i} className="border-t border-gray-100">
                        <td className="px-3 py-2 tabular-nums">{e.row}</td>
                        <td className="px-3 py-2">{e.employeeCode || '–'}</td>
                        <td className="px-3 py-2">{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {result.dryRun && file && (
              <Button disabled={savable === 0} onClick={() => send(file, false)}>
                {savable > 0 ? `บันทึก ${savable} รายการ` : 'ไม่มีรายการใหม่ให้บันทึก'}
              </Button>
            )}
          </>
        )}
      </div>
      {history.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-gray-600">ประวัติการนำเข้า ({history.length})</summary>
          <ul className="mt-2 space-y-1 text-gray-600">
            {history.map((h) => (
              <li key={h.id}>
                {formatDateTime(h.createdAt)} — {h.fileName}: ใหม่ {h.createdRows} ผิดพลาด {h.errorRows}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

type Editing = { kind: 'correct' | 'exclude'; record: AttendanceRecord } | { kind: 'create' };

function IssuesSection() {
  const [period, setPeriod] = useState(previousMonth);
  const [issues, setIssues] = useState<AttendanceRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);

  const load = useCallback(() => {
    setError(null);
    return attendanceApi
      .issues(period.month, period.year)
      .then(setIssues)
      .catch((e) => setError(messageOf(e, 'โหลดข้อมูลไม่สำเร็จ')));
  }, [period]);
  useEffect(() => {
    setIssues(null);
    load();
  }, [load]);

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">รายการที่ต้องแก้</h2>
        <div className="flex flex-wrap gap-2">
          <PeriodPicker value={period} onChange={setPeriod} />
          <Button variant="secondary" onClick={load}>
            โหลดใหม่
          </Button>
          <Button variant="secondary" onClick={() => setEditing({ kind: 'create' })}>
            เพิ่มเวลาที่ลืมลง
          </Button>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {!issues && !error && <Spinner />}
      {issues?.length === 0 && <EmptyState label="ไม่มีรายการที่เวลาไม่ครบในเดือนนี้" />}
      {issues && issues.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-sm">
            <thead className="bg-gray-50 text-left text-gray-600">
              <tr>
                <th className="px-3 py-2 font-medium">วันที่</th>
                <th className="px-3 py-2 font-medium">บุคลากร</th>
                <th className="px-3 py-2 font-medium">เข้า</th>
                <th className="px-3 py-2 font-medium">ออก</th>
                <th className="px-3 py-2 font-medium">ปัญหา</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {issues.map((r) => (
                <tr key={r.id} className="border-t border-gray-100">
                  <td className="whitespace-nowrap px-3 py-2">{formatDay(r.workDate)}</td>
                  <td className="px-3 py-2">
                    {r.user.fullName} <span className="text-gray-500">{r.user.employeeCode}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">{formatDateTime(r.clockIn)}</td>
                  <td className="whitespace-nowrap px-3 py-2">{formatDateTime(r.clockOut)}</td>
                  <td className="px-3 py-2">
                    {r.dataQualityFlag === 'INCOMPLETE_PAIR' ? 'ลงเวลาไม่ครบคู่' : 'ช่วงเวลาผิดปกติ'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <Button variant="ghost" onClick={() => setEditing({ kind: 'correct', record: r })}>
                      แก้เวลา
                    </Button>
                    <Button variant="ghost" onClick={() => setEditing({ kind: 'exclude', record: r })}>
                      ไม่ใช้รายการนี้
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <EditModal
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </Card>
  );
}

function EditModal({ editing, onClose, onSaved }: { editing: Editing; onClose: () => void; onSaved: () => void }) {
  const record = editing.kind === 'create' ? null : editing.record;
  const [clockIn, setClockIn] = useState(toLocalInput(record?.clockIn ?? null));
  const [clockOut, setClockOut] = useState(toLocalInput(record?.clockOut ?? null));
  const [userId, setUserId] = useState('');
  const [reason, setReason] = useState('');
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editing.kind === 'create') usersApi.list().then(setUsers).catch(() => setError('โหลดรายชื่อไม่สำเร็จ'));
  }, [editing.kind]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (editing.kind === 'create') await attendanceApi.create({ userId, clockIn, clockOut, reason });
      else if (editing.kind === 'correct') await attendanceApi.correct(editing.record.id, { clockIn, clockOut, reason });
      else await attendanceApi.exclude(editing.record.id, reason);
      onSaved();
    } catch (err) {
      setError(messageOf(err, 'บันทึกไม่สำเร็จ'));
      setSaving(false);
    }
  }

  const titles = { correct: 'แก้เวลาลงงาน', exclude: 'ไม่ใช้รายการนี้', create: 'เพิ่มเวลาที่ลืมลง' };
  return (
    <Modal title={titles[editing.kind]} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {record && (
          <p className="text-sm text-gray-600">
            {record.user.fullName} ({record.user.employeeCode}) วันที่ {formatDay(record.workDate)}
          </p>
        )}
        {editing.kind === 'create' && (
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
        )}
        {editing.kind !== 'exclude' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="เข้างาน">
              <input type="datetime-local" className={inputClass} required value={clockIn} onChange={(e) => setClockIn(e.target.value)} />
            </Field>
            <Field label="ออกงาน">
              <input type="datetime-local" className={inputClass} required value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
            </Field>
          </div>
        )}
        <Field label="เหตุผล (บันทึกไว้ตรวจสอบย้อนหลัง)">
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
