'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, aiJobsApi, leavesApi, type LeaveReplacement, type LeaveRequestRecord } from '@/lib/api-client';
import { formatDay } from '@/lib/overtime-format';
import { Button } from '@/components/ui';

const POLL_MS = 2000;

/** BP-03: หาคนแทนผู้ลา ระบบเสนอ แล้วหัวหน้าเป็นคนกดใช้ */
export function ReplacementPanel({ leave, onApplied }: { leave: LeaveRequestRecord; onApplied: () => void }) {
  const [jobId, setJobId] = useState(leave.incrementalResolveJobId ?? null);
  const [result, setResult] = useState<LeaveReplacement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = !!jobId && (!result || result.status === 'QUEUED' || result.status === 'RUNNING');

  const load = useCallback(() => leavesApi.replacement(leave.id).then(setResult), [leave.id]);
  useEffect(() => {
    if (!pending || error) return;
    let stopped = false;
    const poll = () => load().catch((e) => !stopped && setError(e instanceof ApiError ? e.message : 'โหลดผลไม่สำเร็จ'));
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [pending, error, load, jobId]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'ทำรายการไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }
  const search = () =>
    run(async () => {
      const { aiJobId } = await leavesApi.findReplacement(leave.id);
      setResult(null);
      setJobId(aiJobId);
    });
  const apply = () =>
    run(async () => {
      await aiJobsApi.apply(jobId!);
      onApplied();
    });

  return (
    <div className="mt-3 rounded-lg bg-brand-mist p-3 text-sm">
      <p className="font-medium">ผู้ลายังมีเวรค้างในตาราง</p>
      {pending && !error && <p className="mt-1 text-ink-muted">กำลังหาคนแทน...</p>}
      {result?.status === 'SUCCEEDED' && (
        <ul className="mt-1 space-y-0.5">
          {result.added.map((a) => (
            <li key={`${a.fullName}${a.date}`}>
              {formatDay(a.date)} {a.shiftName}: <span className="font-medium">{a.fullName}</span> ขึ้นแทน
            </li>
          ))}
          {result.added.length === 0 && <li>กำลังคนยังพอ ไม่ต้องหาคนแทน ระบบจะเอาเวรของผู้ลาออก</li>}
        </ul>
      )}
      {result?.status === 'FAILED' && (
        <p className="mt-1 text-risk-critical">หาคนแทนไม่ได้ {result.explanation ?? ''}</p>
      )}
      {error && <p className="mt-1 text-risk-critical">{error}</p>}
      <div className="mt-2 flex gap-2">
        {result?.status === 'SUCCEEDED' && !error && (
          <Button onClick={apply} disabled={busy}>
            ใช้ผลนี้
          </Button>
        )}
        {(!pending || error) && (
          <Button variant="secondary" onClick={search} disabled={busy}>
            {jobId ? 'หาคนแทนใหม่' : 'หาคนแทน'}
          </Button>
        )}
      </div>
    </div>
  );
}
