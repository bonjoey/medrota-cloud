-- ผู้ใช้ยืนยันว่า OT ต้องมาจากการติ๊กเท่านั้น รอบที่ปิดแล้วไม่เปลี่ยน
ALTER TABLE "overtime_policies" ALTER COLUMN "method" SET DEFAULT 'TICKED_SHIFT';
UPDATE "overtime_policies" SET "method" = 'TICKED_SHIFT', "updatedAt" = CURRENT_TIMESTAMP WHERE "method" = 'AFTER_SHIFT';
