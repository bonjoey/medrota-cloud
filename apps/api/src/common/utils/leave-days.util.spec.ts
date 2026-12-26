import { dutyFilter } from './leave-days.util';

const M = { startTime: '08:00', endTime: '16:00', crossesMidnight: false };
const N = { startTime: '00:00', endTime: '08:00', crossesMidnight: true };
const EVENING = { startTime: '20:00', endTime: '08:00', crossesMidnight: true };
const on = (userId: string, day: string, shiftType: typeof M) => ({ userId, date: new Date(`2025-01-${day}T00:00:00Z`), shiftType });

it('เวรในวันลาไม่นับ ยกเว้นเวรดึกที่เริ่มหลังเที่ยงคืน', () => {
  const counts = dutyFilter([{ userId: 'a', date: '2025-01-18', leaveType: 'VACATION' }]);
  expect(counts(on('a', '18', M))).toBe(false);
  expect(counts(on('a', '18', EVENING))).toBe(false);
  expect(counts(on('a', '18', N))).toBe(true);
  expect(counts(on('a', '19', M))).toBe(true);
  expect(counts(on('b', '18', M))).toBe(true);
});
