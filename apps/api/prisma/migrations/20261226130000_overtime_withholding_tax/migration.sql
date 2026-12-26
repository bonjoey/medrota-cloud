-- ภาษีหัก ณ ที่จ่ายของค่าตอบแทน OT (%)
ALTER TABLE "overtime_policies" ADD COLUMN "withholdingTaxPercent" DECIMAL(5,2) NOT NULL DEFAULT 7;
ALTER TABLE "overtime_periods" ADD COLUMN "withholdingTaxPercent" DECIMAL(5,2) NOT NULL DEFAULT 7;
