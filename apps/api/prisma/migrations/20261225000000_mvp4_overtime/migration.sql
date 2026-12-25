-- CreateEnum
CREATE TYPE "overtime_method" AS ENUM ('AFTER_SHIFT', 'MONTHLY_THRESHOLD');

-- CreateEnum
CREATE TYPE "overtime_period_status" AS ENUM ('OPEN', 'CLOSED');

-- AlterEnum
ALTER TYPE "import_method" ADD VALUE 'MANUAL';

-- AlterEnum
BEGIN;
CREATE TYPE "overtime_status_new" AS ENUM ('PENDING_REVIEW', 'DISPUTED', 'APPROVED', 'LOCKED');
ALTER TABLE "overtime_records" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "overtime_records" ALTER COLUMN "status" TYPE "overtime_status_new" USING ("status"::text::"overtime_status_new");
ALTER TYPE "overtime_status" RENAME TO "overtime_status_old";
ALTER TYPE "overtime_status_new" RENAME TO "overtime_status";
DROP TYPE "overtime_status_old";
ALTER TABLE "overtime_records" ALTER COLUMN "status" SET DEFAULT 'PENDING_REVIEW';
COMMIT;

-- DropForeignKey
ALTER TABLE "overtime_records" DROP CONSTRAINT "overtime_records_scheduleAssignmentId_fkey";

-- DropIndex
DROP INDEX "overtime_records_userId_month_year_key";

-- AlterTable
ALTER TABLE "time_attendance_records" ADD COLUMN     "correctedById" TEXT,
ADD COLUMN     "correctionReason" TEXT,
ADD COLUMN     "importId" TEXT,
ADD COLUMN     "sourceKey" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "workDate" DATE NOT NULL,
ALTER COLUMN "importMethod" SET DEFAULT 'FILE_IMPORT';

-- AlterTable
ALTER TABLE "overtime_records" DROP COLUMN "adjustmentOfRecordId",
DROP COLUMN "exportedToPayrollAt",
DROP COLUMN "month",
DROP COLUMN "scheduleAssignmentId",
DROP COLUMN "year",
ADD COLUMN     "calcHash" TEXT NOT NULL,
ADD COLUMN     "explainedAt" TIMESTAMP(3),
ADD COLUMN     "hourlyRate" DECIMAL(10,2) NOT NULL,
ADD COLUMN     "periodId" TEXT NOT NULL,
ADD COLUMN     "positionLevel" "position_level" NOT NULL,
ADD COLUMN     "returnReason" TEXT,
ADD COLUMN     "wardId" TEXT;

-- CreateTable
CREATE TABLE "attendance_imports" (
    "id" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "importedById" TEXT NOT NULL,
    "totalRows" INTEGER NOT NULL,
    "createdRows" INTEGER NOT NULL,
    "updatedRows" INTEGER NOT NULL,
    "duplicateRows" INTEGER NOT NULL,
    "flaggedRows" INTEGER NOT NULL,
    "errorRows" INTEGER NOT NULL,
    "errors" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overtime_policies" (
    "id" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "method" "overtime_method" NOT NULL DEFAULT 'AFTER_SHIFT',
    "monthlyStandardHours" DECIMAL(6,2),
    "hourlyRateRn" DECIMAL(10,2) NOT NULL,
    "hourlyRatePn" DECIMAL(10,2) NOT NULL,
    "hourlyRateNa" DECIMAL(10,2) NOT NULL,
    "graceMinutes" INTEGER NOT NULL DEFAULT 15,
    "minOtMinutes" INTEGER NOT NULL DEFAULT 30,
    "roundingMinutes" INTEGER NOT NULL DEFAULT 30,
    "midnightShiftNextDay" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "overtime_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overtime_periods" (
    "id" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "status" "overtime_period_status" NOT NULL DEFAULT 'OPEN',
    "lastCalculatedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "lastExportedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "overtime_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overtime_lines" (
    "id" TEXT NOT NULL,
    "overtimeRecordId" TEXT NOT NULL,
    "assignmentId" TEXT,
    "wardId" TEXT,
    "lineKey" TEXT NOT NULL,
    "workDate" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "shiftCode" TEXT,
    "shiftName" TEXT,
    "plannedStart" TIMESTAMP(3),
    "plannedEnd" TIMESTAMP(3),
    "clockIn" TIMESTAMP(3),
    "clockOut" TIMESTAMP(3),
    "plannedMinutes" INTEGER NOT NULL,
    "actualMinutes" INTEGER NOT NULL,
    "lateMinutes" INTEGER NOT NULL DEFAULT 0,
    "earlyLeaveMinutes" INTEGER NOT NULL DEFAULT 0,
    "calculatedOtMinutes" INTEGER NOT NULL,
    "otMinutes" INTEGER NOT NULL,
    "multiplier" DECIMAL(10,2) NOT NULL,
    "otAmount" DECIMAL(12,2) NOT NULL,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionReason" TEXT,

    CONSTRAINT "overtime_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overtime_adjustments" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "originalMonth" INTEGER NOT NULL,
    "originalYear" INTEGER NOT NULL,
    "hoursDelta" DECIMAL(6,2) NOT NULL,
    "amountDelta" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "overtime_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attendance_imports_hospitalId_createdAt_idx" ON "attendance_imports"("hospitalId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "overtime_policies_hospitalId_key" ON "overtime_policies"("hospitalId");

-- CreateIndex
CREATE UNIQUE INDEX "overtime_periods_hospitalId_year_month_key" ON "overtime_periods"("hospitalId", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "overtime_lines_overtimeRecordId_lineKey_key" ON "overtime_lines"("overtimeRecordId", "lineKey");

-- CreateIndex
CREATE INDEX "time_attendance_records_userId_workDate_idx" ON "time_attendance_records"("userId", "workDate");

-- CreateIndex
CREATE UNIQUE INDEX "time_attendance_records_userId_clockIn_key" ON "time_attendance_records"("userId", "clockIn");

-- CreateIndex
CREATE UNIQUE INDEX "time_attendance_records_userId_sourceKey_key" ON "time_attendance_records"("userId", "sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "overtime_records_periodId_userId_key" ON "overtime_records"("periodId", "userId");

-- AddForeignKey
ALTER TABLE "attendance_imports" ADD CONSTRAINT "attendance_imports_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "time_attendance_records" ADD CONSTRAINT "time_attendance_records_importId_fkey" FOREIGN KEY ("importId") REFERENCES "attendance_imports"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_policies" ADD CONSTRAINT "overtime_policies_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_periods" ADD CONSTRAINT "overtime_periods_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_records" ADD CONSTRAINT "overtime_records_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "overtime_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_records" ADD CONSTRAINT "overtime_records_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_lines" ADD CONSTRAINT "overtime_lines_overtimeRecordId_fkey" FOREIGN KEY ("overtimeRecordId") REFERENCES "overtime_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_adjustments" ADD CONSTRAINT "overtime_adjustments_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "overtime_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_adjustments" ADD CONSTRAINT "overtime_adjustments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

