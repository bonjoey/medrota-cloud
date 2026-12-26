import type { PositionLevel } from '@prisma/client';

export type NursingLevel = Exclude<PositionLevel, 'STAFF'>;

/** เจ้าหน้าที่ประจำแผนกไม่ใช่บุคลากรพยาบาล ห้ามนับเป็นกำลังคนดูแลผู้ป่วย */
export const isNursing = (level: PositionLevel): level is NursingLevel => level !== 'STAFF';

export const positionLabel = (level: PositionLevel): string => (level === 'STAFF' ? 'จนท.' : level);
