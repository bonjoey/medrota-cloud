import type { PrismaService } from '../prisma/prisma.service';
import type { ConflictCheckAssignmentPayload } from '../ai-service/ai-service.client';
import { dateFromKey, dateKeyOf, monthRange, shiftDateKey } from '../common/utils/zoned-time.util';

// ครบสัปดาห์จันทร์-อาทิตย์ที่คร่อมเดือน สำหรับกฎชั่วโมงต่อสัปดาห์
const PADDING_DAYS = 6;

/** เวรของคนกลุ่มนี้ช่วงวันก่อนและหลังเดือน ให้ตัวตรวจกฎเห็นเวรที่ต่อเนื่องข้ามเดือน */
export async function fetchAdjacentAssignments(
  prisma: PrismaService,
  userIds: string[],
  month: { year: number; month: number },
): Promise<ConflictCheckAssignmentPayload[]> {
  const { first, next } = monthRange(month.year, month.month);
  const rows = await prisma.scheduleAssignment.findMany({
    where: {
      userId: { in: [...new Set(userIds)] },
      OR: [
        { date: { gte: dateFromKey(shiftDateKey(first, -PADDING_DAYS)), lt: dateFromKey(first) } },
        { date: { gte: dateFromKey(next), lt: dateFromKey(shiftDateKey(next, PADDING_DAYS)) } },
      ],
    },
    select: { id: true, userId: true, date: true, isOvertime: true, overtimeClaimed: true, shiftType: { select: { code: true } } },
  });
  return rows.map((a) => ({
    assignment_id: a.id,
    user_id: a.userId,
    date: dateKeyOf(a.date),
    shift_type_code: a.shiftType.code,
    is_overtime: a.isOvertime || a.overtimeClaimed,
  }));
}
