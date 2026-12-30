'use client';

import { useState } from 'react';
import { ApiError, schedulesApi, type ScheduleStatus } from '@/lib/api-client';
import { THAI_MONTHS } from '@/lib/overtime-format';
import { Alert, Button, Modal } from '@/components/ui';

export const canDeleteSchedule = (status: ScheduleStatus) => status === 'DRAFT' || status === 'REVIEW';

export interface DeletableSchedule {
  id: string;
  month: number;
  year: number;
  wardName?: string;
  shiftCount: number;
}

export function DeleteScheduleModal({ schedule, onClose, onDeleted }: { schedule: DeletableSchedule; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await schedulesApi.remove(schedule.id);
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ลบตารางเวรไม่สำเร็จ');
      setBusy(false);
    }
  }

  return (
    <Modal title="ลบตารางเวร" onClose={onClose}>
      <div className="space-y-4">
        {error && <Alert kind="error">{error}</Alert>}
        <p>
          ตารางเวรของ {schedule.wardName} เดือน{THAI_MONTHS[schedule.month - 1]} {schedule.year + 543} จะถูกลบทั้งตาราง รวม{' '}
          <strong>{schedule.shiftCount} เวร</strong> OT และประวัติการแก้ไข และกดย้อนกลับไม่ได้
        </p>
        <p className="text-sm text-ink-muted">วันลา กฎการจัดเวร รายชื่อบุคลากร และตารางเดือนอื่นไม่เปลี่ยน สร้างตารางเดือนนี้ใหม่ได้ภายหลัง</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            ยกเลิก
          </Button>
          <Button variant="danger" onClick={remove} disabled={busy}>
            {busy ? 'กำลังลบ...' : 'ยืนยันลบ'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
