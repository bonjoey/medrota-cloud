-- หนึ่งคนขึ้นได้หลายเวรในวันเดียว แต่เวรเดียวกันซ้ำไม่ได้
DROP INDEX "schedule_assignments_userId_date_key";
CREATE UNIQUE INDEX "schedule_assignments_userId_date_shiftTypeId_key" ON "schedule_assignments"("userId", "date", "shiftTypeId");
