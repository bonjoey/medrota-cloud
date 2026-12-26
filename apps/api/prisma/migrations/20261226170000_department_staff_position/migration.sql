-- ตำแหน่ง "เจ้าหน้าที่ประจำแผนก"
ALTER TYPE "position_level" ADD VALUE 'STAFF';
ALTER TABLE "overtime_policies" ADD COLUMN "hourlyRateStaff" DECIMAL(10,2);
