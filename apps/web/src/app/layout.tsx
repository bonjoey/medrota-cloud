import type { Metadata } from 'next';
import '@fontsource/lato/400.css';
import '@fontsource/lato/700.css';
import '@fontsource/prompt/400.css';
import '@fontsource/prompt/500.css';
import '@fontsource/prompt/600.css';
import './globals.css';
import { AuthProvider } from '@/lib/auth-context';

export const metadata: Metadata = {
  title: 'Smart Nurse Shift — โปรแกรมจัดตารางเวรพยาบาล',
  description: 'ระบบบริหารจัดการเวรโรงพยาบาล พร้อม AI จัดเวร คาดการณ์กำลังคน และประเมินความเหนื่อยล้า',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="th">
      <body className="min-h-screen bg-white font-sans text-ink antialiased">
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
