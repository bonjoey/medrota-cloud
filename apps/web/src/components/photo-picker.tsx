'use client';

import { useRef, useState } from 'react';
import { shrinkPhoto } from '@/lib/photo';
import { Avatar } from '@/components/ui';

/** เลือก เปลี่ยน หรือลบรูปโปรไฟล์แบบวงกลม ผู้เรียกเป็นคนบันทึก */
export function PhotoPicker({
  name,
  photo,
  onChange,
  disabled,
  size = 84,
}: {
  name: string;
  photo: string | null;
  onChange: (dataUrl: string | null) => void;
  disabled?: boolean;
  size?: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      onChange(await shrinkPhoto(file));
    } catch (err) {
      setError((err as Error).message);
    }
    if (input.current) input.current.value = '';
  }

  return (
    <div className="flex items-center gap-4">
      <Avatar name={name || '?'} photo={photo ?? undefined} size={size} />
      <div>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-label="เลือกรูปโปรไฟล์"
          className="sr-only"
          disabled={disabled}
          onChange={(e) => pick(e.target.files?.[0])}
        />
        <div className="flex gap-3 text-sm">
          <button type="button" disabled={disabled} onClick={() => input.current?.click()} className="font-medium text-brand hover:underline disabled:opacity-50">
            {photo ? 'เปลี่ยนรูป' : 'เพิ่มรูปโปรไฟล์'}
          </button>
          {photo && (
            <button type="button" disabled={disabled} onClick={() => onChange(null)} className="text-risk-critical hover:underline disabled:opacity-50">
              ลบรูป
            </button>
          )}
        </div>
        <p className="mt-1 text-sm text-ink-muted">JPG, PNG หรือ WebP ระบบตัดเป็นวงกลมให้</p>
        {error && (
          <p role="alert" className="mt-1 text-sm text-risk-critical">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
