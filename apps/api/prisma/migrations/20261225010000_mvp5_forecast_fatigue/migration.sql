-- CreateEnum
CREATE TYPE "fatigue_alert_status" AS ENUM ('OPEN', 'ADJUSTED', 'NOT_ADJUSTED');

-- DropForeignKey
ALTER TABLE "forecast_results" DROP CONSTRAINT "forecast_results_hospitalId_fkey";

-- DropForeignKey
ALTER TABLE "forecast_results" DROP CONSTRAINT "forecast_results_wardId_fkey";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "employmentEndDate" DATE;

-- AlterTable
ALTER TABLE "fatigue_scores" DROP COLUMN "acknowledgedById",
DROP COLUMN "actionNotTakenReason",
DROP COLUMN "actionTaken",
ADD COLUMN     "causes" JSONB NOT NULL;

-- DropTable
DROP TABLE "forecast_results";

-- CreateTable
CREATE TABLE "fatigue_alerts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "peakDate" DATE NOT NULL,
    "peakScore" INTEGER NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "causes" JSONB NOT NULL,
    "isEstimate" BOOLEAN NOT NULL,
    "status" "fatigue_alert_status" NOT NULL DEFAULT 'OPEN',
    "decisionReason" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fatigue_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fatigue_review_requests" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "note" TEXT NOT NULL,
    "response" TEXT,
    "answeredById" TEXT,
    "answeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fatigue_review_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fatigue_policies" (
    "id" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "thresholds" JSONB NOT NULL,
    "updatedById" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fatigue_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_holidays" (
    "id" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "public_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ward_census" (
    "id" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "adc" DECIMAL(8,2),
    "plannedAdmissions" INTEGER,
    "source" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ward_census_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ward_staffing_standards" (
    "id" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "beds" INTEGER NOT NULL,
    "patientsPerNurse" JSONB NOT NULL,
    "skillMixRn" INTEGER NOT NULL,
    "skillMixPn" INTEGER NOT NULL,
    "skillMixNa" INTEGER NOT NULL,
    "minPerShift" INTEGER NOT NULL DEFAULT 1,
    "planLevel" TEXT NOT NULL,
    "monthlyHoursPerFte" INTEGER NOT NULL DEFAULT 176,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ward_staffing_standards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forecast_runs" (
    "id" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "trainedThrough" DATE NOT NULL,
    "usesDemoData" BOOLEAN NOT NULL,
    "metrics" JSONB NOT NULL,
    "featureImportance" JSONB NOT NULL,
    "warnings" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forecast_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forecast_points" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "p50" DECIMAL(8,1) NOT NULL,
    "p90" DECIMAL(8,1) NOT NULL,
    "required" JSONB NOT NULL,

    CONSTRAINT "forecast_points_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fatigue_alerts_wardId_year_month_idx" ON "fatigue_alerts"("wardId", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "fatigue_alerts_userId_year_month_key" ON "fatigue_alerts"("userId", "year", "month");

-- CreateIndex
CREATE INDEX "fatigue_review_requests_userId_year_month_idx" ON "fatigue_review_requests"("userId", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "fatigue_policies_hospitalId_key" ON "fatigue_policies"("hospitalId");

-- CreateIndex
CREATE UNIQUE INDEX "public_holidays_hospitalId_date_key" ON "public_holidays"("hospitalId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "ward_census_wardId_date_key" ON "ward_census"("wardId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "ward_staffing_standards_wardId_key" ON "ward_staffing_standards"("wardId");

-- CreateIndex
CREATE INDEX "forecast_runs_wardId_createdAt_idx" ON "forecast_runs"("wardId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "forecast_points_runId_date_key" ON "forecast_points"("runId", "date");

-- AddForeignKey
ALTER TABLE "fatigue_alerts" ADD CONSTRAINT "fatigue_alerts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fatigue_alerts" ADD CONSTRAINT "fatigue_alerts_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fatigue_review_requests" ADD CONSTRAINT "fatigue_review_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fatigue_policies" ADD CONSTRAINT "fatigue_policies_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public_holidays" ADD CONSTRAINT "public_holidays_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_census" ADD CONSTRAINT "ward_census_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ward_staffing_standards" ADD CONSTRAINT "ward_staffing_standards_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "forecast_runs" ADD CONSTRAINT "forecast_runs_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "forecast_points" ADD CONSTRAINT "forecast_points_runId_fkey" FOREIGN KEY ("runId") REFERENCES "forecast_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

