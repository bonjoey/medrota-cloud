/**
 * คำนวณความยาวเวร (ชั่วโมง) จาก startTime/endTime รูปแบบ "HH:MM"
 * ใช้ร่วมกันระหว่าง ShiftTypes (ตรวจความสมเหตุสมผลตอนสร้าง) และ Schedules (คำนวณสรุปชั่วโมง)
 *
 * crossesMidnight=true หมายถึงเวรที่ endTime "วันถัดไป" เช่น 20:00-08:00 (ข้ามเที่ยงคืน)
 */
export function computeShiftHours(startTime: string, endTime: string, _crossesMidnight = false): number {
  const toMinutes = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };

  const startMin = toMinutes(startTime);
  let endMin = toMinutes(endTime);

  // บวก 24 ชม. เฉพาะเมื่อเวลาเลิก "ไม่เกิน" เวลาเริ่มจริง ๆ — เวรดึก 00:00-08:00 ที่ตั้ง
  // crossesMidnight=true ไว้ให้ Solver รู้ว่าเป็นเวรดึก ยาว 8 ชม. ไม่ใช่ 32 ชม.
  if (endMin <= startMin) {
    endMin += 24 * 60;
  }

  return Math.round(((endMin - startMin) / 60) * 100) / 100;
}
