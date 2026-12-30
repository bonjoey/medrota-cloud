'use client';

import { useEffect } from 'react';

/** ปุ่มมาตรฐาน — variant ควบคุมสี, ใช้ร่วมกันทุกหน้า Admin เพื่อความสม่ำเสมอ (NFR-01) */
export function Button({
  children,
  onClick,
  type = 'button',
  variant = 'primary',
  disabled = false,
  className = '',
}: {
  children: React.ReactNode;
  onClick?: () => void;
  type?: 'button' | 'submit';
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  className?: string;
}) {
  const variants: Record<string, string> = {
    primary: 'bg-brand text-white hover:bg-brand/90',
    secondary: 'border border-field-border bg-field text-ink hover:bg-gray-200',
    danger: 'bg-risk-critical text-white hover:opacity-90',
    ghost: 'bg-transparent text-gray-600 hover:bg-gray-100',
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg px-4 py-2 text-base font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50 ${variants[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

export function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-[10px] border border-brand-line/60 bg-white p-4 ${className}`}>{children}</div>;
}

export function PageHeader({
  title,
  description,
  actions,
  icon: Icon,
}: {
  title: string;
  description?: string;
  icon?: React.ComponentType<{ className?: string }>;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
      <div>
        <h1 className="flex items-center gap-3 text-2xl font-bold text-brand md:text-[32px] md:leading-tight">
          {Icon && <Icon className="h-8 w-8 shrink-0" />}
          {title}
        </h1>
        {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-6 shadow-lg">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-brand">{title}</h2>
          <button onClick={onClose} className="text-ink-muted hover:text-gray-600" aria-label="ปิด">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label className="text-sm font-medium text-gray-700">{label}</label>
      {children}
    </div>
  );
}

export const inputClass =
  'w-full rounded-lg border border-field-border bg-field px-3 py-2.5 text-base text-ink focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand disabled:opacity-60';

export function Alert({ kind = 'error', children }: { kind?: 'error' | 'success' | 'info'; children: React.ReactNode }) {
  const styles: Record<string, string> = {
    error: 'bg-red-50 text-risk-critical',
    success: 'bg-green-50 text-green-800',
    info: 'bg-amber-50 text-amber-900',
  };
  return <div className={`rounded-md px-3 py-2 text-sm ${styles[kind]}`}>{children}</div>;
}

export function Badge({ children, color = '#6B7280' }: { children: React.ReactNode; color?: string }) {
  return (
    <span
      className="inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium text-white"
      style={{ backgroundColor: color }}
    >
      {children}
    </span>
  );
}

export function Spinner({ label = 'กำลังโหลด...' }: { label?: string }) {
  return <p className="py-6 text-center text-sm text-ink-muted">{label}</p>;
}

export function EmptyState({ label }: { label: string }) {
  return <p className="py-6 text-center text-sm text-ink-muted">{label}</p>;
}

/** ตัวกรองแบบใน Prototype: ช่องสีเทาอ่อน ป้ายชื่ออยู่ในตัวเลือกแรก */
export function FilterSelect({
  label,
  value,
  onChange,
  children,
  className = '',
}: {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`h-[46px] rounded-lg border border-field-border bg-field px-3 text-base text-ink-muted focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand ${className}`}
    >
      {children}
    </select>
  );
}

/** ปุ่มสลับมุมมอง (เช่น สัปดาห์/เดือน) ตัวที่เลือกเป็นสีแดงตาม Prototype */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-11 min-w-20 border border-[#DBDCDE] px-4 text-base first:rounded-l last:rounded-r ${
            value === o.value ? 'border-risk-critical bg-risk-critical text-white' : 'bg-white text-ink-muted hover:bg-gray-50'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** วงกลมอักษรย่อแทนรูปถ่าย (ระบบยังไม่เก็บรูปบุคลากร) */
export function Avatar({ name, size = 40, photo }: { name: string; size?: number; photo?: string }) {
  if (photo) {
    // data URL ที่ย่อแล้ว จึงไม่ต้องใช้ next/image
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={photo} alt="" width={size} height={size} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  const bare = name.replace(/^(นางสาว|นาง|นาย|น\.ส\.|นส\.|พว\.)\s*/, '');
  // สระหน้าไม่ใช่อักษรตัวแรกที่คนใช้เรียกชื่อย่อ
  const initial = bare.replace(/^[เแโใไ]/, '').charAt(0) || '?';
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full font-medium"
      style={{ width: size, height: size, fontSize: size * 0.42, background: `hsl(${hue} 55% 88%)`, color: `hsl(${hue} 45% 28%)` }}
    >
      {initial}
    </span>
  );
}
