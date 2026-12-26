-- AlterTable
ALTER TABLE "schedule_assignments" ADD COLUMN "isOvertime" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "shift_swap_requests" ADD COLUMN "shifts" JSONB;

-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN "reportSigners" JSONB;

-- AlterTable
ALTER TABLE "wards" ADD COLUMN "reportSigners" JSONB;
