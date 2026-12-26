'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PresentationChartLineIcon } from '@heroicons/react/24/outline';
import {
  positionLabel,
  ApiError,
  dashboardApi,
  nursePortalApi,
  wardsApi,
  type DashboardSummary,
  type MyScheduleResponse,
  type PersonalAssignment,
  type Ward,
} from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { canManagePayroll, canReviewOvertime } from '@/lib/roles';
import { LEAVE_META, LEVEL_COLORS, OT_COLOR, STREAK_COLORS } from '@/lib/chart-colors';
import { SHIFT_KINDS, SHIFT_STYLE, formatShiftTime } from '@/lib/shift-style';
import { THAI_MONTHS, formatDay } from '@/lib/overtime-format';
import { Alert, Card, FilterSelect, PageHeader, Spinner } from '@/components/ui';
import { Donut, GroupedBars } from '@/components/charts';
import { PeriodPicker, type Period } from '@/components/period-picker';
import { ShiftChip } from '@/components/shift-chip';
import { todayKey } from '@/components/roster-grid';

const LEVELS = ['RN', 'PN', 'NA', 'STAFF'] as const;
const thisMonth = (): Period => {
  const [year, month] = todayKey().split('-').map(Number);
  return { year, month };
};

export default function DashboardPage() {
  const { user } = useAuth();
  if (!user) return null;
  return canReviewOvertime(user.role) ? <TeamDashboard showWards={canManagePayroll(user.role)} /> : <MyDashboard name={user.fullName} />;
}

function TeamDashboard({ showWards }: { showWards: boolean }) {
  const [period, setPeriod] = useState<Period>(thisMonth);
  const [wardId, setWardId] = useState('');
  const [wards, setWards] = useState<Ward[]>([]);
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (showWards) wardsApi.list().then(setWards).catch(() => undefined);
  }, [showWards]);
  useEffect(() => {
    let current = true;
    setError(null);
    dashboardApi
      .summary(period.month, period.year, wardId || undefined)
      .then((d) => current && setData(d))
      .catch((e) => current && setError(e instanceof ApiError ? e.message : 'โหลดข้อมูลไม่สำเร็จ'));
    return () => {
      current = false;
    };
  }, [period, wardId]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Dashboard"
        icon={PresentationChartLineIcon}
        actions={
          <>
            {showWards && (
              <FilterSelect label="หน่วยงาน" value={wardId} onChange={setWardId}>
                <option value="">ทุกหน่วยงาน</option>
                {wards.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </FilterSelect>
            )}
            <PeriodPicker value={period} onChange={setPeriod} />
          </>
        }
      />
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner />}
      {data && <Summary data={data} />}
    </div>
  );
}

function Summary({ data }: { data: DashboardSummary }) {
  const month = data.trend[data.trend.length - 1];
  const { streaks, longWeek } = data.workload;
  const noSchedule = data.workload.people === 0;
  return (
    <>
      {noSchedule && <Alert kind="info">เดือนนี้ยังไม่มีตารางเวรที่ประกาศใช้ ตัวเลขเวรจึงยังว่าง</Alert>}
      <h2 className="text-2xl font-bold md:text-[28px]">
        {THAI_MONTHS[month.month - 1]} {month.year + 543}
      </h2>
      <div className="grid gap-4 lg:grid-cols-[minmax(240px,1fr)_3fr]">
        <div className="flex items-center justify-between gap-4 rounded-[10px] bg-brand-mist p-5">
          <div>
            <p className="text-lg font-medium">อัตรากำลังทั้งหมด</p>
            <p className="text-6xl font-bold leading-tight tabular-nums">{data.staff.total}</p>
          </div>
          <dl className="space-y-1 text-base">
            {LEVELS.map((l) => (
              <div key={l} className="flex justify-between gap-3">
                <dt>{positionLabel(l)}</dt>
                <dd className="font-bold tabular-nums">{data.staff.byLevel[l]}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-5">
          <Tile color="#DDF3A5" label="วันทำงานปกติ" value={data.workingDays} unit="วัน" />
          <Tile color="#F3A5A5" label="วันหยุด" value={data.offDays} unit="วัน" />
          <Tile color="#E5FF64" label="เวรเช้าเฉลี่ย" value={data.average.MORNING} unit="คน/วัน" />
          <Tile color="#FFDD95" label="เวรบ่ายเฉลี่ย" value={data.average.AFTERNOON} unit="คน/วัน" />
          <Tile color="#9CBFFF" label="เวรดึกเฉลี่ย" value={data.average.NIGHT} unit="คน/วัน" />
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <h3 className="mb-3 text-lg font-bold">จำนวนเวรแยกตามประเภทเจ้าหน้าที่ 3 เดือน</h3>
          <GroupedBars
            label="จำนวนเวรแยกตามประเภทเจ้าหน้าที่"
            unit="เวร"
            series={LEVELS.map((l) => ({ key: l, label: positionLabel(l), color: LEVEL_COLORS[l] }))}
            groups={data.trend.flatMap((m) =>
              SHIFT_KINDS.map((k) => ({ section: THAI_MONTHS[m.month - 1], label: SHIFT_STYLE[k].label, values: m.byKind[k] })),
            )}
          />
        </Card>
        <Card>
          <h3 className="mb-3 text-lg font-bold">จำนวนเวรแต่ละประเภท 3 เดือน</h3>
          <GroupedBars
            label="จำนวนเวรแต่ละประเภท"
            unit="เวร"
            series={SHIFT_KINDS.map((k) => ({ key: k, label: SHIFT_STYLE[k].label, color: SHIFT_STYLE[k].chart }))}
            groups={data.trend.map((m) => ({
              label: THAI_MONTHS[m.month - 1],
              values: Object.fromEntries(SHIFT_KINDS.map((k) => [k, LEVELS.reduce((sum, l) => sum + m.byKind[k][l], 0)])),
            }))}
          />
          <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-gray-200 pt-3 text-sm">
            <span className="flex items-center gap-1.5 font-medium">
              <span className="h-3 w-3 rounded-sm" style={{ background: OT_COLOR }} /> OT (ชั่วโมง)
            </span>
            {data.trend.map((m) => (
              <span key={m.month} className="tabular-nums">
                {THAI_MONTHS[m.month - 1]}{' '}
                <span className="font-bold">{m.otHours === null ? 'ยังไม่คำนวณ' : m.otHours.toLocaleString('th-TH')}</span>
              </span>
            ))}
          </p>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card>
          <h3 className="mb-3 text-center text-lg font-bold">จำนวนวันลา</h3>
          <Donut
            label="จำนวนวันลา"
            unit="วัน"
            empty="ไม่มีวันลาที่อนุมัติในเดือนนี้"
            parts={(Object.keys(LEAVE_META) as Array<keyof typeof LEAVE_META>)
              .filter((t) => data.leaveDays[t])
              .map((t) => ({ ...LEAVE_META[t], value: data.leaveDays[t]! }))}
          />
        </Card>
        <Card>
          <h3 className="mb-3 text-center text-lg font-bold">เวรติดต่อกันนานที่สุด</h3>
          <Donut
            label="เวรติดต่อกันนานที่สุดของแต่ละคน"
            unit="คน"
            empty="ยังไม่มีตารางที่ประกาศใช้"
            parts={[
              { label: 'ไม่ถึง 3 วัน', value: streaks.under3, color: STREAK_COLORS[0] },
              { label: '3 วัน', value: streaks.three, color: STREAK_COLORS[1] },
              { label: '4 วัน', value: streaks.four, color: STREAK_COLORS[2] },
              { label: 'เกิน 4 วัน', value: streaks.over4, color: STREAK_COLORS[3] },
            ]}
          />
        </Card>
        <Card className="md:col-span-2 xl:col-span-1">
          <h3 className="mb-3 text-center text-lg font-bold">ทำงานเกิน 60 ชม. ต่อสัปดาห์</h3>
          <Donut
            label="ทำงานเกิน 60 ชั่วโมงต่อสัปดาห์"
            unit="คน"
            empty={noSchedule ? 'ยังไม่มีตารางที่ประกาศใช้' : 'ไม่มีใครเกิน 60 ชั่วโมง'}
            parts={LEVELS.map((l) => ({ label: positionLabel(l), value: longWeek[l], color: LEVEL_COLORS[l] }))}
          />
        </Card>
      </div>
      <p className="text-sm text-ink-muted">นับจากตารางเวรที่ประกาศใช้แล้ว วันหยุดรวมเสาร์ อาทิตย์ และวันหยุดราชการที่ตั้งไว้ในระบบ</p>
    </>
  );
}

function Tile({ color, label, value, unit }: { color: string; label: string; value: number | null; unit: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[10px] px-2 py-4 text-center" style={{ background: color }}>
      <p className="text-base font-medium">{label}</p>
      <p className="text-4xl font-bold leading-tight tabular-nums">{value ?? '–'}</p>
      <p className="text-sm">{unit}</p>
    </div>
  );
}

/** พยาบาลเห็นเฉพาะข้อมูลของตนเอง */
function MyDashboard({ name }: { name: string }) {
  const [now] = useState(thisMonth);
  const [data, setData] = useState<MyScheduleResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    nursePortalApi
      .mySchedule(now.month, now.year)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'โหลดข้อมูลไม่สำเร็จ'));
  }, [now]);
  const upcoming: PersonalAssignment[] = data?.assignments.filter((a) => a.date.slice(0, 10) >= todayKey()).slice(0, 5) ?? [];
  const links = [
    { href: '/my-calendar', label: 'ปฏิทินของฉัน' },
    { href: '/leaves', label: 'ขอลา' },
    { href: '/shift-swaps', label: 'แลกเวร' },
    { href: '/my-overtime', label: 'OT ของฉัน' },
  ];
  return (
    <div className="space-y-5">
      <PageHeader title="Dashboard" icon={PresentationChartLineIcon} description={`สวัสดี ${name}`} />
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner />}
      {data && (
        <>
          <h2 className="text-2xl font-bold">
            {THAI_MONTHS[now.month - 1]} {now.year + 543}
          </h2>
          <div className="grid grid-cols-2 gap-4 sm:max-w-md">
            <Tile color="#E9F7F9" label="เวรเดือนนี้" value={data.summary.totalShifts} unit="เวร" />
            <Tile color="#DDF3A5" label="ชั่วโมงรวม" value={data.summary.totalHours} unit="ชั่วโมง" />
          </div>
          <Card>
            <h3 className="mb-2 text-lg font-bold">เวรถัดไป</h3>
            {upcoming.length === 0 ? (
              <p className="text-base text-ink-muted">{data.schedule ? 'ไม่มีเวรเหลือในเดือนนี้' : 'ยังไม่ประกาศตารางเวรของเดือนนี้'}</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {upcoming.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 py-2 text-base">
                    <span className="w-20">{formatDay(a.date)}</span>
                    <ShiftChip shift={a.shiftType}>{a.shiftType.name}</ShiftChip>
                    <span className="text-ink-muted">{formatShiftTime(a.shiftType)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {links.map((l) => (
              <Link key={l.href} href={l.href} className="rounded-[10px] border border-brand-line bg-white px-3 py-4 text-center text-base font-medium text-brand hover:bg-brand-mist">
                {l.label}
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
