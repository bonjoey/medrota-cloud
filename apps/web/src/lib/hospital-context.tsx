'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { hospitalApi, type Hospital } from './api-client';

const HospitalContext = createContext<Hospital | null>(null);

/** ชื่อและโลโก้โรงพยาบาลที่แสดงบนเมนูและหัวหน้าจอ */
export function HospitalProvider({ children }: { children: React.ReactNode }) {
  const [hospital, setHospital] = useState<Hospital | null>(null);
  useEffect(() => {
    hospitalApi.getMine().then(setHospital).catch(() => undefined);
  }, []);
  return <HospitalContext.Provider value={hospital}>{children}</HospitalContext.Provider>;
}

export const useHospital = () => useContext(HospitalContext);
