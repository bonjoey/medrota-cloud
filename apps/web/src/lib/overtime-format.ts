import type { OvertimeLine, OvertimeLineKind, OvertimeStatus } from './api-client';

export const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];

// เวลาที่แสดงต้องเป็นเวลาโรงพยาบาลเสมอ ไม่ขึ้นกับ timezone ของเครื่องผู้ใช้
const TIME_ZONE = 'Asia/Bangkok';
const parts = (iso: string) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));

/** ค่าสำหรับ <input type="datetime-local"> */
export const toLocalInput = (iso: string | null) => (iso ? parts(iso).replace(' ', 'T') : '');
export const formatTime = (iso: string | null) => (iso ? parts(iso).slice(11) : '–');
export const formatDateTime = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('th-TH', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
    : '–';
export const formatDay = (iso: string) =>
  new Intl.DateTimeFormat('th-TH', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(iso));

const number = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const formatMoney = (v: string | number) => number.format(Number(v));
export const formatHours = (minutes: number) => `${Math.round((minutes / 60) * 100) / 100}`;

export const STATUS_LABELS: Record<OvertimeStatus, { label: string; color: string }> = {
  PENDING_REVIEW: { label: 'รอตรวจ', color: '#B45309' },
  DISPUTED: { label: 'มีคำชี้แจง', color: '#B91C1C' },
  APPROVED: { label: 'อนุมัติแล้ว', color: '#15803D' },
  LOCKED: { label: 'ปิดรอบแล้ว', color: '#4B5563' },
};

const KIND_LABELS: Record<OvertimeLineKind, string> = {
  WORKED: 'มาทำงาน',
  ABSENT: 'ไม่พบเวลาลงงาน',
  LEAVE: 'ลา (อนุมัติแล้ว)',
  UNPLANNED: 'มาทำงานนอกตาราง',
  DATA_ISSUE: 'เวลาลงงานไม่ครบ',
};

export function describeLine(l: OvertimeLine): string {
  const notes = [KIND_LABELS[l.kind]];
  if (l.lateMinutes) notes.push(`สาย ${l.lateMinutes} นาที`);
  if (l.earlyLeaveMinutes) notes.push(`ออกก่อน ${l.earlyLeaveMinutes} นาที`);
  return notes.join(' · ');
}
