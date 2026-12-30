'use client';

import { useEffect, useState } from 'react';
import {
  ApiError,
  schedulingRulesApi,
  shiftTypesApi,
  usersApi,
  wardsApi,
  type RuleType,
  type SchedulingRule,
  type ShiftType,
  type UserRecord,
  type Ward,
} from '@/lib/api-client';
import { RULE_LABELS, WORK_HOUR_RULES, boundOf, hoursOf, workHourParameters, type RuleMode } from '@/lib/rule-labels';
import { countFromPercent, percentOf } from '@/lib/staff-percent';
import { Alert, Badge, Button, Card, Field, Modal, PageHeader, Spinner, inputClass } from '@/components/ui';

/** ต้องตรงกับ apps/api/src/common/constants/rule-keys.ts เป๊ะ ๆ (ADR-0002) */
const HARD_RULE_KEYS = ['MIN_STAFF_PER_SHIFT', 'MAX_CONSECUTIVE_NIGHT_SHIFTS', 'MAX_CONSECUTIVE_SHIFTS', 'MIN_REST_HOURS', 'APPROVED_LEAVE_BLOCK', ...Object.keys(WORK_HOUR_RULES)];
const SOFT_RULE_KEYS = ['NIGHT_SHIFT_FAIRNESS', 'HOLIDAY_SHIFT_FAIRNESS', 'SHIFT_PATTERN_CONTINUITY', 'PERSONAL_PREFERENCE'] as const;


interface FormState {
  wardId: string;
  ruleType: RuleType;
  ruleKey: string;
  shiftCode: string;
  min: string;
  /** มีค่าเมื่อผู้ใช้กรอก % เป็นช่องล่าสุด ว่าง = คิด % จากจำนวนคน */
  minPercent: string | null;
  maxConsecutiveDays: string;
  maxShifts: string;
  hours: string;
  mode: RuleMode;
  weight: string;
  isActive: boolean;
}

const emptyForm: FormState = {
  wardId: '',
  ruleType: 'HARD',
  ruleKey: HARD_RULE_KEYS[0],
  shiftCode: '',
  min: '1',
  minPercent: null,
  maxConsecutiveDays: '3',
  maxShifts: '3',
  hours: '',
  mode: 'WARN',
  weight: '5',
  isActive: true,
};

function buildParameters(form: FormState): Record<string, unknown> {
  if (form.ruleKey === 'MIN_STAFF_PER_SHIFT') return { shiftCode: form.shiftCode, min: Number(form.min) };
  if (form.ruleKey === 'MAX_CONSECUTIVE_NIGHT_SHIFTS')
    return { shiftCode: form.shiftCode || undefined, maxConsecutiveDays: Number(form.maxConsecutiveDays) };
  if (form.ruleKey === 'MAX_CONSECUTIVE_SHIFTS') return { maxShifts: Number(form.maxShifts) };
  if (WORK_HOUR_RULES[form.ruleKey]) return workHourParameters(form.ruleKey, Number(form.hours), form.mode);
  return {};
}

/** FR-A07: Hard/Soft Constraint — ข้อมูลนี้คือ Input ตรงของ Solver (MVP 2) และ Conflict Check (Sprint 3) */
export default function SchedulingRulesPage() {
  const [rules, setRules] = useState<SchedulingRule[]>([]);
  const [wards, setWards] = useState<Ward[]>([]);
  const [shiftTypes, setShiftTypes] = useState<ShiftType[]>([]);
  const [staff, setStaff] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SchedulingRule | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [r, w, s] = await Promise.all([schedulingRulesApi.list(), wardsApi.list(), shiftTypesApi.list()]);
      // ใช้คิด % เท่านั้น โหลดไม่ได้ก็ยังตั้งกฎเป็นจำนวนคนได้
      usersApi.list().then(setStaff).catch(() => undefined);
      setRules(r);
      setWards(w);
      setShiftTypes(s);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError(null);
    setModalOpen(true);
  }

  function openEdit(r: SchedulingRule) {
    setEditing(r);
    const p = r.parameters as Record<string, unknown>;
    setForm({
      wardId: r.wardId ?? '',
      ruleType: r.ruleType,
      ruleKey: r.ruleKey,
      shiftCode: typeof p.shiftCode === 'string' ? p.shiftCode : '',
      min: typeof p.min === 'number' ? String(p.min) : '1',
      minPercent: null,
      maxConsecutiveDays: typeof p.maxConsecutiveDays === 'number' ? String(p.maxConsecutiveDays) : '3',
      maxShifts: typeof p.maxShifts === 'number' ? String(p.maxShifts) : '3',
      hours: WORK_HOUR_RULES[r.ruleKey] ? String(hoursOf(p)) : '',
      mode: p.mode === 'BLOCK' ? 'BLOCK' : 'WARN',
      weight: r.weight != null ? String(r.weight) : '5',
      isActive: r.isActive,
    });
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const payload = {
        wardId: form.wardId || undefined,
        ruleType: form.ruleType,
        ruleKey: form.ruleKey,
        parameters: buildParameters(form),
        weight: form.ruleType === 'SOFT' ? Number(form.weight) : undefined,
        isActive: form.isActive,
      };
      if (editing) {
        await schedulingRulesApi.update(editing.id, payload);
      } else {
        await schedulingRulesApi.create(payload);
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(r: SchedulingRule) {
    if (!confirm('ลบกฎนี้ ?')) return;
    try {
      await schedulingRulesApi.remove(r.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ลบไม่สำเร็จ');
    }
  }

  const missingWorkHourRules = Object.keys(WORK_HOUR_RULES).filter((k) => !rules.some((r) => r.ruleKey === k));

  /** เพิ่มเฉพาะข้อที่ยังไม่มี แบบเตือน ทั้งโรงพยาบาล */
  async function addWorkHourRules() {
    setSaving(true);
    setError(null);
    try {
      for (const ruleKey of missingWorkHourRules) {
        await schedulingRulesApi.create({
          ruleType: 'HARD',
          ruleKey,
          parameters: workHourParameters(ruleKey, WORK_HOUR_RULES[ruleKey].hours, 'WARN'),
          isActive: true,
        });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'เพิ่มเกณฑ์ไม่สำเร็จ');
    }
    await load();
    setSaving(false);
  }

  async function handleCalibrate(r: SchedulingRule) {
    try {
      await schedulingRulesApi.calibrate(r.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ยืนยันค่าสอบเทียบไม่สำเร็จ');
    }
  }

  /** ฐานของ % นับเหมือนตอนตรวจกฎ คือ RN PN NA ที่ใช้งานอยู่ ไม่รวม จนท. */
  const nursesIn = (wardId?: string | null) =>
    staff.filter((u) => u.status === 'ACTIVE' && u.positionLevel !== 'STAFF' && u.primaryWardId && (!wardId || u.primaryWardId === wardId));
  const nurseCount = nursesIn(form.wardId).length;
  const manyWards = !form.wardId && new Set(nursesIn().map((u) => u.primaryWardId)).size > 1;

  const ruleKeyOptions = form.ruleType === 'HARD' ? HARD_RULE_KEYS : SOFT_RULE_KEYS;

  return (
    <div>
      <PageHeader
        title="กฎการจัดเวร"
        description="กฎบังคับห้ามผิด ส่วนกฎให้น้ำหนักระบบพยายามทำตาม ใช้ทั้งตอน AI จัดเวรและตอนตรวจกฎ"
        actions={<Button onClick={openCreate}>+ เพิ่มกฎ</Button>}
      />

      {error && <Alert kind="error">{error}</Alert>}
      {!loading && missingWorkHourRules.length > 0 && (
        <Card className="mt-4 flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm">
            <strong>เกณฑ์ชั่วโมงทำงานของสภาการพยาบาล พ.ศ. 2569:</strong> วันละไม่เกิน 12 ชม. สัปดาห์ละไม่เกิน 52 ชม. (เวรปกติ 48) พักระหว่างเวร 11 ชม. เวร 12 ชม. ติดกันไม่เกิน 3 วัน
            เริ่มใช้ 16 มี.ค. 2570 เพิ่มแบบเตือนไว้ก่อนได้ ตารางยังอนุมัติได้ตามเดิม
          </p>
          <Button variant="secondary" onClick={addWorkHourRules} disabled={saving}>
            {saving ? 'กำลังเพิ่ม...' : `เพิ่มเกณฑ์นี้ ${missingWorkHourRules.length} ข้อ`}
          </Button>
        </Card>
      )}

      <Card className="mt-4 p-0 overflow-x-auto">
        {loading ? (
          <Spinner />
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-gray-500">
              <tr>
                <th className="px-4 py-3">ประเภท</th>
                <th className="px-4 py-3">กฎ</th>
                <th className="px-4 py-3">หอผู้ป่วย</th>
                <th className="px-4 py-3">พารามิเตอร์</th>
                <th className="px-4 py-3">น้ำหนัก</th>
                <th className="px-4 py-3">สถานะ</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {[
                'ห้ามขึ้นเวรเช้าต่อจากเวรดึกทันที',
                ...(rules.some((r) => r.ruleKey === 'MAX_CONSECUTIVE_SHIFTS' && r.isActive) ? [] : ['ขึ้นเวรติดกันโดยไม่พักได้ไม่เกิน 3 เวร (เปลี่ยนตัวเลขได้ด้วยการเพิ่มกฎ)']),
              ].map((name) => (
                <tr key={name} className="border-b border-gray-100 bg-gray-50">
                  <td className="px-4 py-3">
                    <Badge color="#DC2626">บังคับ</Badge>
                  </td>
                  <td className="px-4 py-3">{name}</td>
                  <td className="px-4 py-3">ทั้งโรงพยาบาล</td>
                  <td className="px-4 py-3">—</td>
                  <td className="px-4 py-3">—</td>
                  <td className="px-4 py-3">
                    <Badge color="#16A34A">ใช้งาน</Badge>
                  </td>
                  <td className="px-4 py-3 text-right text-ink-muted">กฎของระบบ ปิดหรือลบไม่ได้</td>
                </tr>
              ))}
              {rules.map((r) => (
                <tr key={r.id} className="border-b border-gray-100">
                  <td className="px-4 py-3">
                    {WORK_HOUR_RULES[r.ruleKey] && r.parameters.mode !== 'BLOCK' ? (
                      <Badge color="#B45309">เตือน</Badge>
                    ) : (
                      <Badge color={r.ruleType === 'HARD' ? '#DC2626' : '#3B82F6'}>{r.ruleType === 'HARD' ? 'บังคับ' : 'ให้น้ำหนัก'}</Badge>
                    )}
                  </td>
                  <td className="px-4 py-3">{RULE_LABELS[r.ruleKey] ?? r.ruleKey}</td>
                  <td className="px-4 py-3">{wards.find((w) => w.id === r.wardId)?.name ?? 'ทั้งโรงพยาบาล'}</td>
                  <td className="px-4 py-3 font-mono text-xs text-gray-500">
                    {WORK_HOUR_RULES[r.ruleKey] ? (
                      <span className="font-sans text-sm text-ink">
                        {boundOf(r.ruleKey)} {hoursOf(r.parameters)} {WORK_HOUR_RULES[r.ruleKey].unit === 'วัน' ? 'วัน' : 'ชม.'}
                      </span>
                    ) : (
                      JSON.stringify(r.parameters)
                    )}
                    {r.ruleKey === 'MIN_STAFF_PER_SHIFT' && nursesIn(r.wardId).length > 0 && (
                      <p className="font-sans text-sm">
                        {String(r.parameters.min)} คน = {percentOf(Number(r.parameters.min), nursesIn(r.wardId).length)}% ของพยาบาล {nursesIn(r.wardId).length} คน
                      </p>
                    )}
                    {r.ruleKey === 'MIN_STAFF_PER_SHIFT' && !r.parameters.shiftCode && (
                      <p className="font-sans text-sm text-risk-critical">ยังไม่ได้เลือกเวร กด แก้ไข เพื่อเลือก</p>
                    )}
                  </td>
                  <td className="px-4 py-3">{r.weight ?? '—'}</td>
                  <td className="px-4 py-3">
                    <Badge color={r.isActive ? '#16A34A' : '#9CA3AF'}>{r.isActive ? 'ใช้งาน' : 'ปิด'}</Badge>
                    {r.calibratedAt && <span className="ml-1 text-xs text-ink-muted">(สอบเทียบแล้ว)</span>}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {!r.calibratedAt && (
                      <button onClick={() => handleCalibrate(r)} className="mr-3 text-risk-normal hover:underline">
                        ยืนยันสอบเทียบ
                      </button>
                    )}
                    <button onClick={() => openEdit(r)} className="mr-3 text-brand hover:underline">
                      แก้ไข
                    </button>
                    <button onClick={() => handleDelete(r)} className="text-risk-critical hover:underline">
                      ลบ
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {modalOpen && (
        <Modal title={editing ? 'แก้ไขกฎ' : 'เพิ่มกฎใหม่'} onClose={() => setModalOpen(false)}>
          <form onSubmit={handleSubmit} className="space-y-3">
            <Field label="ประเภทกฎ">
              <select
                className={inputClass}
                value={form.ruleType}
                onChange={(e) => {
                  const ruleType = e.target.value as RuleType;
                  const keys = ruleType === 'HARD' ? HARD_RULE_KEYS : SOFT_RULE_KEYS;
                  setForm({ ...form, ruleType, ruleKey: keys[0] });
                }}
              >
                <option value="HARD">บังคับเสมอ</option>
                <option value="SOFT">พยายามทำตาม (ให้น้ำหนัก)</option>
              </select>
            </Field>
            <Field label="กฎ">
              <select className={inputClass} value={form.ruleKey} onChange={(e) => setForm({ ...form, ruleKey: e.target.value, hours: String(WORK_HOUR_RULES[e.target.value]?.hours ?? '') })}>
                {ruleKeyOptions.map((k) => (
                  <option key={k} value={k}>
                    {RULE_LABELS[k]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="ใช้กับหอผู้ป่วย (ไม่ระบุ = ทั้งโรงพยาบาล)">
              <select className={inputClass} value={form.wardId} onChange={(e) => {
                  const wardId = e.target.value;
                  const total = nursesIn(wardId).length;
                  // กรอกเป็น % ไว้ เปลี่ยนหอแล้วต้องคิดจำนวนคนใหม่จากหอนั้น
                  const min = form.minPercent && total ? String(countFromPercent(Number(form.minPercent), total)) : form.min;
                  setForm({ ...form, wardId, min });
                }}>
                <option value="">— ทั้งโรงพยาบาล —</option>
                {wards.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </Field>

            {form.ruleKey === 'MIN_STAFF_PER_SHIFT' && (
              <>
                <Field label="ประเภทเวร">
                  <select required className={inputClass} value={form.shiftCode} onChange={(e) => setForm({ ...form, shiftCode: e.target.value })}>
                    <option value="">— เลือกประเภทเวร —</option>
                    {shiftTypes.map((s) => (
                      <option key={s.id} value={s.code}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="จำนวนขั้นต่ำ (คน)">
                    <input
                      type="number"
                      min="1"
                      step="1"
                      required
                      className={inputClass}
                      value={form.min}
                      onChange={(e) => setForm({ ...form, min: e.target.value, minPercent: null })}
                    />
                  </Field>
                  <Field label="คิดเป็น (%)">
                    <input
                      type="number"
                      min="0.1"
                      max={form.minPercent === null ? undefined : 100}
                      step="any"
                      disabled={nurseCount === 0}
                      className={inputClass}
                      value={form.minPercent ?? (form.min && nurseCount ? String(percentOf(Number(form.min), nurseCount)) : '')}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          minPercent: e.target.value,
                          min: Number(e.target.value) > 0 ? String(countFromPercent(Number(e.target.value), nurseCount)) : '',
                        })
                      }
                    />
                  </Field>
                </div>
                <p className="text-sm text-ink-muted">
                  {nurseCount === 0
                    ? 'ยังไม่มีพยาบาลในหอนี้ จึงคิด % ไม่ได้'
                    : `คิดจากพยาบาล ${nurseCount} คน (RN PN NA) ถ้าไม่ลงตัวจะปัดขึ้น ระบบใช้จำนวนคนในการตรวจ`}
                </p>
                {manyWards && <p className="text-sm text-ink-muted">กฎทั้งโรงพยาบาลใช้จำนวนคนนี้กับทุกหอ ถ้าต้องการ % ของแต่ละหอ ให้เลือกหอผู้ป่วยก่อน</p>}
                {nurseCount > 0 && Number(form.min) > nurseCount && (
                  <p className="text-sm text-risk-critical">มากกว่าพยาบาลที่มี ตารางจะไม่มีทางผ่านกฎนี้</p>
                )}
              </>
            )}

            {WORK_HOUR_RULES[form.ruleKey] && (
              <>
                <Field label={`${boundOf(form.ruleKey)} (${WORK_HOUR_RULES[form.ruleKey].unit})`}>
                  <input
                    type="number"
                    min={WORK_HOUR_RULES[form.ruleKey].unit === 'วัน' ? 1 : 0.5}
                    max={WORK_HOUR_RULES[form.ruleKey].max}
                    step={WORK_HOUR_RULES[form.ruleKey].unit === 'วัน' ? 1 : 0.5}
                    required
                    className={inputClass}
                    value={form.hours}
                    onChange={(e) => setForm({ ...form, hours: e.target.value })}
                  />
                </Field>
                <Field label="เมื่อเกินเกณฑ์">
                  <select className={inputClass} value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as RuleMode })}>
                    <option value="WARN">เตือน แต่ยังอนุมัติได้</option>
                    <option value="BLOCK">บังคับ อนุมัติไม่ได้</option>
                  </select>
                </Field>
                <p className="text-sm text-ink-muted">
                  ใช้กับ RN PN NA สัปดาห์นับจันทร์ถึงอาทิตย์
                  {form.mode === 'BLOCK' && ' เมื่อบังคับ ตารางที่มีการควบเวรหรือชั่วโมงเกินจะอนุมัติและแลกเวรไม่ได้จนกว่าจะแก้'}
                </p>
              </>
            )}

            {form.ruleKey === 'MAX_CONSECUTIVE_NIGHT_SHIFTS' && (
              <>
                <Field label="ประเภทเวร (ไม่บังคับ)">
                  <select className={inputClass} value={form.shiftCode} onChange={(e) => setForm({ ...form, shiftCode: e.target.value })}>
                    <option value="">— เวรดึก —</option>
                    {shiftTypes.map((s) => (
                      <option key={s.id} value={s.code}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="จำนวนวันต่อเนื่องสูงสุด">
                  <input
                    type="number"
                    min="1"
                    required
                    className={inputClass}
                    value={form.maxConsecutiveDays}
                    onChange={(e) => setForm({ ...form, maxConsecutiveDays: e.target.value })}
                  />
                </Field>
              </>
            )}

            {form.ruleKey === 'MAX_CONSECUTIVE_SHIFTS' && (
              <Field label="จำนวนเวรติดกันสูงสุด">
                <input
                  type="number"
                  min="1"
                  required
                  className={inputClass}
                  value={form.maxShifts}
                  onChange={(e) => setForm({ ...form, maxShifts: e.target.value })}
                />
                <p className="mt-1 text-sm text-ink-muted">ถ้าไม่ตั้งกฎนี้ ระบบใช้ 3 เวรเสมอ</p>
              </Field>
            )}

            {form.ruleType === 'SOFT' && (
              <Field label="น้ำหนัก">
                <input
                  type="number"
                  min="1"
                  required
                  className={inputClass}
                  value={form.weight}
                  onChange={(e) => setForm({ ...form, weight: e.target.value })}
                />
              </Field>
            )}

            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
              เปิดใช้งานกฎนี้
            </label>

            {formError && <Alert kind="error">{formError}</Alert>}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={() => setModalOpen(false)}>
                ยกเลิก
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? 'กำลังบันทึก...' : 'บันทึก'}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
