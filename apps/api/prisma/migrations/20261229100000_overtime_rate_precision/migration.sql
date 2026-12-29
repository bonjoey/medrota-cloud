-- อัตราต่อเวรเป็นบาทเต็มหาร 8 ชม. ต้องใช้ทศนิยม 3 ตำแหน่งจึงคูณกลับได้พอดี
ALTER TABLE "overtime_policies" ALTER COLUMN "hourlyRateRn" TYPE DECIMAL(10,3), ALTER COLUMN "hourlyRatePn" TYPE DECIMAL(10,3), ALTER COLUMN "hourlyRateNa" TYPE DECIMAL(10,3), ALTER COLUMN "hourlyRateStaff" TYPE DECIMAL(10,3);
ALTER TABLE "overtime_records" ALTER COLUMN "hourlyRate" TYPE DECIMAL(10,3);
