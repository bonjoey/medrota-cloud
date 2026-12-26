import type { ReportSigner } from '@/lib/api-client';
import { inputClass } from '@/components/ui';

export const SIGNER_POSITIONS = ['หัวหน้าหอผู้ป่วย', 'หัวหน้ากลุ่มงานการพยาบาล', 'หัวหน้าพยาบาล', 'เจ้าหน้าที่การเงินและบัญชี'];

/** ผู้ลงนามท้ายรายงานตารางเวร: ชื่อ ตำแหน่งวิชาชีพ และตำแหน่งที่ลงนาม */
export function SignersEditor({
  value,
  slots,
  hint,
  onChange,
}: {
  value: ReportSigner[];
  slots: number[];
  hint: string;
  onChange: (value: ReportSigner[]) => void;
}) {
  function set(slot: number, patch: ReportSigner) {
    onChange(SIGNER_POSITIONS.map((_, i) => (i === slot ? { ...value[i], ...patch } : (value[i] ?? {}))));
  }
  return (
    <fieldset className="space-y-3 border-t border-gray-200 pt-3">
      <legend className="pr-2 text-sm font-semibold text-gray-700">ผู้ลงนามในรายงานตารางเวร</legend>
      <p className="text-sm text-ink-muted">{hint}</p>
      {slots.map((i) => (
        <div key={i} role="group" aria-label={`ผู้ลงนามที่ ${i + 1}`} className="space-y-2">
          <p className="text-sm font-medium text-gray-700">ช่องที่ {i + 1}</p>
          <input aria-label="ชื่อ-สกุล" placeholder="ชื่อ-สกุล พร้อมคำนำหน้า" maxLength={100} className={inputClass} value={value[i]?.name ?? ''} onChange={(e) => set(i, { name: e.target.value })} />
          <input aria-label="ตำแหน่งวิชาชีพ" placeholder="ตำแหน่งวิชาชีพ (ไม่บังคับ)" maxLength={100} className={inputClass} value={value[i]?.title ?? ''} onChange={(e) => set(i, { title: e.target.value })} />
          <input aria-label="ตำแหน่งที่ลงนาม" placeholder={`ตำแหน่งที่ลงนาม เช่น ${SIGNER_POSITIONS[i]}`} maxLength={100} className={inputClass} value={value[i]?.position ?? ''} onChange={(e) => set(i, { position: e.target.value })} />
        </div>
      ))}
    </fieldset>
  );
}

/** ค่าจาก API อาจเป็น null หรือไม่ครบ 4 ช่อง */
export const signersOf = (v?: Array<ReportSigner | null> | null): ReportSigner[] => SIGNER_POSITIONS.map((_, i) => v?.[i] ?? {});
