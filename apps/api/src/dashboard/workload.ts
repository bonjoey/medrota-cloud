import { ShiftKind } from '../common/utils/shift-kind.util';
import { shiftDateKey } from '../common/utils/zoned-time.util';

export interface WorkedShift {
  userId: string;
  date: string; // YYYY-MM-DD
  hours: number;
  kind: ShiftKind;
}

const LONG_WEEK_HOURS = 60;
const weekStart = (date: string) => shiftDateKey(date, -((new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7));

/**
 * สรุปภาระงานต่อคนจากตารางเวร
 *
 * shifts ต้องรวมวันก่อนและหลังเดือนด้วย ไม่เช่นนั้นเวรที่ต่อเนื่องข้ามเดือนและสัปดาห์คร่อมเดือนจะนับขาด
 * นับเฉพาะคนที่มีเวรในเดือนที่ขอ
 */
export function summarizeWorkload(shifts: WorkedShift[], inMonth: (date: string) => boolean) {
  const people = new Map<string, WorkedShift[]>();
  for (const s of shifts) people.set(s.userId, [...(people.get(s.userId) ?? []), s]);

  const streaks = { under3: 0, three: 0, four: 0, over4: 0 };
  const longWeekUserIds: string[] = [];
  let maxStreak = 0;
  let total = 0;
  let nights = 0;
  let counted = 0;

  for (const [userId, rows] of people) {
    const mine = rows.filter((r) => inMonth(r.date));
    if (mine.length === 0) continue;
    counted += 1;
    total += mine.length;
    nights += mine.filter((r) => r.kind === 'NIGHT').length;

    const days = [...new Set(rows.map((r) => r.date))].sort();
    let longest = 0;
    let run: string[] = [];
    const close = () => {
      if (run.some(inMonth)) longest = Math.max(longest, run.length);
    };
    for (const day of days) {
      if (run.length && shiftDateKey(run[run.length - 1], 1) !== day) {
        close();
        run = [];
      }
      run.push(day);
    }
    close();
    if (longest < 3) streaks.under3 += 1;
    else if (longest === 3) streaks.three += 1;
    else if (longest === 4) streaks.four += 1;
    else streaks.over4 += 1;
    maxStreak = Math.max(maxStreak, longest);

    const weeks = new Map<string, { hours: number; touches: boolean }>();
    for (const r of rows) {
      const key = weekStart(r.date);
      const week = weeks.get(key) ?? { hours: 0, touches: false };
      week.hours += r.hours;
      week.touches ||= inMonth(r.date);
      weeks.set(key, week);
    }
    if ([...weeks.values()].some((w) => w.touches && w.hours > LONG_WEEK_HOURS)) longWeekUserIds.push(userId);
  }

  return {
    people: counted,
    streaks,
    maxStreak,
    nightPercent: total ? Math.round((nights / total) * 1000) / 10 : null,
    longWeekUserIds,
  };
}
