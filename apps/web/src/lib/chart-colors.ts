import type { LeaveType, PositionLevel } from './api-client';

/** ทุกชุดผ่านการตรวจตาบอดสีแล้ว ห้ามสลับลำดับโดยไม่ตรวจใหม่ */
export const LEVEL_COLORS: Record<PositionLevel, string> = { RN: '#1467B3', PN: '#E08A00', NA: '#0F9D8A', STAFF: '#7C4DBC' };
export const OT_COLOR = '#C0265E';
/** ระดับจากน้อยไปมาก ใช้กับจำนวนเวรต่อเนื่อง */
export const STREAK_COLORS = ['#FBBF24', '#F97316', '#DC2626', '#8F1414'];
export const LEAVE_META: Record<LeaveType, { label: string; color: string }> = {
  SICK: { label: 'ลาป่วย', color: '#1467B3' },
  VACATION: { label: 'ลาพักร้อน', color: '#E08A00' },
  PERSONAL: { label: 'ลากิจ', color: '#0F9D8A' },
  EMERGENCY: { label: 'ลาฉุกเฉิน', color: '#C0265E' },
  OTHER: { label: 'อื่น ๆ', color: '#6B7280' },
};
