'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { canApproveSchedule, canEditSchedule, canExportSchedule } from '@/lib/roles';
import {
  positionLabel,
  ApiError,
  aiJobsApi,
  downloadScheduleExport,
  leavesApi,
  schedulesApi,
  shiftTypesApi,
  usersApi,
  type AiJob,
  type AssignmentExplanation,
  type ConflictCheckResult,
  type LeaveRequestRecord,
  type Schedule,
  type ScheduleChangeLog,
  type ScheduleDetail,
  type ScheduleStatus,
  type ShiftType,
  type UserRecord,
} from '@/lib/api-client';
import { sizeOfShift, sortShiftTypes, type ShiftSize } from '@/lib/shift-style';
import { Alert, Badge, Button, Card, Modal, Spinner } from '@/components/ui';
import { RosterGrid, RosterToolbar, ShiftLegend, todayKey, weeksOfMonth, type RosterPerson, type RosterShift, type RosterView } from '@/components/roster-grid';
import { Popover, ShiftCard, ShiftEditor } from '@/components/shift-popover';
import { THAI_MONTHS, formatDateTime, formatDay } from '@/lib/overtime-format';
import { DeleteScheduleModal, canDeleteSchedule } from '@/components/delete-schedule';
import { AiWorking } from '@/components/ai-working';
import { FindingList } from '@/components/finding-list';
import { RuleWarnings } from '@/components/rule-warnings';
import { RULE_LABELS } from '@/lib/rule-labels';
import { FatiguePreviewCard } from '@/components/fatigue-preview';

const STATUS_LABELS: Record<ScheduleStatus, string> = {
  DRAFT: 'ร่าง',
  REVIEW: 'รอตรวจทาน',
  APPROVED: 'อนุมัติแล้ว',
  PUBLISHED: 'ประกาศใช้แล้ว',
};
const STATUS_COLORS: Record<ScheduleStatus, string> = {
  DRAFT: '#9CA3AF',
  REVIEW: '#F59E0B',
  APPROVED: '#3B82F6',
  PUBLISHED: '#16A34A',
};
interface OpenCell {
  person: RosterPerson;
  date: string;
  anchor: DOMRect;
  mode: 'card' | 'edit' | 'add';
  /** เวรที่กำลังแก้ เมื่อวันนั้นมีหลายเวร */
  assignmentId?: string;
}

/** เวรทั้งเดือนเป็นข้อความเดียว ใช้ดูว่าตารางเหมือนตอนตรวจกฎหรือไม่ (ส่งตรวจทานแล้วเวรไม่เปลี่ยน ผลตรวจยังใช้ได้) */
const rosterKey = (assignments: ScheduleDetail['assignments']) =>
  assignments
    .map((a) => `${a.userId}|${a.date.slice(0, 10)}|${a.shiftTypeId}|${a.isOvertime}`)
    .sort()
    .join();

/**
 * FR-A08: Grid ตารางเวร (Drag & Drop) | FR-A09: แก้ไข + Change Log | FR-A10: ตรวจความขัดแย้ง
 * FR-A11: Workflow Draft→Review→Approved→Published | FR-R01: Export PDF/Excel
 */
export default function ScheduleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();

  const [schedule, setSchedule] = useState<ScheduleDetail | null>(null);
  const [staff, setStaff] = useState<UserRecord[]>([]);
  const [shiftTypes, setShiftTypes] = useState<ShiftType[]>([]);
  const [loading, setLoading] = useState(true);
  const [siblings, setSiblings] = useState<Schedule[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequestRecord[]>([]);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [view, setView] = useState<RosterView>('month');
  const [weekIndex, setWeekIndex] = useState(0);
  const [shiftFilter, setShiftFilter] = useState('');
  const [openCell, setOpenCell] = useState<OpenCell | null>(null);
  const closeCell = useCallback(() => setOpenCell(null), []);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [tab, setTab] = useState<'roster' | 'people'>('roster');
  const [aiStarting, setAiStarting] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const [conflictResult, setConflictResult] = useState<ConflictCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  // เวรชุดที่ตรวจไปแล้ว แก้เวรหลังตรวจ = ผลเดิมใช้อนุมัติไม่ได้
  const [checkedRoster, setCheckedRoster] = useState<string | null>(null);

  const [changeLogs, setChangeLogs] = useState<ScheduleChangeLog[] | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);

  // FR-AI01 (MVP 2 Sprint 5): Auto-suggest ด้วย AI — preview overlay + quality metrics
  const [aiJob, setAiJob] = useState<AiJob | null>(null);
  const [aiJobError, setAiJobError] = useState<string | null>(null);
  const [explainCell, setExplainCell] = useState<AssignmentExplanation | null>(null);
  const [applyingAiJob, setApplyingAiJob] = useState(false);
  const [useForecast, setUseForecast] = useState(true);
  /** ความยาวเวรที่ใช้กับตารางนี้ ทั้งตอนกำหนดเวรเองและตอนให้ AI จัด */
  const [shiftSizes, setShiftSizes] = useState<ShiftSize[]>([8]);
  const [forecastUsed, setForecastUsed] = useState(false);
  const [unstaffedShifts, setUnstaffedShifts] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, u, st] = await Promise.all([schedulesApi.get(id), usersApi.list(), shiftTypesApi.list()]);
      setSchedule(s);
      setStaff(u.filter((x) => x.primaryWardId === s.wardId && x.status === 'ACTIVE'));
      setShiftTypes(sortShiftTypes(st));
      const used = [...new Set(s.assignments.map((a) => sizeOfShift(a.shiftType)))].sort((a, b) => a - b);
      if (used.length > 0) setShiftSizes(used);
      // ข้อมูลประกอบ: ถ้าโหลดไม่ได้ ตารางหลักต้องยังใช้ได้
      schedulesApi.list({ wardId: s.wardId }).then(setSiblings).catch(() => undefined);
      usersApi.wardPhotos(s.wardId).then(setPhotos).catch(() => undefined);
      leavesApi.list({ status: 'APPROVED' }).then(setLeaves).catch(() => undefined);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // โหลดใหม่ทุกครั้งที่ตารางเปลี่ยน ไม่เช่นนั้นประวัติจะค้างเป็นของเดิม
  useEffect(() => {
    if (!logsOpen) return;
    schedulesApi
      .changeLogs(id)
      .then(setChangeLogs)
      .catch((err) => setActionError(err instanceof ApiError ? err.message : 'โหลดประวัติการแก้ไขไม่สำเร็จ'));
  }, [logsOpen, id, schedule?.assignments, schedule?.status]);

  // Poll สถานะงาน AI ทุก 2 วินาทีจนกว่าจะเสร็จ (SUCCEEDED/FAILED) — ADR-0002 "NestJS poll ผ่าน Job ID"
  useEffect(() => {
    if (!aiJob || aiJob.status === 'SUCCEEDED' || aiJob.status === 'FAILED') return;
    const timer = setInterval(async () => {
      try {
        const updated = await aiJobsApi.getStatus(aiJob.id);
        setAiJobError(null);
        setAiJob(updated);
      } catch (err) {
        setAiJobError(err instanceof ApiError ? err.message : 'ตรวจสอบสถานะงาน AI ไม่สำเร็จ');
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [aiJob]);

  const weeks = useMemo(() => (schedule ? weeksOfMonth(schedule.year, schedule.month) : []), [schedule]);
  const wardId = schedule?.wardId;
  const scheduleMonth = schedule && `${schedule.year}-${schedule.month}`;
  useEffect(() => {
    const i = weeks.findIndex((w) => w.includes(todayKey()));
    setWeekIndex(Math.max(0, i));
    // เปลี่ยนเฉพาะเมื่อย้ายเดือน ไม่ใช่ทุกครั้งที่แก้เวร
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleMonth, wardId]);

  const shiftMap = useMemo(() => {
    const map = new Map<string, RosterShift[]>();
    sortShiftTypes(schedule?.assignments.map((a) => ({ ...a, startTime: a.shiftType.startTime })) ?? []).forEach((a) => {
      const key = `${a.userId}_${a.date.slice(0, 10)}`;
      map.set(key, [...(map.get(key) ?? []), { id: a.id, shift: a.shiftType, overtime: a.isOvertime }]);
    });
    return map;
  }, [schedule]);

  const leaveOf = useCallback(
    (userId: string, date: string) => {
      const found = leaves.find((l) => l.userId === userId && l.startDate.slice(0, 10) <= date && l.endDate.slice(0, 10) >= date);
      return found && (found.leaveType === 'VACATION' ? ('VACATION' as const) : ('OTHER' as const));
    },
    [leaves],
  );

  const violationKeys = useMemo(() => {
    const set = new Set<string>();
    conflictResult?.violations.forEach((v) =>
      v.locations.forEach((loc) => set.add(`${loc.user_id}_${loc.date.slice(0, 10)}`)),
    );
    return set;
  }, [conflictResult]);

  // ผลเสนอของ AI ที่ยังไม่ Apply — แสดงเป็น Preview Overlay บน Grid เดียวกับตารางจริง
  const previewMap = useMemo(() => {
    const map = new Map<string, AssignmentExplanation>();
    if (aiJob?.status === 'SUCCEEDED') {
      aiJob.resultPayload?.assignments.forEach((a) => map.set(`${a.user_id}_${a.date.slice(0, 10)}`, a));
    }
    return map;
  }, [aiJob]);

  if (!user) return null;
  if (loading) return <Spinner />;
  if (error || !schedule) return <Alert kind="error">{error ?? 'ไม่พบตารางเวร'}</Alert>;

  const editable = schedule.status !== 'PUBLISHED' && canEditSchedule(user.role);
  const canApprove = canApproveSchedule(user.role);
  const checkIsCurrent = checkedRoster === rosterKey(schedule.assignments);
  const checked = checkIsCurrent && conflictResult !== null;
  const passedCheck = checkIsCurrent && conflictResult?.is_valid === true;

  /** บันทึกทีละวัน เพราะ API ตรวจกฎรายวัน; คืนข้อความเมื่อมีวันที่บันทึกไม่ได้ (วันที่สำเร็จแล้วยังอยู่) */
  async function saveDays(
    userId: string,
    dates: string[],
    shiftTypeId: string | null,
    options: { isOvertime?: boolean; add?: boolean; edit?: { date: string; assignmentId: string } } = {},
  ): Promise<string | null> {
    const { isOvertime, add, edit } = options;
    const failed: string[] = [];
    let message = '';
    for (const date of dates) {
      const existing = shiftMap.get(`${userId}_${date}`) ?? [];
      const assignmentId = edit?.date === date ? edit.assignmentId : undefined;
      try {
        if (shiftTypeId) {
          const updated = await schedulesApi.upsertAssignment(schedule!.id, { userId, shiftTypeId, date, isOvertime, add, assignmentId });
          // ไม่ได้เพิ่มหรือแก้เฉพาะเวร = เวรเดิมทั้งวันถูกแทนที่
          const gone = new Set([updated.id, ...(add || assignmentId ? [] : existing.map((x) => x.id))]);
          setSchedule((prev) => prev && { ...prev, assignments: [...prev.assignments.filter((a) => !gone.has(a.id)), updated] });
        } else {
          for (const { id: goneId } of existing) await removeShift(goneId);
        }
      } catch (err) {
        failed.push(String(Number(date.slice(8))));
        message = err instanceof ApiError ? err.message : 'บันทึกเวรไม่สำเร็จ';
      }
    }
    schedulesApi
      .summary(schedule!.id)
      .then((summary) => setSchedule((prev) => prev && { ...prev, summary }))
      .catch(() => undefined);
    return failed.length ? `บันทึกวันที่ ${failed.join(', ')} ไม่ได้: ${message}` : null;
  }

  async function removeShift(assignmentId: string) {
    await schedulesApi.removeAssignment(schedule!.id, assignmentId);
    setSchedule((prev) => prev && { ...prev, assignments: prev.assignments.filter((a) => a.id !== assignmentId) });
  }

  async function toggleClaim(assignmentId: string, claimed: boolean) {
    setActionError(null);
    try {
      await schedulesApi.claimOvertime(schedule!.id, assignmentId, claimed);
      setSchedule((prev) => prev && { ...prev, assignments: prev.assignments.map((a) => (a.id === assignmentId ? { ...a, overtimeClaimed: claimed } : a)) });
    } catch (err) {
      closeCell();
      setActionError(err instanceof ApiError ? err.message : 'บันทึก OT ไม่สำเร็จ');
    }
  }

  async function handleDrop(userId: string, date: string, shiftTypeId: string) {
    setActionError(await saveDays(userId, [date], shiftTypeId));
  }

  function openSibling(year: number, month: number) {
    const found = siblings.find((x) => x.year === year && x.month === month);
    return found ? () => router.push(`/schedules/${found.id}`) : undefined;
  }

  async function handleCheckConflicts() {
    setChecking(true);
    setActionError(null);
    try {
      const result = await schedulesApi.checkConflicts(schedule!.id);
      setConflictResult(result);
      setCheckedRoster(rosterKey(schedule!.assignments));
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'ตรวจสอบความขัดแย้งไม่สำเร็จ');
    } finally {
      setChecking(false);
    }
  }

  async function toggleSize(size: ShiftSize) {
    const next = shiftSizes.includes(size) ? shiftSizes.filter((x) => x !== size) : [...shiftSizes, size].sort((a, b) => a - b);
    if (next.length === 0) return; // ต้องเหลืออย่างน้อยหนึ่งแบบ
    setActionError(null);
    setShiftSizes(next);
    setShiftFilter('');
    if (size === 8 || shiftTypes.some((s) => sizeOfShift(s) === 12)) return;
    try {
      setShiftTypes(sortShiftTypes(await shiftTypesApi.ensureTwelveHour()));
    } catch (err) {
      setShiftSizes(shiftSizes);
      setActionError(err instanceof ApiError ? err.message : 'เตรียมเวร 12 ชั่วโมงไม่สำเร็จ');
    }
  }

  async function startAutoSuggest() {
    setAiStarting(true);
    setTab('roster');
    setAiJobError(null);
    setExplainCell(null);
    try {
      const { aiJobId, status, usesForecast, shiftsWithoutRequirement } = await aiJobsApi.enqueueScheduleSuggest({
        wardId: schedule!.wardId,
        month: schedule!.month,
        year: schedule!.year,
        useForecast,
        shiftHours: shiftSizes,
      });
      setForecastUsed(usesForecast);
      setUnstaffedShifts(shiftsWithoutRequirement);
      setAiJob({ id: aiJobId, jobType: 'SCHEDULE_SUGGEST', status });
    } catch (err) {
      setAiJobError(err instanceof ApiError ? err.message : 'ขอให้ AI จัดเวรไม่สำเร็จ');
    } finally {
      setAiStarting(false);
    }
  }

  async function applyAiJob() {
    if (!aiJob) return;
    setApplyingAiJob(true);
    setAiJobError(null);
    try {
      await aiJobsApi.apply(aiJob.id);
      // ตารางเปลี่ยนทั้งเดือน รายการผิดกฎเดิมไม่เกี่ยวแล้ว
      setConflictResult(null);
      setAiJob(null);
      setExplainCell(null);
      await load();
    } catch (err) {
      setAiJobError(err instanceof ApiError ? err.message : 'นำผลเสนอของ AI ไปใช้ไม่สำเร็จ');
    } finally {
      setApplyingAiJob(false);
    }
  }

  function discardAiJob() {
    // ไม่ต้องเรียก API — ผลเสนอที่ไม่ได้ Apply จะไม่ถูกนำไปใช้อยู่แล้ว (AiJob แค่ค้างใน DB เฉย ๆ)
    setAiJob(null);
    setAiJobError(null);
    setExplainCell(null);
  }

  async function runWorkflow(action: 'submit' | 'approve' | 'publish' | 'sendBack') {
    setActionBusy(true);
    setActionError(null);
    try {
      if (action === 'submit') await schedulesApi.submitForReview(schedule!.id);
      else if (action === 'approve') await schedulesApi.approve(schedule!.id);
      else if (action === 'publish') await schedulesApi.publish(schedule!.id);
      else if (action === 'sendBack') {
        const reason = window.prompt('ระบุเหตุผลที่ตีกลับตารางเวรนี้:');
        if (!reason) {
          setActionBusy(false);
          return;
        }
        await schedulesApi.sendBack(schedule!.id, reason);
      }
      await load();
    } catch (err) {
      if (err instanceof ApiError) {
        const violations = (err.details as { violations?: ConflictCheckResult['violations'] } | undefined)?.violations;
        setActionError(err.message);
        if (violations?.length) setConflictResult({ is_valid: false, violations, warnings: [] });
      } else {
        setActionError('ดำเนินการไม่สำเร็จ');
      }
    } finally {
      setActionBusy(false);
    }
  }

  async function clearSchedule() {
    setActionBusy(true);
    setClearError(null);
    try {
      await schedulesApi.clearAssignments(schedule!.id);
      setClearOpen(false);
      setActionError(null);
      setConflictResult(null);
      discardAiJob();
      await load();
    } catch (err) {
      setClearError(err instanceof ApiError ? err.message : 'ล้างตารางไม่สำเร็จ');
    } finally {
      setActionBusy(false);
    }
  }

  // เวรที่มีในตารางอยู่แล้วต้องเห็นเสมอ แม้ไม่ได้เลือกความยาวนั้น
  const usedShiftIds = new Set(schedule.assignments.map((a) => a.shiftTypeId));
  const visibleShifts = shiftTypes.filter((s) => shiftSizes.includes(sizeOfShift(s)) || usedShiftIds.has(s.id));

  const aiWorking = aiStarting || aiJob?.status === 'QUEUED' || aiJob?.status === 'RUNNING';

  const today = todayKey();
  const [todayYear, todayMonth] = today.split('-').map(Number);
  const isCurrentMonth = schedule.year === todayYear && schedule.month === todayMonth;
  const goToday = isCurrentMonth
    ? () => {
        setView('week');
        setWeekIndex(weeks.findIndex((w) => w.includes(today)));
      }
    : openSibling(todayYear, todayMonth);
  const before = new Date(schedule.year, schedule.month - 2, 1);
  const after = new Date(schedule.year, schedule.month, 1);
  const goPrev = view === 'week' && weekIndex > 0 ? () => setWeekIndex(weekIndex - 1) : openSibling(before.getFullYear(), before.getMonth() + 1);
  const goNext =
    view === 'week' && weekIndex < weeks.length - 1 ? () => setWeekIndex(weekIndex + 1) : openSibling(after.getFullYear(), after.getMonth() + 1);
  const people: RosterPerson[] = staff.map((u) => ({ id: u.id, name: u.fullName, sub: `${positionLabel(u.positionLevel)} · ${u.employeeCode}`, photo: photos[u.id] }));
  const scheduled = new Set(schedule.assignments.map((a) => a.userId));
  const openShifts = (openCell && shiftMap.get(`${openCell.person.id}_${openCell.date}`)) || [];
  const editing = openCell?.mode === 'edit' ? (openShifts.find((s) => s.id === openCell.assignmentId) ?? openShifts[0]) : undefined;

  return (
    <div className="lg:flex lg:h-[calc(100vh-7rem)] lg:flex-col lg:[&>*]:shrink-0">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <button onClick={() => router.push('/schedules')} className="text-sm text-brand hover:underline">
          ← ตารางเวรทั้งหมด
        </button>
        <Badge color={STATUS_COLORS[schedule.status]}>{STATUS_LABELS[schedule.status]}</Badge>
        {canDeleteSchedule(schedule.status) && canEditSchedule(user.role) && (
          <button onClick={() => setDeleteOpen(true)} className="ml-auto text-sm text-risk-critical hover:underline">
            ลบตารางเวร
          </button>
        )}
      </div>
      <RosterToolbar
        title="ตารางเวร"
        subtitle={schedule.ward?.name}
        month={schedule.month}
        year={schedule.year}
        view={view}
        onView={setView}
        onToday={goToday}
        onPrev={goPrev}
        onNext={goNext}
        shiftTypes={visibleShifts}
        shiftFilter={shiftFilter}
        onShiftFilter={setShiftFilter}
      />

      {actionError && <Alert kind="error">{actionError}</Alert>}

      {/* FR-A11: ปุ่ม Workflow */}
      <Card className="mb-4 mt-2 flex flex-wrap items-center gap-2">
        {schedule.status === 'DRAFT' && canEditSchedule(user.role) && (
          <Button onClick={() => runWorkflow('submit')} disabled={actionBusy || checking || !checked} aria-describedby={checked ? undefined : 'submit-hint'}>
            ส่งตรวจทาน
          </Button>
        )}
        {schedule.status === 'REVIEW' && canApprove && (
          <>
            <Button
              onClick={() => runWorkflow('approve')}
              disabled={actionBusy || checking || !passedCheck}
              aria-describedby={passedCheck ? undefined : 'approve-hint'}
            >
              อนุมัติ
            </Button>
            <Button variant="secondary" onClick={() => runWorkflow('sendBack')} disabled={actionBusy}>
              ตีกลับไปแก้ไข
            </Button>
          </>
        )}
        {schedule.status === 'APPROVED' && canApprove && (
          <>
            <Button onClick={() => runWorkflow('publish')} disabled={actionBusy}>
              ประกาศใช้ตารางเวร
            </Button>
            <Button variant="secondary" onClick={() => runWorkflow('sendBack')} disabled={actionBusy}>
              ตีกลับไปแก้ไข
            </Button>
          </>
        )}
        <Button variant="secondary" onClick={handleCheckConflicts} disabled={checking}>
          {checking ? 'กำลังตรวจสอบ...' : 'ตรวจกฎการจัดเวร'}
        </Button>
        {editable && (
          <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-700">
            <legend className="sr-only">ความยาวเวร</legend>
            {([8, 12] as const).map((size) => (
              <label key={size} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={shiftSizes.includes(size)}
                  disabled={shiftSizes.length === 1 && shiftSizes[0] === size}
                  onChange={() => toggleSize(size)}
                />
                ตารางเวร {size} ชั่วโมง
              </label>
            ))}
          </fieldset>
        )}
        {editable && (
          <Button
            variant="secondary"
            onClick={startAutoSuggest}
            disabled={aiWorking}
          >
            ให้ AI จัดเวรให้
          </Button>
        )}
        {editable && (
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={useForecast} onChange={(e) => setUseForecast(e.target.checked)} />
            ใช้กำลังคนที่คาดการณ์
          </label>
        )}
        {editable && schedule.status !== 'APPROVED' && (
          <Button
            variant="danger"
            onClick={() => {
              setClearError(null);
              setClearOpen(true);
            }}
            disabled={actionBusy || schedule.assignments.length === 0}
          >
            ล้างข้อมูล
          </Button>
        )}
        <Button variant="ghost" onClick={() => setLogsOpen((v) => !v)}>
          {logsOpen ? 'ซ่อนประวัติการแก้ไข' : 'ดูประวัติการแก้ไข'}
        </Button>
        {schedule.status === 'DRAFT' && canEditSchedule(user.role) && !checked && (
          <p id="submit-hint" className="order-last w-full text-sm text-ink-muted">
            {conflictResult
              ? 'ตารางเปลี่ยนหลังตรวจครั้งล่าสุด กด "ตรวจกฎการจัดเวร" อีกครั้งก่อนส่งตรวจทาน'
              : 'กด "ตรวจกฎการจัดเวร" ก่อน จึงจะส่งตรวจทานได้'}
          </p>
        )}
        {schedule.status === 'REVIEW' && canApprove && !passedCheck && (
          <p id="approve-hint" className="order-last w-full text-sm text-ink-muted">
            {conflictResult && !checkIsCurrent
              ? 'ตารางเปลี่ยนหลังตรวจครั้งล่าสุด กด "ตรวจกฎการจัดเวร" อีกครั้งก่อนอนุมัติ'
              : conflictResult
                ? 'ยังอนุมัติไม่ได้ แก้ความขัดแย้งด้านล่างแล้วกด "ตรวจกฎการจัดเวร" อีกครั้ง'
                : 'กด "ตรวจกฎการจัดเวร" ให้ไม่พบความขัดแย้งก่อน จึงจะอนุมัติได้'}
          </p>
        )}
        {canExportSchedule(user.role) && (
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" onClick={() => downloadScheduleExport(schedule.id, 'pdf')}>
              ส่งออก PDF
            </Button>
            <Button variant="secondary" onClick={() => downloadScheduleExport(schedule.id, 'xlsx')}>
              ส่งออก Excel
            </Button>
          </div>
        )}
      </Card>

      {deleteOpen && (
        <DeleteScheduleModal
          schedule={{ id: schedule.id, month: schedule.month, year: schedule.year, wardName: schedule.ward?.name, shiftCount: schedule.assignments.length }}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => router.push('/schedules')}
        />
      )}
      {clearOpen && (
        <Modal title="ล้างข้อมูลตารางเวร" onClose={() => setClearOpen(false)}>
          <div className="space-y-4">
            {clearError && <Alert kind="error">{clearError}</Alert>}
            <p>
              เวรและ OT ทั้งหมด <strong>{schedule.assignments.length} เวร</strong> ของ {schedule.ward?.name} เดือน{THAI_MONTHS[schedule.month - 1]}{' '}
              {schedule.year + 543} จะถูกลบ และกดย้อนกลับไม่ได้
            </p>
            <p className="text-sm text-ink-muted">วันลา กฎการจัดเวร รายชื่อบุคลากร และตารางเดือนอื่นไม่เปลี่ยน</p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setClearOpen(false)} disabled={actionBusy}>
                ยกเลิก
              </Button>
              <Button variant="danger" onClick={clearSchedule} disabled={actionBusy}>
                {actionBusy ? 'กำลังล้าง...' : `ล้าง ${schedule.assignments.length} เวร`}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {schedule.status !== 'PUBLISHED' && canEditSchedule(user.role) && (
        <FatiguePreviewCard key={schedule.assignments.map((a) => a.id).join()} scheduleId={schedule.id} />
      )}

      {/* FR-A10: ผลตรวจความขัดแย้ง */}
      {conflictResult && (checkIsCurrent || !conflictResult.is_valid) && (
        <Alert kind={conflictResult.is_valid ? 'success' : 'error'}>
          {conflictResult.is_valid ? (
            'ไม่พบความขัดแย้งกับกฎการจัดเวร'
          ) : (
            <div>
              <p className="font-medium">{checkIsCurrent ? '' : 'ผลตรวจก่อนแก้ตาราง: '}พบความขัดแย้ง {conflictResult.violations.length} รายการ{conflictResult.violations.length > 30 ? ' (เลื่อนในกรอบเพื่อดูทั้งหมด)' : ''}:</p>
              <FindingList label="รายการขัดแย้ง" items={conflictResult.violations.map((v) => v.message)} />
            </div>
          )}
        </Alert>
      )}

      {conflictResult && checkIsCurrent && <RuleWarnings warnings={conflictResult.warnings} />}

      {/* FR-AI01 (MVP 2 Sprint 5): สถานะงาน AI + Preview Overlay + Quality Metrics */}
      {!aiJob && aiJobError && <Alert kind="error">{aiJobError}</Alert>}
      {aiWorking && <AiWorking queued={aiJob?.status !== 'RUNNING'} error={aiJobError} onLeave={discardAiJob} />}
      {aiJob && !aiWorking && (
        <Card className="mb-4">
          {unstaffedShifts.length > 0 && aiJob.status !== 'FAILED' && (
            <div className="mb-3">
              <Alert kind="error">
                ยังไม่ได้กำหนดจำนวนคนที่ต้องใช้ของ{unstaffedShifts.join(' และ')} ตารางที่ได้อาจไม่มีคนขึ้นเวรนี้
                ให้กดคาดการณ์กำลังคนของหอนี้ก่อน หรือตั้งกฎจำนวนขั้นต่ำต่อเวร แล้วให้ AI จัดใหม่
              </Alert>
            </div>
          )}
          {aiJobError && <Alert kind="error">{aiJobError}</Alert>}

          {aiJob.status === 'FAILED' && (
            <div>
              <Alert kind="error">
                <p className="font-medium">AI จัดเวรให้ไม่สำเร็จ</p>
                <p className="mt-1">{aiJob.infeasibleReason?.explanation ?? 'เกิดข้อผิดพลาดไม่ทราบสาเหตุ'}</p>
                {aiJob.infeasibleReason && aiJob.infeasibleReason.conflicting_rule_keys.length > 0 && (
                  <p className="mt-1 text-xs">
                    เงื่อนไขที่ขัดแย้งกัน: {aiJob.infeasibleReason.conflicting_rule_keys.map((k) => RULE_LABELS[k] ?? k).join(', ')}
                  </p>
                )}
                {aiJob.infeasibleReason && aiJob.infeasibleReason.suggested_relaxations.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-xs">
                    {aiJob.infeasibleReason.suggested_relaxations.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                )}
              </Alert>
              <Button variant="ghost" onClick={discardAiJob} className="mt-2">
                ปิด
              </Button>
            </div>
          )}

          {aiJob.status === 'SUCCEEDED' && aiJob.resultPayload && (
            <div>
              <p className="mb-2 font-medium">
                ผลเสนอของ AI {aiJob.resultPayload.status === 'TIMEOUT_BEST_EFFORT' ? '(หมดเวลา — ใช้คำตอบที่ดีที่สุดที่หาได้)' : '(คำตอบที่ดีที่สุด)'}
              </p>
              <div className="mb-3 flex flex-wrap gap-4 text-sm">
                <div>
                  <span className="text-ink-muted">ดัชนีความเป็นธรรม: </span>
                  <span className="font-medium">
                    {aiJob.resultPayload.quality_score?.fairness_index != null
                      ? `${(aiJob.resultPayload.quality_score.fairness_index * 100).toFixed(0)}%`
                      : '-'}
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted">ค่าความเหลื่อมล้ำ (0 = เท่ากันทุกคน): </span>
                  <span className="font-medium">
                    {aiJob.resultPayload.quality_score?.gini_coefficient?.toFixed(2) ?? '-'}
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted">คาด OT รวม: </span>
                  <span className="font-medium">
                    {aiJob.resultPayload.quality_score?.predicted_total_ot_hours?.toFixed(1) ?? '-'} ชม.
                  </span>
                </div>
              </div>
              <p className="mb-2 text-sm text-gray-600">
                {forecastUsed
                  ? 'จัดตามกำลังคนที่คาดการณ์ของเดือนนี้'
                  : 'จัดตามจำนวนคนขั้นต่ำในกฎ (ไม่ได้ใช้ผลคาดการณ์ หรือผลคาดการณ์ยังไม่ครบทั้งเดือน)'}
              </p>
              <p className="mb-2 text-xs text-ink-muted">
                ช่องที่มีเส้นประคือข้อเสนอของ AI กดเพื่อดูเหตุผล แล้วกด &quot;ใช้ผลเสนอนี้&quot; เพื่อบันทึก
              </p>
              <div className="flex gap-2">
                <Button onClick={applyAiJob} disabled={applyingAiJob}>
                  {applyingAiJob ? 'กำลังบันทึก...' : 'ใช้ผลเสนอนี้'}
                </Button>
                <Button variant="secondary" onClick={discardAiJob} disabled={applyingAiJob}>
                  ไม่ใช้
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* FR-AI01 (AIP-01): Explain Popover ของช่องที่เลือกบน Preview */}
      {explainCell && (
        <Card className="mb-4 border-l-4 border-violet-600">
          <div className="mb-1 flex items-center justify-between">
            <p className="font-medium">
              เหตุผลของ AI — {formatDay(explainCell.date)} {shiftTypes.find((t) => t.code === explainCell.shift_type_code)?.name}
            </p>
            <button onClick={() => setExplainCell(null)} className="text-sm text-ink-muted hover:text-gray-700">
              ปิด ✕
            </button>
          </div>
          <ul className="list-disc pl-5 text-sm text-gray-700">
            {explainCell.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
          {explainCell.change_impact_if_swapped && (
            <p className="mt-2 text-sm text-gray-500">
              <span className="font-medium">ผลกระทบถ้าเปลี่ยนตัว:</span> {explainCell.change_impact_if_swapped}
            </p>
          )}
        </Card>
      )}

      {/* FR-A09: ประวัติการแก้ไข */}
      {logsOpen && (
        <Card className="mb-4">
          <h2 className="mb-2 font-medium">ประวัติการแก้ไข</h2>
          {changeLogs === null ? (
            <Spinner />
          ) : changeLogs.length === 0 ? (
            <p className="text-sm text-ink-muted">ยังไม่มีประวัติการแก้ไข</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {changeLogs.map((log) => (
                <li key={log.id} className="border-b border-gray-100 pb-2">
                  <p className="text-ink-muted">
                    {formatDateTime(log.createdAt)} โดย <span className="font-medium text-ink">{log.changedBy}</span>
                  </p>
                  {log.details.map((d) => (
                    <p key={d}>{d}</p>
                  ))}
                  {log.reason && <p className="text-gray-600">เหตุผล: {log.reason}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <div role="tablist" aria-label="มุมมองตารางเวร" className="mb-2 flex gap-1 border-b border-gray-200">
        {(
          [
            ['roster', 'ตารางเวร'],
            ['people', 'รายบุคคล'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            id={`tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`panel-${key}`}
            onClick={() => {
              closeCell();
              setTab(key);
            }}
            className={`-mb-px border-b-2 px-5 py-2 text-base font-medium ${tab === key ? 'border-brand text-brand' : 'border-transparent text-ink-muted hover:text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'roster' && (
        <div role="tabpanel" id="panel-roster" aria-labelledby="tab-roster" className="lg:flex lg:min-h-[24rem] lg:flex-1 lg:flex-col">
          <RosterGrid
            className="lg:min-h-0 lg:flex-1 lg:basis-0 lg:overflow-y-auto"
            people={people}
            days={view === 'week' ? (weeks[weekIndex] ?? []) : weeks.flat()}
            view={view}
            shiftFilter={shiftFilter}
            emptyLabel="ไม่มีบุคลากรประจำหอผู้ป่วยนี้"
            cellOf={(userId, date) => {
              const key = `${userId}_${date}`;
              const proposal = previewMap.get(key);
              return {
                shifts: shiftMap.get(key),
                proposed: proposal && shiftTypes.find((t) => t.code === proposal.shift_type_code),
                leave: leaveOf(userId, date),
                off: scheduled.has(userId),
                violation: violationKeys.has(key),
              };
            }}
            onDropShift={editable ? handleDrop : undefined}
            onCellClick={(person, date, anchor) => {
              const key = `${person.id}_${date}`;
              const proposal = previewMap.get(key);
              if (proposal) setExplainCell(proposal);
              else if (shiftMap.has(key)) setOpenCell({ person, date, anchor, mode: 'card' });
              else if (editable) setOpenCell({ person, date, anchor, mode: 'edit' });
            }}
          />
          <div className="sticky bottom-0 z-20 mt-1 bg-white py-3">
            <ShiftLegend shiftTypes={visibleShifts} draggable={editable} />
            {editable && <p className="mt-2 text-sm text-ink-muted">กดช่องในตารางเพื่อกำหนดเวร หรือลากป้ายเวรด้านบนไปวาง</p>}
          </div>
        </div>
      )}

      {openCell && (
        <Popover
          key={`${openCell.person.id}${openCell.date}`}
          anchor={openCell.anchor}
          label={openCell.mode === 'edit' ? 'กำหนดเวร' : openCell.mode === 'add' ? 'เพิ่มเวร' : 'รายละเอียดเวร'}
          onClose={closeCell}
        >
          {openCell.mode === 'card' && openShifts.length > 0 ? (
            <ShiftCard
              person={openCell.person}
              date={openCell.date}
              shifts={openShifts}
              wardName={schedule.ward?.name}
              onClose={closeCell}
              onEdit={editable ? (assignmentId) => setOpenCell({ ...openCell, mode: 'edit', assignmentId }) : undefined}
              claims={
                schedule.status === 'PUBLISHED' && canEditSchedule(user.role)
                  ? { ids: new Set(schedule.assignments.filter((a) => a.overtimeClaimed).map((a) => a.id)), onToggle: toggleClaim }
                  : undefined
              }
              onAdd={editable && openShifts.length < visibleShifts.length ? () => setOpenCell({ ...openCell, mode: 'add' }) : undefined}
              onDelete={
                editable
                  ? async (assignmentId) => {
                      closeCell();
                      try {
                        await removeShift(assignmentId);
                        const summary = await schedulesApi.summary(schedule.id);
                        setSchedule((prev) => prev && { ...prev, summary });
                      } catch (err) {
                        setActionError(err instanceof ApiError ? err.message : 'ลบเวรไม่สำเร็จ');
                      }
                    }
                  : undefined
              }
            />
          ) : (
            <ShiftEditor
              person={openCell.person}
              date={openCell.date}
              key={openCell.mode}
              current={editing?.shift}
              currentOvertime={editing?.overtime}
              taken={openCell.mode === 'add' ? openShifts.map((s) => s.shift.id) : undefined}
              shiftTypes={visibleShifts}
              occupied={new Set(schedule.assignments.filter((a) => a.userId === openCell.person.id).map((a) => a.date.slice(0, 10)))}
              onSave={(dates, shiftTypeId, isOvertime) =>
                saveDays(openCell.person.id, dates, shiftTypeId, {
                  isOvertime,
                  add: openCell.mode === 'add' || undefined,
                  edit: editing && { date: openCell.date, assignmentId: editing.id },
                })
              }
              onClose={closeCell}
            />
          )}
        </Popover>
      )}

      {/* FR-A08: สรุปจำนวนเวร/ชั่วโมงต่อบุคคล */}
      {tab === 'people' && (
        <div role="tabpanel" id="panel-people" aria-labelledby="tab-people" className="overflow-x-auto rounded-xl border border-gray-200 lg:min-h-[24rem] lg:flex-1 lg:basis-0 lg:overflow-y-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 z-10 border-b border-gray-200 bg-white text-gray-500 shadow-sm">
              <tr>
                <th className="px-4 py-2">บุคลากร</th>
                <th className="px-4 py-2">จำนวนเวร</th>
                <th className="px-4 py-2">ชั่วโมงรวม</th>
                <th className="px-4 py-2">เวร OT</th>
                <th className="px-4 py-2">ลาพักร้อน (วัน)</th>
                {visibleShifts.map((s) => (
                  <th key={s.id} className="px-4 py-2">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {schedule.summary.map((row) => (
                <tr key={row.userId} className="border-b border-gray-100">
                  <td className="px-4 py-2">
                    {row.fullName} <span className="text-xs text-ink-muted">({row.employeeCode})</span>
                  </td>
                  <td className="px-4 py-2">{row.totalShifts}</td>
                  <td className="px-4 py-2">{row.totalHours.toFixed(1)}</td>
                  <td className="px-4 py-2">{row.overtimeShifts}</td>
                  <td className="px-4 py-2">{row.vacationDays}</td>
                  {visibleShifts.map((s) => (
                    <td key={s.id} className="px-4 py-2">
                      {row.byShiftTypeCode[s.code] ?? 0}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
