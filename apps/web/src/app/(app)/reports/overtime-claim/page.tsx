'use client';

import { useCallback, useState } from 'react';
import { ChartPieIcon } from '@heroicons/react/24/outline';
import { reportFiles } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { PageHeader } from '@/components/ui';
import { PdfPreview } from '@/components/pdf-preview';
import { ReportFilters, type ReportFilter } from '@/components/report-filters';
import { previousMonth } from '@/components/period-picker';

export default function OvertimeClaimPage() {
  const { user } = useAuth();
  const [filter, setFilter] = useState<ReportFilter>(() => ({ period: previousMonth(), position: '', wardId: user?.wardId ?? '' }));
  const { month, year } = filter.period;
  const load = useCallback(
    () => reportFiles.overtimeClaimPdf(month, year, filter.wardId, filter.position || undefined),
    [month, year, filter.wardId, filter.position],
  );
  return (
    <div>
      <PageHeader title="รายงาน/ผลการเบิกเงินล่วงเวลา" icon={ChartPieIcon} />
      <ReportFilters value={filter} onChange={setFilter} />
      <PdfPreview load={filter.wardId ? load : null} fileName={`overtime-${year}-${month}.pdf`} empty="เลือกหน่วยงานเพื่อเปิดรายงาน" />
    </div>
  );
}
