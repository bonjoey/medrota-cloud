-- ติ๊ก OT หลังประกาศตาราง มีผลเฉพาะรายงาน OT
ALTER TABLE "schedule_assignments" ADD COLUMN "overtimeClaimed" BOOLEAN NOT NULL DEFAULT false;
