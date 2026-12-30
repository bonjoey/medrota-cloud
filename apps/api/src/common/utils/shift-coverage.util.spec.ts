import { isLongShift, leastStaffed, shiftsOfSize, slotsOf } from './shift-coverage.util';

const M = { startTime: '08:00', endTime: '16:00' };
const A = { startTime: '16:00', endTime: '00:00' };
const N = { startTime: '00:00', endTime: '08:00' };
const D12 = { startTime: '08:00', endTime: '20:00' };
const N12 = { startTime: '20:00', endTime: '08:00' };

describe('shift coverage', () => {
  it('แยกเวร 8 และ 12 ชม.', () => {
    expect([M, A, N, D12, N12].map(isLongShift)).toEqual([false, false, false, true, true]);
    expect(shiftsOfSize([M, D12, N, N12], [12])).toEqual([D12, N12]);
    expect(shiftsOfSize([M, D12], [8, 12])).toEqual([M, D12]);
  });

  it('คน 12 ชม. นับในทุกช่วงที่อยู่ และเวรบ่ายนับช่วงที่คนน้อยที่สุด', () => {
    expect(leastStaffed(slotsOf(M), [D12, M])).toBe(2);
    expect(leastStaffed(slotsOf(A), [D12, D12, N12])).toBe(1);
    expect(leastStaffed(slotsOf(A), [D12, D12])).toBe(0);
    expect(leastStaffed(slotsOf(N), [N12, N])).toBe(2);
  });
});
