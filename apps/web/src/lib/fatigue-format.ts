import type { FatigueAlert, FatigueLevel } from './api-client';

export const LEVELS: Record<FatigueLevel, { label: string; color: string }> = {
  NORMAL: { label: 'ปกติ', color: '#15803D' },
  WARNING: { label: 'ควรระวัง', color: '#B45309' },
  CRITICAL: { label: 'เสี่ยงสูง', color: '#B91C1C' },
};

export const ALERT_STATUS: Record<FatigueAlert['status'], string> = {
  OPEN: 'รอหัวหน้าตัดสิน',
  ADJUSTED: 'ปรับเวรหรือดูแลแล้ว',
  NOT_ADJUSTED: 'ยังไม่ปรับ',
};

export const USAGE_NOTE = 'ใช้เพื่อดูแลความปลอดภัยเท่านั้น ห้ามใช้ประเมินผลงาน ความดีความชอบ หรือวินัย และไม่ใช่การวินิจฉัยทางการแพทย์';
