import { MAX_PHOTO_BYTES, photoProblem } from './photo.util';

const url = (type: string, bytes: number[], size = 40) =>
  `data:image/${type};base64,${Buffer.concat([Buffer.from(bytes), Buffer.alloc(size)]).toString('base64')}`;

describe('photoProblem', () => {
  it('รับ JPG และ PNG จริง', () => {
    expect(photoProblem(url('jpeg', [0xff, 0xd8, 0xff]))).toBeNull();
    expect(photoProblem(url('png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
  });
  it('ไม่รับไฟล์ที่ไม่ใช่รูป SVG หรือรูปใหญ่เกินไป', () => {
    expect(photoProblem(url('jpeg', [1, 2, 3]))).toBe('ไฟล์นี้ไม่ใช่รูปภาพ');
    expect(photoProblem('data:image/svg+xml;base64,PHN2Zz4=')).toMatch('รองรับเฉพาะ');
    expect(photoProblem('javascript:alert(1)')).toMatch('รองรับเฉพาะ');
    expect(photoProblem(url('jpeg', [0xff, 0xd8, 0xff], MAX_PHOTO_BYTES))).toBe('รูปใหญ่เกินไป');
  });
});
