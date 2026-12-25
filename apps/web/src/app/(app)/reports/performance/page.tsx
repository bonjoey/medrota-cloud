'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChartPieIcon } from '@heroicons/react/24/outline';
import { downloadScheduleExport, reportFiles, schedulesApi, type Schedule } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Button, PageHeader, Spinner } from '@/components/ui';
import { PdfPreview } from '@/components/pdf-preview';
import { ReportFilters, type ReportFilter } from '@/components/report-filters';
import { previousMonth } from '@/components/period-picker';

/** FR-R01 */
export default function PerformanceReportPage() {
  const { user } = useAuth();
  const [filter, setFilter] = useState<ReportFilter>(() => ({ period: previousMonth(), position: '', wardId: user?.wardId ?? '' }));
  const [schedule, setSchedule] = useState<Schedule | null | undefined>(undefined);
  const { month, year } = filter.period;
  useEffect(() => {
    if (!filter.wardId) {
      setSchedule(null);
      return;
    }
    let current = true;
    setSchedule(undefined);
    schedulesApi
      .list({ wardId: filter.wardId, month, year })
      .then((rows) => current && setSchedule(rows[0] ?? null))
      .catch(() => current && setSchedule(null));
    return () => {
      current = false;
    };
  }, [filter.wardId, month, year]);
  const id = schedule?.id;
  const load = useCallback(() => reportFiles.schedulePdf(id!, filter.position || undefined), [id, filter.position]);
  return (
    <div>
      <PageHeader
        title="รายงาน/ผลการปฏิบัติงานขึ้นเวร"
        icon={ChartPieIcon}
        actions={
          id && (
            <Button variant="secondary" onClick={() => downloadScheduleExport(id, 'xlsx')}>
              Excel
            </Button>
          )
        }
      />
      <ReportFilters value={filter} onChange={setFilter} />
      {schedule === undefined ? (
        <Spinner />
      ) : (
        <PdfPreview
          load={id ? load : null}
          fileName={`performance-${year}-${month}.pdf`}
          empty={filter.wardId ? 'ยังไม่มีตารางเวรของเดือนนี้' : 'เลือกหน่วยงานเพื่อเปิดรายงาน'}
        />
      )}
    </div>
  );
}
