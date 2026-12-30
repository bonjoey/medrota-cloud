/** จำนวนคนคือค่าที่ระบบใช้ตรวจกฎ ส่วน % คิดจากจำนวนพยาบาลปัจจุบันเพื่อช่วยกรอกเท่านั้น */

/** ทศนิยม 1 ตำแหน่ง เช่น 5 จาก 50 คน = 10 */
export const percentOf = (count: number, total: number) => (total > 0 ? Math.round((count / total) * 1000) / 10 : null);

/** ปัดขึ้น เพราะเป็นจำนวนขั้นต่ำ เช่น 12% ของ 20 คน = 2.4 → 3 คน อย่างน้อย 1 คน */
export const countFromPercent = (percent: number, total: number) => Math.max(1, Math.ceil(Number(((percent * total) / 100).toFixed(6))));
