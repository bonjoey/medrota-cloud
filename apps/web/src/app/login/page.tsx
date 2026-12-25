'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, authApi } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { BrandLogo } from '@/components/brand-logo';

const fieldClass =
  'h-11 w-full rounded-[10px] border border-[#D9D9D9] px-3 text-base focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand';

/**
 * FR-A01, NFR-02: หน้า Login — Username/Password
 * INT-03: Google OAuth SSO ทำแล้ว (ตัดสินใจแล้ว: ทำเฉพาะ Google — Microsoft/Facebook ยังไม่ทำ)
 */
export default function LoginPage() {
  const router = useRouter();
  const { login } = useAuth();
  const [employeeCodeOrEmail, setEmployeeCodeOrEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await login(employeeCodeOrEmail, password);
      // NFR-02: บังคับเปลี่ยนรหัสผ่านก่อนใช้งานต่อ ถ้าบัญชีถูกสร้างใหม่หรือถูกรีเซ็ต
      router.push(res.mustChangePassword ? '/change-password?forced=1' : '/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen bg-white">
      <div className="flex w-full flex-col items-center justify-center px-6 py-10 lg:w-1/2">
        <form onSubmit={handleSubmit} className="w-full max-w-[404px] space-y-5">
          <div className="flex flex-col items-center text-center">
            <BrandLogo alt="Smart Nurse Shift" size={100} />
            <h1 className="mt-4 text-3xl font-bold text-brand">Smart Nurse - Shift</h1>
            <p className="mt-1 text-lg text-brand-sky">โปรแกรมจัดตารางเวรพยาบาล</p>
          </div>

          <div className="space-y-1">
            <label className="text-base font-medium" htmlFor="employeeCodeOrEmail">
              รหัสประจำตัว / อีเมล
            </label>
            <input
              id="employeeCodeOrEmail"
              className={fieldClass}
              autoComplete="username"
              value={employeeCodeOrEmail}
              onChange={(e) => setEmployeeCodeOrEmail(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1">
            <label className="text-base font-medium" htmlFor="password">
              รหัสผ่าน
            </label>
            <input
              id="password"
              type="password"
              className={fieldClass}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              required
            />
          </div>

          {error && <p className="text-base text-risk-critical">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="h-11 w-full rounded-[10px] bg-[#0074E0] text-base font-bold text-white hover:bg-brand disabled:opacity-50"
          >
            {loading ? 'กำลังเข้าสู่ระบบ...' : 'เข้าใช้งานระบบ'}
          </button>

          <div className="flex items-center gap-3 text-sm text-ink-muted">
            <div className="h-px flex-1 bg-gray-200" />
            <span>หรือ</span>
            <div className="h-px flex-1 bg-gray-200" />
          </div>

          {/* INT-03: full-page navigate ไปที่ backend ตรง ๆ (ไม่ใช่ fetch) เพื่อให้ browser
              ตาม redirect ไปหน้า consent ของ Google ได้จริง — ถ้าโรงพยาบาลยังไม่ตั้งค่า
              GOOGLE_CLIENT_ID/SECRET ฝั่ง backend จะเจอ error message ที่อ่านเข้าใจได้ทันที */}
          <a
            href={authApi.googleLoginUrl()}
            className="flex h-11 w-full items-center justify-center rounded-[10px] border border-[#D9D9D9] text-base font-medium hover:bg-gray-50"
          >
            เข้าสู่ระบบด้วย Google
          </a>
          <p className="text-center text-sm text-ink-muted">ยังไม่มีบัญชี ติดต่อผู้ดูแลระบบของโรงพยาบาล</p>
        </form>
      </div>
      {/* พื้นที่รูปถ่ายใน Prototype: วางไฟล์ไว้ที่ public/images/login.jpg รูปจะทับพื้นสีนี้ทันที */}
      <div
        aria-hidden
        className="hidden rounded-bl-[45px] rounded-tl-[45px] bg-cover bg-center lg:block lg:w-1/2"
        style={{ backgroundImage: 'url(/images/login.jpg), linear-gradient(150deg, #93D5E1 0%, #3291EA 45%, #1467B3 100%)' }}
      />
    </main>
  );
}
