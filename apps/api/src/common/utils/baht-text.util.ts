const DIGITS = ['', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
const PLACES = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];

function read(n: number, afterMillions = false): string {
  if (n >= 1_000_000) return `${read(Math.floor(n / 1_000_000))}ล้าน${read(n % 1_000_000, true)}`;
  const text = String(n);
  return [...text]
    .map((c, i) => {
      const digit = Number(c);
      const place = text.length - 1 - i;
      if (digit === 0) return '';
      if (place === 1 && digit === 1) return 'สิบ';
      if (place === 1 && digit === 2) return 'ยี่สิบ';
      if (place === 0 && digit === 1 && (n > 10 || afterMillions)) return 'เอ็ด';
      return DIGITS[digit] + PLACES[place];
    })
    .join('');
}

/** จำนวนเงินเป็นตัวหนังสือ รับเป็นสตางค์จำนวนเต็ม */
export function bahtText(satang: number): string {
  const baht = Math.floor(satang / 100);
  const rest = satang % 100;
  if (satang === 0) return 'ศูนย์บาทถ้วน';
  return `${baht ? `${read(baht)}บาท` : ''}${rest ? `${read(rest)}สตางค์` : 'ถ้วน'}`;
}
