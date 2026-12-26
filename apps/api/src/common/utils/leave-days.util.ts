import type { LeaveType, Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { dateFromKey, dateKeyOf, shiftDateKey, toMinutes } from './zoned-time.util';

export interface LeaveDay {
  userId: string;
  date: string;
  leaveType: LeaveType;
}

/** วันลาที่อนุมัติแล้ว แตกเป็นรายวันในช่วง [first, next) */
export async function fetchLeaveDays(prisma: PrismaService, user: Prisma.UserWhereInput, first: string, next: string): Promise<LeaveDay[]> {
  const leaves = await prisma.leaveRequest.findMany({
    where: { status: 'APPROVED', user, startDate: { lt: dateFromKey(next) }, endDate: { gte: dateFromKey(first) } },
    select: { userId: true, leaveType: true, startDate: true, endDate: true },
  });
  return leaves.flatMap(({ userId, leaveType, startDate, endDate }) => {
    const days: LeaveDay[] = [];
    for (let d = dateKeyOf(startDate); d <= dateKeyOf(endDate) && d < next; d = shiftDateKey(d, 1)) if (d >= first) days.push({ userId, date: d, leaveType });
    return days;
  });
}

/**
 * เวรที่ยังค้างในวันลาไม่นับเป็นการปฏิบัติงาน
 * ยกเว้นเวรดึกที่เริ่มหลังเที่ยงคืน เพราะทำงานจริงเช้ามืดของวันถัดไป (ใบเวรเขียนว่า "Vด")
 */
export function dutyFilter(leaveDays: LeaveDay[]) {
  const off = new Set(leaveDays.map((l) => `${l.userId}_${l.date}`));
  return (a: { userId: string; date: Date; shiftType: { startTime: string; endTime: string; crossesMidnight: boolean } }) =>
    !off.has(`${a.userId}_${dateKeyOf(a.date)}`) || (a.shiftType.crossesMidnight && toMinutes(a.shiftType.endTime) > toMinutes(a.shiftType.startTime));
}
