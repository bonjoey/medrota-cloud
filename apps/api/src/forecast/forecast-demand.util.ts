import type { PrismaService } from '../prisma/prisma.service';
import type { RequiredByShift } from '../ai-service/ai-service.client';
import { dateFromKey, dateKeyOf, monthRange } from '../common/utils/zoned-time.util';

/**
 * FR-AI02 ขั้นที่ 4: กำลังคนที่คาดการณ์ของเดือนที่จะจัดเวร ในรูปแบบ required_fte ของ services/ai
 * คืน null ถ้าการคาดการณ์ล่าสุดครอบคลุมไม่ครบทั้งเดือน (ไม่ใช้ครึ่งเดือนเพราะจะกระจายเวรไม่เท่ากัน)
 */
export async function fetchForecastDemand(prisma: PrismaService, wardId: string, year: number, month: number) {
  const range = monthRange(year, month);
  const run = await prisma.forecastRun.findFirst({
    where: { wardId },
    orderBy: { createdAt: 'desc' },
    include: {
      points: { where: { date: { gte: dateFromKey(range.first), lt: dateFromKey(range.next) } }, orderBy: { date: 'asc' } },
    },
  });
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (!run || run.points.length < days) return null;
  return run.points.flatMap((p) =>
    Object.entries(p.required as unknown as RequiredByShift).map(([code, n]) => ({
      date: dateKeyOf(p.date),
      shift_type_code: code,
      rn: n.RN,
      pn: n.PN,
      na: n.NA,
    })),
  );
}
