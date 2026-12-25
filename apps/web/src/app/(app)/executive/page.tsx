'use client';

import { useEffect, useState } from 'react';
import { ChartPieIcon } from '@heroicons/react/24/outline';
import { ApiError, executiveApi, type ExecutiveDashboard } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { canManagePayroll } from '@/lib/roles';
import { THAI_MONTHS } from '@/lib/overtime-format';
import { Alert, Card, PageHeader, Spinner } from '@/components/ui';
import { PeriodPicker, previousMonth } from '@/components/period-picker';

const baht = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 0 });
const show = (v: number | null, suffix = '') => (v === null ? 'ไม่มีข้อมูล' : `${v}${suffix}`);

/** FR-R06 */
export default function ExecutivePage() {
  const { user } = useAuth();
  const [period, setPeriod] = useState(previousMonth);
  const [data, setData] = useState<ExecutiveDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allowed = !!user && canManagePayroll(user.role);
  useEffect(() => {
    if (!allowed) return;
    setData(null);
    setError(null);
    executiveApi
      .dashboard(period.month, period.year)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'โหลดข้อมูลไม่สำเร็จ'));
  }, [period, allowed]);

  if (!user) return null;
  if (!allowed) return <Alert>หน้านี้สำหรับผู้บริหารและผู้ดูแลระบบ</Alert>;
  const t = data?.total;
  const peak = Math.max(...(data?.trend.map((m) => m.otCost ?? 0) ?? []), 1);
  return (
    <div className="space-y-4">
      <PageHeader title="ภาพรวมผู้บริหาร" icon={ChartPieIcon} actions={<PeriodPicker value={period} onChange={setPeriod} />} />
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner />}
      {data && t && (
        <>
          {data.usesDemoData && <Alert>ตัวเลขผู้ป่วยเป็นข้อมูลจำลอง</Alert>}
          {data.otStatus !== 'CLOSED' && (
            <Alert kind="info">
              {data.otStatus === null
                ? 'ยังไม่ได้คำนวณ OT ของเดือนนี้ จึงยังไม่มีค่า OT และอัตราขาดงาน'
                : 'รอบ OT เดือนนี้ยังไม่ปิด ตัวเลขอาจเปลี่ยนได้'}
            </Alert>
          )}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="ผู้ป่วยต่อพยาบาล 1 คน" value={show(t.patientsPerNurse)} note="เฉลี่ยต่อเวร" />
            <Kpi label="ค่า OT (บาท)" value={t.otCost === null ? 'ไม่มีข้อมูล' : baht.format(t.otCost)} note="ทั้งโรงพยาบาล" />
            <Kpi label="อัตราขาดงาน" value={show(t.absenteeismRate, '%')} note="รวมลาป่วยและฉุกเฉิน" />
            <Kpi label="อัตราลาออก" value={show(t.turnoverRate, '%')} note="12 เดือนล่าสุด" />
          </div>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="text-left text-gray-600">
                <tr>
                  <th className="py-2 font-medium">หอผู้ป่วย</th>
                  <th className="py-2 text-right font-medium">ผู้ป่วยเฉลี่ย/วัน</th>
                  <th className="py-2 text-right font-medium">ผู้ป่วยต่อพยาบาล</th>
                  <th className="py-2 text-right font-medium">ค่า OT (บาท)</th>
                  <th className="py-2 text-right font-medium">ขาดงาน</th>
                  <th className="py-2 text-right font-medium">ลาออก</th>
                  <th className="py-2 text-right font-medium">เหนื่อยล้าเกินเกณฑ์</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {data.wards.map((w) => (
                  <tr key={w.wardId} className="border-t border-gray-100">
                    <td className="py-2">
                      {w.wardName}
                      <span className="block text-gray-500">{w.departmentName}</span>
                    </td>
                    <td className="py-2 text-right">{w.averagePatients ?? '–'}</td>
                    <td className="py-2 text-right">{w.patientsPerNurse ?? '–'}</td>
                    <td className="py-2 text-right">{w.otCost === null ? '–' : baht.format(w.otCost)}</td>
                    <td className="py-2 text-right">{w.absenteeismRate === null ? '–' : `${w.absenteeismRate}%`}</td>
                    <td className="py-2 text-right">{w.turnoverRate === null ? '–' : `${w.turnoverRate}%`}</td>
                    <td className="py-2 text-right">
                      {w.fatigue.people === 0 ? '–' : w.fatigue.atRisk === null ? 'คนน้อย ไม่แสดง' : `${w.fatigue.atRisk} จาก ${w.fatigue.people}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card>
            <h2 className="mb-3 text-base font-semibold">ค่า OT 6 เดือนล่าสุด (บาท)</h2>
            <ul className="space-y-2">
              {data.trend.map((m) => (
                <li key={`${m.year}-${m.month}`} className="grid grid-cols-[88px_1fr_96px] items-center gap-3 text-sm">
                  <span>{THAI_MONTHS[m.month - 1]}</span>
                  <span className="h-4">
                    {m.otCost !== null && (
                      <span className="block h-4 rounded-r" style={{ width: `${(m.otCost / peak) * 100}%`, background: '#257de0' }} />
                    )}
                  </span>
                  <span className="text-right tabular-nums text-gray-700">{m.otCost === null ? 'ยังไม่คำนวณ' : baht.format(m.otCost)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Card>
      <p className="text-sm text-gray-600">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value}</p>
      <p className="text-sm text-gray-500">{note}</p>
    </Card>
  );
}
