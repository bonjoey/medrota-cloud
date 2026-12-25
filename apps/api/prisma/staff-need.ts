import { ShiftCode, WARDS } from './demo-data';

/** จำนวนคนต่อเวรแยกระดับ จากผู้ป่วยเฉลี่ยและเกณฑ์ของหอ */
export function staffNeed(w: (typeof WARDS)[number]) {
  return Object.fromEntries(
    Object.entries(w.ratio).map(([code, ratio]) => {
      const total = Math.max(2, Math.ceil(w.base / ratio));
      const RN = Math.min(total, Math.ceil((total * w.mix[0]) / 100));
      const rest = total - RN;
      const PN = Math.round((rest * w.mix[1]) / Math.max(1, w.mix[1] + w.mix[2]));
      return [code, { RN, PN, NA: rest - PN }];
    }),
  ) as Record<ShiftCode, { RN: number; PN: number; NA: number }>;
}
