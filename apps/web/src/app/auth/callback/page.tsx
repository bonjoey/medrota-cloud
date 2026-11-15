'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ApiError, authApi } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

/**
 * INT-03 Step 3: หน้าปลายทางที่ backend redirect มาหลัง Google OAuth สำเร็จ
 * (GET /auth/google/callback บน apps/api) — รับ one-time `code` จาก query string
 * แล้วแลกเป็น accessToken/refreshToken จริงผ่าน POST /auth/oauth/exchange
 * (ดูเหตุผลที่ไม่ส่ง JWT ตรง ๆ ผ่าน URL ที่ OauthExchangeService ฝั่ง backend)
 *
 * หมายเหตุ: ต้องห่อด้วย <Suspense> เพราะ useSearchParams ต้องการ boundary นี้ตอน build
 * (Next.js 14 App Router static generation requirement)
 */
export default function OAuthCallbackPage() {
  return (
    <Suspense fallback={null}>
      <OAuthCallbackInner />
    </Suspense>
  );
}

function OAuthCallbackInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { applySession } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const ranOnce = useRef(false);

  useEffect(() => {
    if (ranOnce.current) return; // กัน effect รันซ้ำ (React Strict Mode) แลก code ซ้ำสองครั้ง
    ranOnce.current = true;

    const code = searchParams.get('code');
    if (!code) {
      setError('ไม่พบรหัสเข้าสู่ระบบจาก Google กรุณาลองเข้าสู่ระบบใหม่');
      return;
    }

    authApi
      .exchangeOauthCode(code)
      .then((res) => {
        applySession(res);
        router.replace(res.mustChangePassword ? '/change-password?forced=1' : '/dashboard');
      })
      .catch((err) => {
        setError(err instanceof ApiError ? err.message : 'เข้าสู่ระบบด้วย Google ไม่สำเร็จ กรุณาลองใหม่');
      });
  }, [searchParams, applySession, router]);

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-4 rounded-xl bg-white p-6 text-center shadow-sm">
        <h1 className="text-lg font-semibold">MedRota Cloud</h1>
        {error ? (
          <>
            <p className="text-sm text-risk-critical">{error}</p>
            <button
              type="button"
              onClick={() => router.push('/login')}
              className="w-full rounded-md bg-shift-night px-3 py-2 text-base font-medium text-white"
            >
              กลับไปหน้าเข้าสู่ระบบ
            </button>
          </>
        ) : (
          <p className="text-sm text-gray-500">กำลังเข้าสู่ระบบด้วย Google...</p>
        )}
      </div>
    </main>
  );
}
