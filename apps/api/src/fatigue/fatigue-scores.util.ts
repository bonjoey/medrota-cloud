import type { PrismaService } from '../prisma/prisma.service';
import { dateFromKey, monthRange, shiftDateKey } from '../common/utils/zoned-time.util';

/** BP-05 ขั้นที่ 5: คะแนนสูงสุดใน 7 วันก่อนขึ้นเดือน ส่งกลับให้ Solver ผ่อนเวรช่วงต้นเดือน */
export async function fetchPriorFatigueScores(prisma: PrismaService, wardId: string, year: number, month: number) {
  const { first } = monthRange(year, month);
  const rows = await prisma.fatigueScore.groupBy({
    by: ['userId'],
    where: {
      user: { primaryWardId: wardId },
      scoreDate: { gte: dateFromKey(shiftDateKey(first, -7)), lt: dateFromKey(first) },
    },
    _max: { score: true },
  });
  return Object.fromEntries(rows.map((r) => [r.userId, r._max.score ?? 0]));
}
