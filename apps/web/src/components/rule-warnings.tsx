import type { ConflictViolation } from '@/lib/api-client';
import { RULE_LABELS } from '@/lib/rule-labels';

/** ข้อที่ตั้งเป็น "เตือน" สรุปตามกฎก่อน เพราะเดือนหนึ่งอาจมีหลายร้อยรายการ */
export function RuleWarnings({ warnings }: { warnings: ConflictViolation[] }) {
  if (warnings.length === 0) return null;
  const groups = new Map<string, ConflictViolation[]>();
  warnings.forEach((w) => groups.set(w.rule_key, [...(groups.get(w.rule_key) ?? []), w]));
  return (
    <section aria-label="ข้อเตือน" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p className="font-medium">มีข้อเตือน {warnings.length} รายการ (ยังอนุมัติได้)</p>
      {[...groups].map(([key, items]) => (
        <details key={key} className="mt-1">
          <summary className="cursor-pointer">
            {RULE_LABELS[key] ?? key}: {items.length} รายการ จาก {new Set(items.flatMap((w) => w.locations.map((l) => l.user_id))).size} คน
          </summary>
          <ul className="mt-1 max-h-60 space-y-0.5 overflow-y-auto pl-5">
            {items.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  );
}
