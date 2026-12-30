const SIZE = 160;

/** ตัดกลางเป็นสี่เหลี่ยมจัตุรัสแล้วย่อเป็น 160x160 ก่อนส่ง รูปจากมือถือจึงไม่หนักระบบ และข้อมูลที่ฝังในรูป เช่น พิกัด ถูกตัดทิ้ง */
export async function shrinkPhoto(file: File): Promise<string> {
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('เปิดรูปนี้ไม่ได้ ใช้ไฟล์ JPG, PNG หรือ WebP');
  }
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('เบราว์เซอร์นี้ย่อรูปไม่ได้');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
  image.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

/** แจ้งเมนูผู้ใช้ด้านบนให้โหลดรูปใหม่ */
export const PHOTO_CHANGED = 'smart-nurse:photo-changed';
