'use client';

import { useEffect, useState } from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { Button } from '@/components/ui';

/** ปกติใช้ไม่เกิน 1 นาที เลยเวลานี้แล้วให้ออกได้ ไม่ให้ผู้ใช้ติดอยู่ถ้าตัวจัดเวรหยุดทำงาน */
const SLOW_SECONDS = 120;

/** บังหน้าจอระหว่าง AI จัดเวร ให้รู้ว่ากำลังทำงานและต้องรอ */
export function AiWorking({ queued, error, onLeave }: { queued: boolean; error: string | null; onLeave: () => void }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  const slow = seconds >= SLOW_SECONDS;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div role="dialog" aria-modal="true" aria-label="AI กำลังจัดเวร" className="w-full max-w-sm rounded-xl bg-white p-6 text-center shadow-lg">
        <ArrowPathIcon className="mx-auto h-16 w-16 animate-spin text-brand" aria-hidden />
        <p className="mt-4 text-lg font-semibold text-brand" role="status">
          AI กำลังจัดเวร กรุณารอ
        </p>
        <p className="mt-1 text-sm text-ink-muted">
          {queued ? 'กำลังเริ่มงาน' : 'กำลังคำนวณตาราง'} ใช้เวลาประมาณ 1 นาที อย่าปิดหน้านี้
        </p>
        <p className="mt-3 text-2xl font-bold tabular-nums">{seconds} วินาที</p>
        {error && <p className="mt-2 text-sm text-risk-critical">{error} ระบบจะลองใหม่ให้เอง</p>}
        {slow && (
          <div className="mt-4 space-y-2">
            <p className="text-sm text-risk-critical">ใช้เวลานานกว่าปกติ ตัวจัดเวรอาจหยุดทำงานอยู่ ตารางเดิมยังไม่เปลี่ยน</p>
            <Button variant="secondary" onClick={onLeave}>
              เลิกรอ
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
