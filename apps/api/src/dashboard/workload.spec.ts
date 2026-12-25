import { summarizeWorkload, WorkedShift } from './workload';
import { monthRange } from '../common/utils/zoned-time.util';
import { shiftKindOf } from '../common/utils/shift-kind.util';

const { inMonth } = monthRange(2026, 11);
const days = (userId: string, dates: string[], hours = 8, kind: WorkedShift['kind'] = 'MORNING') =>
  dates.map((date) => ({ userId, date, hours, kind }));

describe('summarizeWorkload', () => {
  it('นับเวรต่อเนื่องที่คร่อมต้นเดือน', () => {
    const r = summarizeWorkload(days('a', ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-05']), inMonth);
    expect(r.maxStreak).toBe(4);
    expect(r.streaks).toEqual({ under3: 0, three: 0, four: 1, over4: 0 });
  });

  it('ไม่นับช่วงต่อเนื่องที่อยู่นอกเดือนทั้งช่วง และไม่นับคนที่ไม่มีเวรในเดือน', () => {
    const outside = ['2026-10-25', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29'];
    const r = summarizeWorkload([...days('a', [...outside, '2026-11-10']), ...days('b', outside)], inMonth);
    expect(r).toMatchObject({ people: 1, maxStreak: 1 });
  });

  it('ชั่วโมงต่อสัปดาห์ต้องเกิน 60 ไม่ใช่เท่ากับ 60', () => {
    const week = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'];
    const r = summarizeWorkload([...days('equal', week, 12), ...days('over', [...week, '2026-11-14'], 12)], inMonth);
    expect(r.longWeekUserIds).toEqual(['over']);
  });

  it('ไม่มีเวรเลยคืน null แทน 0%', () => {
    expect(summarizeWorkload([], inMonth)).toMatchObject({ people: 0, nightPercent: null });
  });
});

it.each([
  ['08:00', 'MORNING'],
  ['16:00', 'AFTERNOON'],
  ['00:00', 'NIGHT'],
  ['20:00', 'NIGHT'],
])('shiftKindOf(%s) = %s', (start, kind) => expect(shiftKindOf(start)).toBe(kind));
