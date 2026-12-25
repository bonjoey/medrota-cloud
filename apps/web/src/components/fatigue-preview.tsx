'use client';

import { useEffect, useState } from 'react';
import { fatigueApi, type FatiguePreview } from '@/lib/api-client';
import { formatDay } from '@/lib/overtime-format';
import { Alert } from '@/components/ui';

/** FR-AI03: เตือนก่อนประกาศตาราง — ผู้ดูแลระบบได้เฉพาะจำนวน หัวหน้าตึกเห็นรายชื่อใน Ward ของตน */
export function FatiguePreviewCard({ scheduleId }: { scheduleId: string }) {
  const [data, setData] = useState<FatiguePreview | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fatigueApi
      .preview(scheduleId)
      .then(setData)
      .catch(() => setFailed(true));
  }, [scheduleId]);

  if (failed) {
    return (
      <div className="mb-4">
        <Alert kind="info">ยังตรวจความเหนื่อยล้าของตารางนี้ไม่ได้ ควรลองใหม่ก่อนประกาศ</Alert>
      </div>
    );
  }
  if (!data || data.people === 0) return null;
  if (data.atRisk === 0) {
    return (
      <div className="mb-4">
        <Alert kind="success">ไม่พบผู้ที่ความเหนื่อยล้าจะเกินเกณฑ์ในตารางนี้</Alert>
      </div>
    );
  }
  return (
    <div className="mb-4">
      <Alert kind="info">
        <p className="font-medium">
          {data.atRisk === null
            ? 'Ward นี้มีคนน้อย จึงแสดงความเสี่ยงให้หัวหน้าตึกเท่านั้น'
            : `ถ้าประกาศตารางนี้ จะมี ${data.atRisk} จาก ${data.people} คนที่ความเหนื่อยล้าเกินเกณฑ์`}
        </p>
        {data.details && data.details.length > 0 && (
          <ul className="mt-1 list-disc pl-5">
            {data.details.map((d) => (
              <li key={d.fullName}>
                {d.fullName} ({formatDay(d.date)}): {d.causes.join(', ')}
              </li>
            ))}
          </ul>
        )}
      </Alert>
    </div>
  );
}
