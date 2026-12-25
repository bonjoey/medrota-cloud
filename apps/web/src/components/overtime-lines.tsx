import type { OvertimeLine } from '@/lib/api-client';
import { describeLine, formatDay, formatHours, formatMoney, formatTime } from '@/lib/overtime-format';

/** FR-U06: ตารางเทียบแผนกับเวลาจริง ใช้ร่วมกันทั้งหน้าผู้ตรวจและหน้า "OT ของฉัน" */
export function OvertimeLinesTable({
  lines,
  renderAction,
}: {
  lines: OvertimeLine[];
  renderAction?: (line: OvertimeLine) => React.ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead className="bg-gray-50 text-left text-gray-600">
          <tr>
            <th className="px-3 py-2 font-medium">วันที่</th>
            <th className="px-3 py-2 font-medium">เวรตามแผน</th>
            <th className="px-3 py-2 font-medium">เวลาจริง</th>
            <th className="px-3 py-2 font-medium">ผลเทียบ</th>
            <th className="px-3 py-2 text-right font-medium">OT (ชม.)</th>
            <th className="px-3 py-2 text-right font-medium">บาท</th>
            {renderAction && <th className="px-3 py-2" />}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {lines.map((l) => {
            const open = l.needsReview && !l.resolvedAt;
            return (
              <tr key={l.id} className={`border-t border-gray-100 align-top ${open ? 'bg-amber-50' : ''}`}>
                <td className="whitespace-nowrap px-3 py-2">{formatDay(l.workDate)}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  {l.shiftName ? `${l.shiftName} ${formatTime(l.plannedStart)}–${formatTime(l.plannedEnd)}` : '–'}
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  {l.clockIn || l.clockOut ? `${l.clockIn ? formatTime(l.clockIn) : 'ไม่มี'}–${l.clockOut ? formatTime(l.clockOut) : 'ไม่มี'}` : '–'}
                </td>
                <td className="px-3 py-2">
                  <span className={open ? 'font-medium text-amber-800' : ''}>{describeLine(l)}</span>
                  {l.resolutionReason && <p className="text-gray-500">ตัดสินแล้ว: {l.resolutionReason}</p>}
                </td>
                <td className="px-3 py-2 text-right">
                  {formatHours(l.otMinutes)}
                  {l.otMinutes !== l.calculatedOtMinutes && (
                    <p className="text-gray-500">ระบบคิด {formatHours(l.calculatedOtMinutes)}</p>
                  )}
                </td>
                <td className="px-3 py-2 text-right">{formatMoney(l.otAmount)}</td>
                {renderAction && <td className="px-3 py-2 text-right">{renderAction(l)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
