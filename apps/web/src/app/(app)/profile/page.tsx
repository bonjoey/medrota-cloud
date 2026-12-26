'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BuildingOffice2Icon, Cog6ToothIcon, EnvelopeIcon, IdentificationIcon, PhoneIcon } from '@heroicons/react/24/outline';
import { ApiError, usersApi, wardsApi, type UserRecord } from '@/lib/api-client';
import { useHospital } from '@/lib/hospital-context';
import { ROLE_LABELS } from '@/lib/roles';
import { Alert, Avatar, PageHeader, Spinner } from '@/components/ui';
import { BrandLogo } from '@/components/brand-logo';

export default function ProfilePage() {
  const hospital = useHospital();
  const [me, setMe] = useState<UserRecord | null>(null);
  const [wardName, setWardName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    usersApi
      .me()
      .then((u) => {
        setMe(u);
        if (u.primaryWardId) wardsApi.list().then((w) => setWardName(w.find((x) => x.id === u.primaryWardId)?.name ?? null)).catch(() => undefined);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'โหลดโปรไฟล์ไม่สำเร็จ'));
  }, []);
  const rows = me && [
    { icon: BuildingOffice2Icon, label: 'หน่วยงาน', value: wardName ?? 'ไม่ได้สังกัดหอผู้ป่วย' },
    { icon: IdentificationIcon, label: 'ระดับ', value: me.positionLevel === 'STAFF' ? 'เจ้าหน้าที่ประจำแผนก' : me.positionLevel },
    { icon: PhoneIcon, label: 'โทรศัพท์', value: me.phone || 'ยังไม่ระบุ' },
    { icon: EnvelopeIcon, label: 'อีเมล', value: me.email || 'ยังไม่ระบุ' },
  ];
  return (
    <div>
      <PageHeader title="ตั้งค่า/โปรไฟล์" icon={Cog6ToothIcon} />
      {error && <Alert>{error}</Alert>}
      {!me && !error && <Spinner />}
      {me && rows && (
        <div className="rounded-[20px] bg-brand-mist p-4 md:p-8">
          <div className="mx-auto max-w-3xl overflow-hidden rounded-[20px] bg-white shadow-sm">
            <div className="flex flex-wrap items-center gap-4 bg-gradient-to-r from-[#1D7FD6] to-brand p-6 text-white">
              <span className="rounded-full border-4 border-white/70">
                <Avatar name={me.fullName} size={84} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-2xl font-bold">{me.fullName}</p>
                <p className="text-lg">{ROLE_LABELS[me.role]}</p>
                <p className="text-base">รหัส {me.employeeCode}</p>
              </div>
              <BrandLogo src={hospital?.logoUrl} alt={hospital?.name ?? 'โลโก้โรงพยาบาล'} size={64} />
            </div>
            <dl className="divide-y divide-gray-100 px-6">
              {rows.map((r) => (
                <div key={r.label} className="flex items-center gap-4 py-4 text-base">
                  <r.icon className="h-6 w-6 shrink-0 text-brand" />
                  <dt className="w-24 text-ink-muted">{r.label}</dt>
                  <dd className="min-w-0 break-words font-medium">{r.value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 p-6">
              <p className="text-sm text-ink-muted">ถ้าข้อมูลไม่ถูกต้อง แจ้งผู้ดูแลระบบให้แก้ไข</p>
              <Link href="/change-password" className="rounded-lg bg-brand px-4 py-2 text-base font-medium text-white hover:bg-brand/90">
                เปลี่ยนรหัสผ่าน
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
