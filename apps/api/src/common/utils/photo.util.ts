/** รูปที่เบราว์เซอร์ย่อเป็น 160x160 แล้วไม่ควรเกินนี้ */
export const MAX_PHOTO_BYTES = 60_000;

const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  jpeg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  webp: (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
};

/** คืนข้อความบอกปัญหา หรือ null ถ้าเป็นรูปจริง (ดูเนื้อไฟล์ ไม่เชื่อชนิดที่ผู้ส่งบอก และไม่รับ SVG) */
export function photoProblem(dataUrl: string): string | null {
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) return 'รองรับเฉพาะรูป JPG, PNG หรือ WebP';
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > MAX_PHOTO_BYTES) return 'รูปใหญ่เกินไป';
  return SIGNATURES[match[1]](bytes) ? null : 'ไฟล์นี้ไม่ใช่รูปภาพ';
}
