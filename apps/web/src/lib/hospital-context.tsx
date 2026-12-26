'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { hospitalApi, type Hospital } from './api-client';

const HospitalContext = createContext<Hospital | null>(null);

/** ชื่อและโลโก้โรงพยาบาลที่แสดงบนเมนูและหัวหน้าจอ */
export function HospitalProvider({ children }: { children: React.ReactNode }) {
  const [hospital, setHospital] = useState<Hospital | null>(null);
  useEffect(() => {
    const load = () => hospitalApi.getMine().then(setHospital).catch(() => undefined);
    load();
    // หน้าตั้งค่าส่งสัญญาณเมื่อบันทึก ชื่อและโลโก้จะเปลี่ยนโดยไม่ต้องโหลดหน้าใหม่
    window.addEventListener('hospital-changed', load);
    return () => window.removeEventListener('hospital-changed', load);
  }, []);
  return <HospitalContext.Provider value={hospital}>{children}</HospitalContext.Provider>;
}

export const useHospital = () => useContext(HospitalContext);
