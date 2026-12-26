import { zonedToUtc } from '../common/utils/zoned-time.util';
import { computeShiftHours } from '../common/utils/shift-time.util';
import {
  AssignmentInput,
  AttendanceInput,
  calculateMonth,
  calculationHash,
  otAmountSatang,
  PolicyInput,
} from './overtime.calculator';

const TZ = 'Asia/Bangkok';
const SHIFTS = {
  M: { startTime: '08:00', endTime: '16:00', crossesMidnight: false, multiplier: 1 },
  A: { startTime: '16:00', endTime: '00:00', crossesMidnight: false, multiplier: 1.1 },
  N: { startTime: '00:00', endTime: '08:00', crossesMidnight: true, multiplier: 1.3 },
};
const basePolicy: PolicyInput = {
  method: 'AFTER_SHIFT',
  monthlyStandardMinutes: null,
  graceMinutes: 15,
  minOtMinutes: 30,
  roundingMinutes: 30,
  midnightShiftNextDay: true,
};
const at = (wall: string) => {
  const [d, t] = wall.split(' ');
  const [h, m] = t.split(':').map(Number);
  return zonedToUtc(d, h * 60 + m, TZ);
};
const shift = (date: string, code: keyof typeof SHIFTS): AssignmentInput => ({
  id: `${date}-${code}`,
  wardId: 'w',
  date,
  shiftCode: code,
  shiftName: code,
  ...SHIFTS[code],
});
let n = 0;
const punch = (i: string | null, o: string | null, flagged = false): AttendanceInput => ({
  id: `r${(n += 1)}`,
  clockIn: i ? at(i) : null,
  clockOut: o ? at(o) : null,
  flagged,
});
const run = (assignments: AssignmentInput[], attendance: AttendanceInput[], policy: Partial<PolicyInput> = {}, leave: string[] = []) =>
  calculateMonth({
    month: 11,
    year: 2026,
    timeZone: TZ,
    policy: { ...basePolicy, ...policy },
    hourlyRateSatang: 10000,
    assignments,
    attendance,
    isOnLeave: (d) => leave.includes(d),
  });

describe('calculateMonth', () => {
  describe('นับเฉพาะเวรที่ติ๊ก OT', () => {
    const ticked = { method: 'TICKED_SHIFT' as const };
    const ot = (date: string, code: keyof typeof SHIFTS) => ({ ...shift(date, code), isOvertime: true });

    it('อยู่ต่อหลังเลิกเวรโดยไม่ได้ติ๊ก ไม่เป็น OT', () => {
      const [l] = run([shift('2026-11-02', 'A')], [punch('2026-11-02 16:00', '2026-11-03 02:00')], ticked);
      expect([l.calculatedOtMinutes, l.actualMinutes, l.needsReview]).toEqual([0, 600, false]);
    });

    it('เวรที่ติ๊กได้เต็มเวรพอดี ไม่ขึ้นกับสายเล็กน้อย การอยู่ต่อ หรือตัวคูณของเวร', () => {
      const [late, over] = run(
        [ot('2026-11-02', 'N'), ot('2026-11-05', 'A')],
        [punch('2026-11-03 00:30', '2026-11-03 08:00'), punch('2026-11-05 16:00', '2026-11-06 02:00')],
        ticked,
      );
      for (const l of [late, over]) expect([l.calculatedOtMinutes, l.multiplier, l.needsReview]).toEqual([480, 1, false]);
    });

    it('เวรที่ติ๊กแต่ทำขาดเกิน 1 ชม. ต้องให้ผู้ตรวจยืนยัน ไม่มาเลยไม่ได้ OT', () => {
      const [half, absent] = run([ot('2026-11-02', 'M'), ot('2026-11-05', 'M')], [punch('2026-11-02 08:00', '2026-11-02 12:00')], ticked);
      expect([half.calculatedOtMinutes, half.needsReview]).toEqual([480, true]);
      expect([absent.kind, absent.calculatedOtMinutes]).toEqual(['ABSENT', 0]);
    });
  });

  it('เวรที่ติ๊ก OT นับทั้งเวรเป็น OT รวมเวลาที่ทำต่อหลังเลิกเวร', () => {
    const ot = { ...shift('2026-11-02', 'A'), isOvertime: true };
    expect(run([ot], [punch('2026-11-02 16:00', '2026-11-03 00:05')])[0]).toMatchObject({ actualMinutes: 480, calculatedOtMinutes: 480, multiplier: 1.1 });
    expect(run([ot], [punch('2026-11-02 16:00', '2026-11-03 01:00')])[0].calculatedOtMinutes).toBe(540);
    // มาสายเกินผ่อนผัน 40 นาที เหลือ 440 นาที ปัดลงทีละ 30
    expect(run([ot], [punch('2026-11-02 16:40', '2026-11-03 00:00')])[0].calculatedOtMinutes).toBe(420);
  });

  it('เวรปกติต่อด้วยเวร OT ในวันเดียว แตะบัตรครั้งเดียวยาว 16 ชม. ได้ OT เฉพาะเวรที่สอง', () => {
    const lines = run([shift('2026-11-02', 'M'), { ...shift('2026-11-02', 'A'), isOvertime: true }], [punch('2026-11-02 08:00', '2026-11-03 00:00')]);
    expect(lines.map((l) => [l.actualMinutes, l.calculatedOtMinutes])).toEqual([[480, 0], [480, 480]]);
  });

  it('เวรที่ติ๊ก OT แต่ไม่มา ไม่ได้ OT และต้องให้หัวหน้าตรวจ', () => {
    expect(run([{ ...shift('2026-11-02', 'M'), isOvertime: true }], [])[0]).toMatchObject({ kind: 'ABSENT', calculatedOtMinutes: 0, needsReview: true });
  });

  it('แบบสะสมทั้งเดือน: เวร OT ไม่กินชั่วโมงมาตรฐานของเวรปกติ', () => {
    const lines = run(
      [{ ...shift('2026-11-02', 'M'), isOvertime: true }, shift('2026-11-03', 'M')],
      [punch('2026-11-02 08:00', '2026-11-02 16:00'), punch('2026-11-03 08:00', '2026-11-03 16:00')],
      { method: 'MONTHLY_THRESHOLD', monthlyStandardMinutes: 480 },
    );
    expect(lines.map((l) => l.calculatedOtMinutes)).toEqual([480, 0]);
  });

  it('มาตามเวรภายในเวลาผ่อนผัน = ครบเวร ไม่มี OT', () => {
    const [l] = run([shift('2026-11-02', 'M')], [punch('2026-11-02 08:10', '2026-11-02 16:20')]);
    expect(l).toMatchObject({ kind: 'WORKED', actualMinutes: 480, lateMinutes: 0, calculatedOtMinutes: 0, needsReview: false });
  });

  it('OT หลังเลิกเวรปัดลงตามหน่วย และมาก่อนเวลาไม่นับ', () => {
    const [l] = run([shift('2026-11-02', 'M')], [punch('2026-11-02 06:00', '2026-11-02 18:44')]);
    expect(l).toMatchObject({ calculatedOtMinutes: 150, actualMinutes: 630 });
  });

  it('สายและกลับก่อนเกินผ่อนผันถูกหักตามจริง', () => {
    const [l] = run([shift('2026-11-02', 'M')], [punch('2026-11-02 08:40', '2026-11-02 15:00')]);
    expect(l).toMatchObject({ lateMinutes: 40, earlyLeaveMinutes: 60, actualMinutes: 380 });
  });

  it('เวรดึกของวันที่ 2 คือเช้ามืดวันที่ 3 ตามค่าเริ่มต้น และเปลี่ยนได้', () => {
    const p = [punch('2026-11-02 23:50', '2026-11-03 08:00')];
    expect(run([shift('2026-11-02', 'N')], p)[0]).toMatchObject({ kind: 'WORKED', actualMinutes: 480 });
    expect(run([shift('2026-11-03', 'N')], p, { midnightShiftNextDay: false })[0]).toMatchObject({ kind: 'WORKED' });
  });

  it('ควงเวรด้วยการสแกนคู่เดียว ไม่นับเวรถัดไปเป็น OT ซ้ำ', () => {
    const lines = run([shift('2026-11-02', 'N'), shift('2026-11-03', 'M')], [punch('2026-11-02 23:55', '2026-11-03 18:00')]);
    expect(lines.map((l) => [l.kind, l.actualMinutes, l.calculatedOtMinutes])).toEqual([
      ['WORKED', 480, 0],
      ['WORKED', 600, 120],
    ]);
  });

  it('รายการสแกนซ้อนกันไม่ทำให้ชั่วโมงเบิ้ล', () => {
    const [l] = run(
      [shift('2026-11-02', 'M')],
      [punch('2026-11-02 08:00', '2026-11-02 17:00'), punch('2026-11-02 08:01', '2026-11-02 17:00')],
    );
    expect(l).toMatchObject({ actualMinutes: 540, calculatedOtMinutes: 60 });
  });

  it('ขาดงาน ลา ข้อมูลไม่ครบ และงานนอกแผน แยกกันชัดและไม่ตี OT ให้เอง', () => {
    const lines = run(
      [shift('2026-11-02', 'M'), shift('2026-11-03', 'M'), shift('2026-11-04', 'M')],
      [punch('2026-11-04 08:00', null, true), punch('2026-11-10 08:00', '2026-11-10 16:00')],
      {},
      ['2026-11-03'],
    );
    expect(lines.map((l) => [l.kind, l.needsReview, l.calculatedOtMinutes])).toEqual([
      ['ABSENT', true, 0],
      ['LEAVE', false, 0],
      ['DATA_ISSUE', true, 0],
      ['UNPLANNED', true, 0],
    ]);
  });

  it('เวลาของเวรวันสุดท้ายเดือนก่อนไม่โผล่เป็นงานนอกแผนของเดือนนี้', () => {
    const lines = run([shift('2026-10-31', 'N')], [punch('2026-10-31 23:58', '2026-11-01 08:00')]);
    expect(lines).toEqual([]);
  });

  it('แบบสะสมทั้งเดือน นับเฉพาะส่วนที่เกินชั่วโมงมาตรฐาน', () => {
    const days = ['2026-11-02', '2026-11-03', '2026-11-04'];
    const lines = run(
      days.map((d) => shift(d, 'M')),
      days.map((d) => punch(`${d} 08:00`, `${d} 16:00`)),
      { method: 'MONTHLY_THRESHOLD', monthlyStandardMinutes: 1200 },
    );
    expect(lines.map((l) => l.calculatedOtMinutes)).toEqual([0, 0, 240]);
  });

  it('hash เปลี่ยนเมื่ออัตราหรือเวลาเปลี่ยนเท่านั้น', () => {
    const make = (out: string) => run([shift('2026-11-02', 'M')], [punch('2026-11-02 08:00', out)]);
    expect(calculationHash(make('2026-11-02 18:00'), 100)).toBe(calculationHash(make('2026-11-02 18:00'), 100));
    expect(calculationHash(make('2026-11-02 18:00'), 100)).not.toBe(calculationHash(make('2026-11-02 18:00'), 101));
    expect(calculationHash(make('2026-11-02 18:00'), 100)).not.toBe(calculationHash(make('2026-11-02 19:00'), 100));
  });
});

describe('จำนวนเงินและความยาวเวร', () => {
  it('คิดเป็นสตางค์และปัดครึ่งขึ้น', () => {
    expect(otAmountSatang(90, 10000, 1.3)).toBe(19500);
    expect(otAmountSatang(30, 8333, 1.1)).toBe(4583); // 4583.15
    expect(otAmountSatang(30, 1, 1)).toBe(1); // 0.5 สตางค์
  });

  it('เวรดึก 00:00-08:00 ยาว 8 ชั่วโมง ไม่ใช่ 32', () => {
    expect(computeShiftHours('00:00', '08:00', true)).toBe(8);
    expect(computeShiftHours('16:00', '00:00')).toBe(8);
    expect(computeShiftHours('20:00', '08:00', true)).toBe(12);
  });
});
