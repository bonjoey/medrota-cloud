/* eslint-disable @next/next/no-img-element -- โลโก้มาจาก URL ที่โรงพยาบาลตั้งเอง ไม่รู้โดเมนล่วงหน้า */
import { HeartIcon } from '@heroicons/react/24/outline';

export function BrandLogo({ src, alt, size }: { src?: string | null; alt: string; size: number }) {
  if (src) return <img src={src} alt={alt} width={size} height={size} className="rounded-full bg-white object-contain" style={{ width: size, height: size }} />;
  return (
    <span className="inline-flex items-center justify-center rounded-full bg-white text-brand shadow-sm" style={{ width: size, height: size }}>
      <HeartIcon style={{ width: size * 0.55 }} aria-label={alt} />
    </span>
  );
}
