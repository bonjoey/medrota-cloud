'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChartPieIcon } from '@heroicons/react/24/outline';
import {
  positionLabel,
  ApiError,
  overtimeApi,
  reportsApi,
  type LeaveAnalysisReport,
  type ManpowerRow,
  type ShiftSwapHistoryReport,
} from '@/lib/api-client';
import { THAI_MONTHS } from '@/lib/overtime-format';
import { PeriodPicker } from '@/components/period-picker';
import { Alert, Card, PageHeader, Spinner } from '@/components/ui';


const LEAVE_TYPE_LABELS: Record<string, string> = {
  SICK: 'ลาป่วย',
  VACATION: 'ลาพักร้อน',
  PERSONAL: 'ลากิจ',
  EMERGENCY: 'ลาฉุกเฉิน',
  OTHER: 'อื่น ๆ',
};

const SWAP_STATUS_LABELS: Record<string, string> = {
  PENDING_COUNTERPARTY: 'รอคู่สลับตอบรับ',
  PENDING_ADMIN_APPROVAL: 'รอหัวหน้าอนุมัติ',
  APPROVED: 'สำเร็จ',
  REJECTED: 'ถูกปฏิเสธ',
  CANCELLED: 'ยกเลิก',
  EXPIRED: 'หมดอายุ',
};

const LEAVE_STATUS_LABELS: Record<string, string> = {
  PENDING: 'รอการอนุมัติ',
  APPROVED: 'อนุมัติแล้ว',
  REJECTED: 'ถูกปฏิเสธ',
  CANCELLED: 'ยกเลิกแล้ว',
};

/** FR-R07 (ประวัติการแลกเวร) + FR-R08 (วิเคราะห์การลาหยุด) — MVP 3 Sprint 10, Could Have */
export default function ReportsPage() {
  const now = useMemo(() => new Date(), []);
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [swapReport, setSwapReport] = useState<ShiftSwapHistoryReport | null>(null);
  const [leaveReport, setLeaveReport] = useState<LeaveAnalysisReport | null>(null);
  const [manpower, setManpower] = useState<{ calculatedAt: string | null; rows: ManpowerRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    setError(null);
    Promise.all([reportsApi.shiftSwapHistory(month, year), reportsApi.leaveAnalysis(year), overtimeApi.manpower(month, year)])
      .then(([swap, leave, manpowerReport]) => {
        setManpower(manpowerReport);
        setSwapReport(swap);
        setLeaveReport(leave);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'โหลดรายงานไม่สำเร็จ'))
      .finally(() => setLoading(false));
  }, [month, year]);

  return (
    <div>
      <PageHeader title="รายงาน/กำลังคน แลกเวร และการลา"
        icon={ChartPieIcon} description="กำลังคนเทียบแผนกับจริง การแลกเวร และการลาหยุด" />

      <div className="mb-4 flex gap-2">
        <PeriodPicker value={{ month, year }} onChange={(p) => { setMonth(p.month); setYear(p.year); }} />
      </div>

      {error && <Alert kind="error">{error}</Alert>}

      {loading ? (
        <Spinner />
      ) : (
        <div className="space-y-8">
          <section>
            <h2 className="mb-3 text-base font-semibold">
              กำลังคนตามแผนเทียบกับที่ขึ้นเวรจริง — {THAI_MONTHS[month - 1]} {year + 543}
            </h2>
            {!manpower || manpower.rows.length === 0 ? (
              <p className="text-sm text-gray-500">ยังไม่มีข้อมูล ต้องคำนวณ OT ของเดือนนี้ก่อน</p>
            ) : (
              <Card className="overflow-x-auto p-0">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">หอผู้ป่วย</th>
                      <th className="px-3 py-2 text-left font-medium">ตำแหน่ง</th>
                      <th className="px-3 py-2 text-right font-medium">คน (จริง/แผน)</th>
                      <th className="px-3 py-2 text-right font-medium">เวร (จริง/แผน)</th>
                      <th className="px-3 py-2 text-right font-medium">ต่างกัน (เวร)</th>
                      <th className="px-3 py-2 text-right font-medium">ชั่วโมง (จริง/แผน)</th>
                      <th className="px-3 py-2 text-right font-medium">ต่างกัน (ชม.)</th>
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {manpower.rows.map((r) => (
                      <tr key={`${r.wardName}-${r.positionLevel}`} className="border-t border-gray-100">
                        <td className="px-3 py-2">{r.wardName}</td>
                        <td className="px-3 py-2">{positionLabel(r.positionLevel)}</td>
                        <td className="px-3 py-2 text-right">{r.actualPeople}/{r.plannedPeople}</td>
                        <td className="px-3 py-2 text-right">{r.actualShifts}/{r.plannedShifts}</td>
                        <td className={`px-3 py-2 text-right ${r.varianceShifts < 0 ? 'text-risk-critical' : ''}`}>
                          {r.varianceShifts}
                        </td>
                        <td className="px-3 py-2 text-right">{r.actualHours}/{r.plannedHours}</td>
                        <td className={`px-3 py-2 text-right ${r.varianceHours < 0 ? 'text-risk-critical' : ''}`}>
                          {r.varianceHours}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold">ประวัติการแลกเวร — {THAI_MONTHS[month - 1]} {year + 543}</h2>
            {!swapReport || swapReport.total === 0 ? (
              <p className="text-sm text-ink-muted">ไม่มีคำขอแลกเวรในเดือนนี้</p>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <Card>
                  <p className="text-xs text-ink-muted">คำขอแลกเวรทั้งหมด</p>
                  <p className="text-2xl font-semibold">{swapReport.total}</p>
                  <div className="mt-2 space-y-1 text-xs text-gray-500">
                    {Object.entries(swapReport.byStatus).map(([status, count]) => (
                      <div key={status} className="flex justify-between">
                        <span>{SWAP_STATUS_LABELS[status] ?? status}</span>
                        <span>{count}</span>
                      </div>
                    ))}
                  </div>
                </Card>
                <Card>
                  <p className="mb-2 text-xs text-ink-muted">แยกตามหอผู้ป่วย</p>
                  <div className="space-y-1 text-sm">
                    {swapReport.byWard.map((w) => (
                      <div key={w.wardName} className="flex justify-between">
                        <span>{w.wardName}</span>
                        <span className="font-medium">{w.count}</span>
                      </div>
                    ))}
                  </div>
                </Card>
                <Card>
                  <p className="mb-2 text-xs text-ink-muted">บุคลากรที่เกี่ยวข้องมากที่สุด</p>
                  <div className="space-y-1 text-sm">
                    {swapReport.byUser.slice(0, 5).map((u) => (
                      <div key={u.userId} className="flex justify-between">
                        <span>{u.fullName}</span>
                        <span className="font-medium">{u.count}</span>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>
            )}
          </section>

          <section>
            <h2 className="mb-3 text-base font-semibold">วิเคราะห์การลาหยุด — ปี {year + 543}</h2>
            {!leaveReport || leaveReport.total === 0 ? (
              <p className="text-sm text-ink-muted">ไม่มีคำขอลาในปีนี้</p>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <Card>
                  <p className="text-xs text-ink-muted">คำขอลาทั้งหมด</p>
                  <p className="text-2xl font-semibold">{leaveReport.total}</p>
                  {leaveReport.approvalRatePercent !== null && (
                    <p className="mt-1 text-xs text-gray-500">อัตราอนุมัติ {leaveReport.approvalRatePercent}%</p>
                  )}
                </Card>
                <Card>
                  <p className="mb-2 text-xs text-ink-muted">แยกตามประเภทการลา</p>
                  <div className="space-y-1 text-sm">
                    {Object.entries(leaveReport.byType).map(([type, count]) => (
                      <div key={type} className="flex justify-between">
                        <span>{LEAVE_TYPE_LABELS[type] ?? type}</span>
                        <span className="font-medium">{count}</span>
                      </div>
                    ))}
                  </div>
                </Card>
                <Card>
                  <p className="mb-2 text-xs text-ink-muted">แยกตามสถานะ</p>
                  <div className="space-y-1 text-sm">
                    {Object.entries(leaveReport.byStatus).map(([status, count]) => (
                      <div key={status} className="flex justify-between">
                        <span>{LEAVE_STATUS_LABELS[status] ?? status}</span>
                        <span className="font-medium">{count}</span>
                      </div>
                    ))}
                  </div>
                </Card>
                <Card className="md:col-span-3">
                  <p className="mb-2 text-xs text-ink-muted">แนวโน้มรายเดือน</p>
                  <div className="flex items-end gap-1" style={{ height: 80 }}>
                    {leaveReport.byMonth.map((count, i) => {
                      const max = Math.max(...leaveReport.byMonth, 1);
                      return (
                        <div key={i} className="flex flex-1 flex-col items-center gap-1">
                          <div
                            className="w-full rounded-sm bg-brand"
                            style={{ height: `${(count / max) * 60 + (count > 0 ? 4 : 0)}px` }}
                            title={`${THAI_MONTHS[i]}: ${count}`}
                          />
                          <span className="text-[10px] text-ink-muted">{THAI_MONTHS[i].slice(0, 3)}</span>
                        </div>
                      );
                    })}
                  </div>
                </Card>
                <Card>
                  <p className="mb-2 text-xs text-ink-muted">แยกตามหอผู้ป่วย</p>
                  <div className="space-y-1 text-sm">
                    {leaveReport.byWard.map((w) => (
                      <div key={w.wardName} className="flex justify-between">
                        <span>{w.wardName}</span>
                        <span className="font-medium">{w.count}</span>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
