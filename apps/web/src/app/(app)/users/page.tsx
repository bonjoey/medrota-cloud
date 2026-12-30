'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { canManageUsers } from '@/lib/roles';
import {
  ApiError,
  usersApi,
  wardsApi,
  positionLabel,
  type PositionLevel,
  type Role,
  type UserRecord,
  type Ward,
} from '@/lib/api-client';
import { PhotoPicker } from '@/components/photo-picker';
import { Alert, Badge, Button, Card, Field, Modal, PageHeader, Spinner, inputClass } from '@/components/ui';

const ROLE_OPTIONS: { value: Role; label: string }[] = [
  { value: 'SUPER_ADMIN', label: 'ผู้ดูแลระบบสูงสุด' },
  { value: 'WARD_ADMIN', label: 'ผู้ดูแลระบบโรงพยาบาล' },
  { value: 'HEAD_NURSE', label: 'หัวหน้าพยาบาล' },
  { value: 'NURSE', label: 'พยาบาล' },
];

const POSITION_OPTIONS: { value: PositionLevel; label: string }[] = [
  { value: 'RN', label: 'พยาบาลวิชาชีพ (RN)' },
  { value: 'PN', label: 'พยาบาลเทคนิค (PN)' },
  { value: 'NA', label: 'ผู้ช่วยพยาบาล (NA)' },
  { value: 'STAFF', label: 'เจ้าหน้าที่ประจำแผนก' },
];

interface FormState {
  employeeCode: string;
  fullName: string;
  email: string;
  phone: string;
  password: string;
  role: Role;
  positionLevel: PositionLevel;
  primaryWardId: string;
  employmentEndDate: string;
}

const emptyForm: FormState = {
  employeeCode: '',
  fullName: '',
  email: '',
  phone: '',
  password: '',
  role: 'NURSE',
  positionLevel: 'RN',
  primaryWardId: '',
  employmentEndDate: '',
};

/** FR-A01: จัดการผู้ใช้งาน — เพิ่ม แก้ไข ระงับ/คืนสิทธิ์บัญชี กำหนดบทบาทและสังกัดหอผู้ป่วย */
export default function UsersPage() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [wards, setWards] = useState<Ward[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<UserRecord | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [photo, setPhoto] = useState<string | null>(null);
  const [savedPhoto, setSavedPhoto] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [resetting, setResetting] = useState<UserRecord | null>(null);
  const [reset, setReset] = useState({ password: '', confirm: '', mustChange: true });
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [u, w] = await Promise.all([usersApi.list(), wardsApi.list()]);
      setUsers(u);
      setWards(w);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (!me) return null;
  const canEdit = canManageUsers(me.role);

  function openCreate() {
    setEditing(null);
    setPhoto(null);
    setSavedPhoto(null);
    setForm(emptyForm);
    setFormError(null);
    setModalOpen(true);
  }

  function openEdit(u: UserRecord) {
    setEditing(u);
    setPhoto(null);
    setSavedPhoto(null);
    usersApi
      .photo(u.id)
      .then(({ dataUrl }) => {
        setPhoto(dataUrl);
        setSavedPhoto(dataUrl);
      })
      .catch(() => undefined);
    setForm({
      employeeCode: u.employeeCode,
      fullName: u.fullName,
      email: u.email ?? '',
      phone: u.phone ?? '',
      password: '',
      role: u.role,
      positionLevel: u.positionLevel,
      primaryWardId: u.primaryWardId ?? '',
      employmentEndDate: u.employmentEndDate?.slice(0, 10) ?? '',
    });
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      let userId = editing?.id;
      if (editing) {
        await usersApi.update(editing.id, {
          fullName: form.fullName,
          email: form.email || undefined,
          phone: form.phone.trim(),
          role: form.role,
          positionLevel: form.positionLevel,
          primaryWardId: form.primaryWardId || undefined,
          employmentEndDate: form.employmentEndDate || null,
        });
      } else {
        const created = await usersApi.create({
          employeeCode: form.employeeCode,
          fullName: form.fullName,
          email: form.email || undefined,
          phone: form.phone.trim(),
          password: form.password,
          role: form.role,
          positionLevel: form.positionLevel,
          primaryWardId: form.primaryWardId || undefined,
        });
        userId = created.id;
        // ถ้าบันทึกรูปไม่สำเร็จ กดบันทึกอีกครั้งต้องเป็นการแก้ไขคนเดิม ไม่ใช่สร้างซ้ำ
        setEditing(created);
      }
      if (userId && photo !== savedPhoto) {
        await usersApi.savePhoto(userId, photo);
        setSavedPhoto(photo);
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  }

  function openReset(u: UserRecord) {
    setResetting(u);
    setReset({ password: '', confirm: '', mustChange: true });
    setFormError(null);
    setNotice(null);
  }

  async function handleReset(e: React.FormEvent) {
    e.preventDefault();
    if (!resetting) return;
    if (reset.password !== reset.confirm) {
      setFormError('รหัสผ่านทั้งสองช่องไม่ตรงกัน');
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      await usersApi.resetPassword(resetting.id, reset.password, reset.mustChange);
      setNotice(`ตั้งรหัสผ่านใหม่ให้ ${resetting.employeeCode} ${resetting.fullName} แล้ว`);
      setResetting(null);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'ตั้งรหัสผ่านไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(u: UserRecord) {
    try {
      if (u.status === 'ACTIVE') {
        await usersApi.suspend(u.id);
      } else {
        await usersApi.reactivate(u.id);
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ดำเนินการไม่สำเร็จ');
    }
  }

  return (
    <div>
      <PageHeader
        title="ผู้ใช้งาน"
        description="จัดการบัญชีผู้ใช้ กำหนดบทบาทและสังกัดหอผู้ป่วย"
        actions={canEdit ? <Button onClick={openCreate}>+ เพิ่มผู้ใช้</Button> : undefined}
      />

      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <Card className="mt-4 overflow-x-auto p-0">
        {loading ? (
          <Spinner />
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-gray-500">
              <tr>
                <th className="px-4 py-3">รหัส</th>
                <th className="px-4 py-3">ชื่อ-สกุล</th>
                <th className="px-4 py-3">บทบาท</th>
                <th className="px-4 py-3">ตำแหน่ง</th>
                <th className="px-4 py-3">หอผู้ป่วย</th>
                <th className="px-4 py-3">สถานะ</th>
                {canEdit && <th className="px-4 py-3" />}
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-gray-100">
                  <td className="px-4 py-3">{u.employeeCode}</td>
                  <td className="px-4 py-3">{u.fullName}</td>
                  <td className="px-4 py-3">{ROLE_OPTIONS.find((r) => r.value === u.role)?.label}</td>
                  <td className="px-4 py-3">{positionLabel(u.positionLevel)}</td>
                  <td className="px-4 py-3">{wards.find((w) => w.id === u.primaryWardId)?.name ?? '—'}</td>
                  <td className="px-4 py-3">
                    <Badge color={u.status === 'ACTIVE' ? '#16A34A' : '#9CA3AF'}>
                      {u.status === 'ACTIVE' ? 'ใช้งาน' : 'ระงับ'}
                    </Badge>
                  </td>
                  {canEdit && (
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <button onClick={() => openEdit(u)} className="mr-3 text-brand hover:underline">
                        แก้ไข
                      </button>
                      {u.id !== me.id && (u.role !== 'SUPER_ADMIN' || me.role === 'SUPER_ADMIN') && (
                        <button onClick={() => openReset(u)} className="mr-3 text-brand hover:underline">
                          ตั้งรหัสผ่าน
                        </button>
                      )}
                      <button
                        onClick={() => toggleStatus(u)}
                        className={u.status === 'ACTIVE' ? 'text-risk-critical hover:underline' : 'text-risk-normal hover:underline'}
                      >
                        {u.status === 'ACTIVE' ? 'ระงับ' : 'คืนสิทธิ์'}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {modalOpen && (
        <Modal title={editing ? 'แก้ไขผู้ใช้' : 'เพิ่มผู้ใช้ใหม่'} onClose={() => setModalOpen(false)}>
          <form onSubmit={handleSubmit} className="space-y-3">
            <PhotoPicker name={form.fullName} photo={photo} onChange={setPhoto} disabled={saving} size={72} />
            {!editing && (
              <Field label="รหัสประจำตัว">
                <input
                  required
                  className={inputClass}
                  value={form.employeeCode}
                  onChange={(e) => setForm({ ...form, employeeCode: e.target.value })}
                />
              </Field>
            )}
            <Field label="ชื่อ-สกุล">
              <input
                required
                className={inputClass}
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: e.target.value })}
              />
            </Field>
            <Field label="อีเมล (ไม่บังคับ)">
              <input
                type="email"
                className={inputClass}
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </Field>
            <Field label="เบอร์โทรศัพท์">
              <input
                type="tel"
                required
                inputMode="tel"
                autoComplete="off"
                pattern="0([ \-]?[0-9]){8,9}"
                title="ตัวเลข 9-10 หลัก ขึ้นต้นด้วย 0 เช่น 081-234-5678"
                placeholder="เช่น 081-234-5678"
                className={inputClass}
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </Field>
            {!editing && (
              <Field label="รหัสผ่านเริ่มต้น">
                <input
                  type="password"
                  required
                  minLength={8}
                  className={inputClass}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                />
              </Field>
            )}
            <Field label="บทบาท">
              <select
                className={inputClass}
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
              >
                {ROLE_OPTIONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="ตำแหน่ง">
              <select
                className={inputClass}
                value={form.positionLevel}
                onChange={(e) => setForm({ ...form, positionLevel: e.target.value as PositionLevel })}
              >
                {POSITION_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              {form.positionLevel === 'STAFF' && (
                <p className="mt-1 text-sm text-ink-muted">ไม่นับเป็นกำลังคนพยาบาล และ AI ไม่จัดเวรให้ หัวหน้าหอกำหนดเวรเองในตารางเวร</p>
              )}
            </Field>
            {editing && (
              <Field label="วันสุดท้ายที่ทำงาน (กรอกเมื่อลาออก)">
                <input
                  type="date"
                  className={inputClass}
                  value={form.employmentEndDate}
                  onChange={(e) => setForm({ ...form, employmentEndDate: e.target.value })}
                />
              </Field>
            )}
            <Field label="หอผู้ป่วยหลัก (ไม่บังคับ)">
              <select
                className={inputClass}
                value={form.primaryWardId}
                onChange={(e) => setForm({ ...form, primaryWardId: e.target.value })}
              >
                <option value="">— ไม่ระบุ —</option>
                {wards.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </Field>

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

      {resetting && (
        <Modal title="ตั้งรหัสผ่านใหม่" onClose={() => setResetting(null)}>
          <form onSubmit={handleReset} className="space-y-3">
            <p className="font-medium">
              {resetting.employeeCode} · {resetting.fullName}
            </p>
            <Field label="รหัสผ่านใหม่">
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                className={inputClass}
                value={reset.password}
                onChange={(e) => setReset({ ...reset, password: e.target.value })}
              />
              <p className="mt-1 text-sm text-ink-muted">อย่างน้อย 8 ตัวอักษร ต้องมีทั้งตัวอักษรและตัวเลข</p>
            </Field>
            <Field label="ยืนยันรหัสผ่านใหม่">
              <input
                type="password"
                required
                autoComplete="new-password"
                className={inputClass}
                value={reset.confirm}
                onChange={(e) => setReset({ ...reset, confirm: e.target.value })}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={reset.mustChange} onChange={(e) => setReset({ ...reset, mustChange: e.target.checked })} />
              ให้ผู้ใช้ตั้งรหัสของตนเองเมื่อเข้าใช้ครั้งถัดไป
            </label>
            <p className="text-sm text-ink-muted">บัญชีที่ถูกล็อกจะปลดล็อก และเครื่องที่เข้าใช้อยู่ต้องเข้าสู่ระบบใหม่</p>
            {formError && <Alert kind="error">{formError}</Alert>}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={() => setResetting(null)}>
                ยกเลิก
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? 'กำลังบันทึก...' : 'ตั้งรหัสผ่าน'}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
