export const RULE_LABELS: Record<string, string> = {
  MIN_STAFF_PER_SHIFT: 'จำนวนเจ้าหน้าที่ขั้นต่ำต่อเวร',
  MAX_CONSECUTIVE_NIGHT_SHIFTS: 'จำนวนเวรดึกต่อเนื่องสูงสุด',
  MAX_CONSECUTIVE_SHIFTS: 'จำนวนเวรที่ขึ้นติดกันโดยไม่พักสูงสุด',
  MIN_REST_HOURS: 'ห้ามขึ้นเวรต่อกันโดยพักไม่พอ',
  APPROVED_LEAVE_BLOCK: 'ห้ามจัดเวรช่วงที่มีใบลาอนุมัติแล้ว',
  NIGHT_SHIFT_FAIRNESS: 'ความเป็นธรรมของเวรดึก',
  HOLIDAY_SHIFT_FAIRNESS: 'ความเป็นธรรมของเวรวันหยุด',
  SHIFT_PATTERN_CONTINUITY: 'ความต่อเนื่องของรูปแบบเวร',
  PERSONAL_PREFERENCE: 'ความต้องการส่วนบุคคล',
  MAX_HOURS_PER_DAY: 'ชั่วโมงทำงานรวมต่อวัน (นับ OT)',
  MAX_HOURS_PER_WEEK: 'ชั่วโมงทำงานรวมต่อสัปดาห์ (นับ OT)',
  MAX_REGULAR_HOURS_PER_WEEK: 'ชั่วโมงเวรปกติต่อสัปดาห์ (ไม่นับ OT)',
  MIN_HOURS_BETWEEN_SHIFTS: 'เวลาพักระหว่างเวร',
  MAX_CONSECUTIVE_LONG_DAYS: 'วันที่ทำงาน 12 ชม. ติดกัน',
  // เงื่อนไขที่ระบบบังคับเองเสมอ พบได้ในคำอธิบายของ AI
  NO_DOUBLE_BOOKING: 'เวลาเวรทับกัน',
  MAX_HOURS_PER_MONTH: 'ชั่วโมงสูงสุดต่อเดือน',
  FORECAST_DEMAND: 'กำลังคนที่คาดการณ์',
  FIXED_ASSIGNMENT_PIN: 'เวรเดิมที่ต้องคงไว้',
};

/** เกณฑ์ตามประกาศสภาการพยาบาล เรื่อง ชั่วโมงการทำงานของพยาบาลเพื่อความปลอดภัย พ.ศ. 2569 */
export const WORK_HOUR_RULES: Record<string, { hours: number; max: number; parameter: 'maxHours' | 'minHours' | 'maxDays'; unit: 'ชั่วโมง' | 'วัน' }> = {
  MAX_HOURS_PER_DAY: { hours: 12, max: 24, parameter: 'maxHours', unit: 'ชั่วโมง' },
  MAX_HOURS_PER_WEEK: { hours: 52, max: 168, parameter: 'maxHours', unit: 'ชั่วโมง' },
  MAX_REGULAR_HOURS_PER_WEEK: { hours: 48, max: 168, parameter: 'maxHours', unit: 'ชั่วโมง' },
  MIN_HOURS_BETWEEN_SHIFTS: { hours: 11, max: 24, parameter: 'minHours', unit: 'ชั่วโมง' },
  MAX_CONSECUTIVE_LONG_DAYS: { hours: 3, max: 31, parameter: 'maxDays', unit: 'วัน' },
};
export type RuleMode = 'WARN' | 'BLOCK';
export const workHourParameters = (ruleKey: string, hours: number, mode: RuleMode) => ({
  [WORK_HOUR_RULES[ruleKey].parameter]: hours,
  mode,
});
export const hoursOf = (parameters: Record<string, unknown>) => Number(parameters.minHours ?? parameters.maxHours ?? parameters.maxDays);
/** "ไม่เกิน" หรือ "อย่างน้อย" */
export const boundOf = (ruleKey: string) => (WORK_HOUR_RULES[ruleKey].parameter === 'minHours' ? 'อย่างน้อย' : 'ไม่เกิน');
