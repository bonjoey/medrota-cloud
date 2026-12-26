import type { ReportSignerDto } from '../common/dto/report-signer.dto';

/** ตำแหน่งลงนาม 4 ช่องของรายงานตารางเวร ใช้เมื่อยังไม่ได้ตั้งค่า */
export const DEFAULT_POSITIONS = ['หัวหน้าหอผู้ป่วย', 'หัวหน้ากลุ่มงานการพยาบาล', 'หัวหน้าพยาบาล', 'เจ้าหน้าที่การเงินและบัญชี'];

const clean = (v?: string) => v?.trim() || undefined;

/** ค่าของหอแทนค่าของโรงพยาบาลทั้งช่อง ไม่ผสมกัน เพราะชื่อกับตำแหน่งวิชาชีพต้องเป็นของคนเดียวกัน */
export function resolveSigners(hospital: unknown, ward: unknown): Array<{ name?: string; title?: string; position: string }> {
  const list = (v: unknown) => (Array.isArray(v) ? (v as Array<ReportSignerDto | null>) : []);
  const filled = (s?: ReportSignerDto | null) => (s && (clean(s.name) || clean(s.title) || clean(s.position)) ? s : undefined);
  return DEFAULT_POSITIONS.map((fallback, i) => {
    const own = filled(list(ward)[i]);
    const shared = filled(list(hospital)[i]);
    const s = own ?? shared;
    return { name: clean(s?.name), title: clean(s?.title), position: clean(s?.position) ?? clean(shared?.position) ?? fallback };
  });
}
