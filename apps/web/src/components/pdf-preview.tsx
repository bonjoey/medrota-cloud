'use client';

import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/api-client';
import { Alert, Button, EmptyState, Spinner } from '@/components/ui';

/** แสดงไฟล์ PDF ในหน้า ใช้แถบเครื่องมือของ browser (ซูม พิมพ์) และมีปุ่มดาวน์โหลดสำหรับมือถือที่เปิดในหน้าไม่ได้ */
export function PdfPreview({ load, fileName, empty }: { load: (() => Promise<Blob>) | null; fileName: string; empty: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    setError(null);
    if (!load) return;
    let created: string | null = null;
    let current = true;
    load()
      .then((blob) => {
        if (!current) return;
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : 'เปิดรายงานไม่สำเร็จ'));
    return () => {
      current = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [load]);

  if (!load) return <EmptyState label={empty} />;
  if (error) return <Alert kind="info">{error}</Alert>;
  if (!url) return <Spinner label="กำลังสร้างรายงาน..." />;
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button
          variant="secondary"
          onClick={() => {
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            a.click();
          }}
        >
          ดาวน์โหลด PDF
        </Button>
      </div>
      <iframe title={fileName} src={url} className="hidden h-[75vh] w-full rounded border border-field-border md:block" />
      <p className="text-sm text-ink-muted md:hidden">กดดาวน์โหลดเพื่อเปิดรายงานบนมือถือ</p>
    </div>
  );
}
