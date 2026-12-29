'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { canEditSchedule } from '@/lib/roles';

/** หน้าจัดตารางเวรเป็นของผู้จัดเวร พยาบาลที่เปิดลิงก์นี้ให้ไปดูตารางที่ประกาศแล้วของหน่วยงานแทน */
export default function SchedulesLayout({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const router = useRouter();
  const allowed = !!user && canEditSchedule(user.role);

  useEffect(() => {
    if (user && !allowed) router.replace('/department-schedule');
  }, [user, allowed, router]);

  return allowed ? <>{children}</> : null;
}
