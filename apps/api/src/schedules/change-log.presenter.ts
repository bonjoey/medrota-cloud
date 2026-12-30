import type { ScheduleChangeLog } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { thaiDay } from '../common/utils/zoned-time.util';

export const STATUS_LABELS: Record<string, string> = { DRAFT: 'ร่าง', REVIEW: 'รอตรวจทาน', APPROVED: 'อนุมัติแล้ว', PUBLISHED: 'ประกาศใช้แล้ว' };

interface ShiftSnapshot {
  userId?: string;
  shiftTypeId?: string;
  date?: string;
  isOvertime?: boolean;
  overtimeClaimed?: boolean;
}
interface ReplacementChange {
  date: string;
  shiftName: string;
  out: string[];
  in: string[];
}
type Json = Record<string, unknown>;

/** FR-A09: แปลงประวัติดิบเป็นข้อความว่าใครแก้อะไร เวรของใคร วันไหน */
export async function presentChangeLogs(prisma: PrismaService, hospitalId: string, logs: ScheduleChangeLog[]) {
  const swapOf = (l: ScheduleChangeLog) => l.beforeJson as { requesterAssignment?: ShiftSnapshot; counterpartyAssignment?: ShiftSnapshot } | null;
  const userIds = new Set<string>();
  for (const l of logs) {
    userIds.add(l.changedById);
    const swap = l.changeType === 'SHIFT_SWAP' ? swapOf(l) : null;
    for (const s of [l.beforeJson, l.afterJson, swap?.requesterAssignment, swap?.counterpartyAssignment] as Array<ShiftSnapshot | null | undefined>) {
      if (s?.userId) userIds.add(s.userId);
    }
  }
  const [users, shiftTypes] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...userIds] }, hospitalId }, select: { id: true, fullName: true } }),
    prisma.shiftType.findMany({ where: { hospitalId }, select: { id: true, name: true } }),
  ]);
  const names = new Map(users.map((u) => [u.id, u.fullName]));
  const shifts = new Map(shiftTypes.map((s) => [s.id, s.name]));
  const person = (id?: string) => (id && names.get(id)) || 'ไม่ทราบชื่อ';
  const shift = (s?: ShiftSnapshot | null) => (s?.shiftTypeId ? `${shifts.get(s.shiftTypeId) ?? 'เวรที่ถูกลบ'}${s.isOvertime ? ' (OT)' : ''}` : 'ไม่มีเวร');
  const day = (s?: ShiftSnapshot | null) => (s?.date ? thaiDay(s.date.slice(0, 10)) : '');

  const describe = (l: ScheduleChangeLog): string[] => {
    const before = l.beforeJson as Json | null;
    const after = l.afterJson as Json | null;
    switch (l.changeType) {
      case 'MANUAL_EDIT': {
        const slot = (after ?? before) as ShiftSnapshot | null;
        const who = `${person(slot?.userId)} วันที่ ${day(slot)}`;
        if (!before) return [`${who}: เพิ่ม${shift(after as ShiftSnapshot)}`];
        if (!after) return [`${who}: เอา${shift(before as ShiftSnapshot)}ออก`];
        const claimed = (after as ShiftSnapshot).overtimeClaimed;
        if (claimed !== undefined && claimed !== ((before as ShiftSnapshot).overtimeClaimed ?? false)) {
          return [`${who}: ${claimed ? 'นับ' : 'เลิกนับ'}${shift(after as ShiftSnapshot)}เป็น OT ในรายงาน OT (ตารางไม่เปลี่ยน)`];
        }
        return [`${who}: ${shift(before as ShiftSnapshot)} → ${shift(after as ShiftSnapshot)}`];
      }
      case 'STATUS_CHANGE':
        return [`เปลี่ยนสถานะ: ${STATUS_LABELS[String(before?.status)] ?? '-'} → ${STATUS_LABELS[String(after?.status)] ?? '-'}`];
      case 'CLEAR':
        return [`ล้างตารางเวรทั้งเดือน ${(before?.assignments as unknown[] | undefined)?.length ?? 0} เวร`];
      case 'AI_RESOLVE':
        return [`ใช้ตารางที่ AI จัด ${after?.assignmentCount ?? 0} เวร แทนตารางเดิมทั้งเดือน`];
      case 'INCREMENTAL_RESOLVE': {
        const changes = (after?.changes as ReplacementChange[] | undefined) ?? [];
        if (changes.length === 0) return [`หาคนแทนผู้ลา: เพิ่ม ${after?.added ?? 0} เวร เอาออก ${after?.removed ?? 0} เวร`];
        return changes.map((c) => `หาคนแทนผู้ลา ${thaiDay(c.date)} ${c.shiftName}: ${c.out.join(', ') || 'ไม่มีคนออก'} → ${c.in.join(', ') || 'ไม่ต้องมีคนแทน'}`);
      }
      case 'SHIFT_SWAP': {
        const a = swapOf(l)?.requesterAssignment;
        const b = swapOf(l)?.counterpartyAssignment;
        return [`แลกเวร: ${person(a?.userId)} (${day(a)} ${shift(a)}) ⇄ ${person(b?.userId)} (${day(b)} ${shift(b)})`];
      }
      default:
        return ['แก้ไขตารางเวร'];
    }
  };
  return logs.map((l) => ({
    id: l.id,
    createdAt: l.createdAt,
    changedBy: person(l.changedById),
    details: describe(l),
    // เหตุผลของสองแบบนี้ระบบเติมเอง ซ้ำกับรายละเอียดแล้ว
    reason: l.changeType === 'SHIFT_SWAP' || (l.changeType === 'MANUAL_EDIT' && !l.afterJson) ? null : l.reason,
  }));
}
