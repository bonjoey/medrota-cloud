/** รายการข้อความหลายคอลัมน์ สูงไม่เกิน 10 บรรทัด ที่เหลือเลื่อนดูในกรอบ */
export function FindingList({ items, label }: { items: string[]; label: string }) {
  return (
    <ul className="mt-1 grid max-h-60 list-disc grid-cols-1 gap-x-8 overflow-y-auto pl-5 leading-6 md:grid-cols-2 xl:grid-cols-3" tabIndex={0} aria-label={label}>
      {items.map((text, i) => (
        <li key={i}>{text}</li>
      ))}
    </ul>
  );
}
