import { Workbook } from 'exceljs';
import { parseAttendanceFile } from './attendance-file.parser';

const TZ = 'Asia/Bangkok';
const csv = (text: string) => parseAttendanceFile('a.csv', Buffer.from(text, 'utf8'), TZ);
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe('parseAttendanceFile', () => {
  it('แปลงเวลาไทยเป็น UTC', async () => {
    const { records, errors } = await csv('employee_code,clock_in,clock_out\nN1,2026-11-02 07:55,2026-11-02 16:05\n');
    expect(errors).toEqual([]);
    expect(records[0]).toMatchObject({ employeeCode: 'N1', workDate: '2026-11-02', flag: null });
    expect(iso(records[0].clockIn)).toBe('2026-11-02T00:55:00.000Z');
  });

  it('อ่านหัวตารางไทย ปี พ.ศ. และเวรที่ออกวันถัดไป', async () => {
    const { records } = await csv(
      'รายงานลงเวลา,,,\nรหัสพนักงาน,วันที่,เวลาเข้า,เวลาออก\nN1,30/11/2569,15:50,00:10\n',
    );
    expect(records[0].row).toBe(3);
    expect(iso(records[0].clockIn)).toBe('2026-11-30T08:50:00.000Z');
    expect(iso(records[0].clockOut)).toBe('2026-11-30T17:10:00.000Z');
  });

  it('ไม่เดาเวลาที่ขาด และแยกช่วงเวลาผิดปกติออก', async () => {
    const { records } = await csv(
      'employee_code,clock_in,clock_out\nN1,2026-11-02 08:00,\nN2,2026-11-02 08:00,2026-11-04 08:00\nN3,2026-11-02 08:00,2026-11-02 07:00\n',
    );
    expect(records.map((r) => r.flag)).toEqual(['INCOMPLETE_PAIR', 'INVALID_DURATION', 'INVALID_DURATION']);
    expect(records[0].clockOut).toBeNull();
  });

  it('แจ้งแถวที่อ่านไม่ได้โดยไม่ทิ้งแถวอื่น', async () => {
    const { records, errors } = await csv(
      'employee_code,date,time_in,time_out\nN1,31/02/2026,08:00,16:00\nN2,12/25/2026,08:00,16:00\n,01/11/2026,08:00,16:00\nN4,01/11/2026,25:00,16:00\nN5,01/11/2026,,\nN6,01/11/2026,08:00,16:00\n',
    );
    expect(errors.map((e) => e.row)).toEqual([2, 3, 4, 5, 6]);
    expect(records.map((r) => r.employeeCode)).toEqual(['N6']);
  });

  it('จับคู่บันทึกสแกน IN/OUT และเหลือรายการไม่ครบคู่ไว้', async () => {
    const { records } = await csv(
      'employee_code,datetime,type\nN1,01/11/2026 16:02,OUT\nN1,01/11/2026 07:58,IN\nN1,02/11/2026 07:58,IN\nN1,03/11/2026 07:59,IN\nN1,03/11/2026 16:00,OUT\n',
    );
    expect(records.map((r) => [r.workDate, r.flag])).toEqual([
      ['2026-11-01', null],
      ['2026-11-02', 'INCOMPLETE_PAIR'],
      ['2026-11-03', null],
    ]);
  });

  it('อ่าน CSV แบบ windows-874 และตัวคั่น ;', async () => {
    const thai = (s: string) =>
      Buffer.from([...s].map((c) => (c.charCodeAt(0) >= 0xe00 ? c.charCodeAt(0) - 0xe00 + 0xa0 : c.charCodeAt(0))));
    const { records } = await parseAttendanceFile(
      'a.csv',
      thai('รหัสพนักงาน;วันที่;เวลาเข้า;เวลาออก\nN1;01/11/2569;08:00;16:00\n'),
      TZ,
    );
    expect(records).toHaveLength(1);
  });

  it('อ่าน .xlsx ที่ช่องเป็นวันเวลาจริง และแยกวันที่/เวลา', async () => {
    const wb = new Workbook();
    const ws = wb.addWorksheet('x');
    ws.addRow(['รหัสพนักงาน', 'วันที่', 'เวลาเข้า', 'เวลาออก']);
    ws.addRow(['0012', new Date(Date.UTC(2026, 10, 1)), 8 / 24, new Date(Date.UTC(1899, 11, 30, 16, 30))]);
    const { records, errors } = await parseAttendanceFile('a.xlsx', Buffer.from(await wb.xlsx.writeBuffer()), TZ);
    expect(errors).toEqual([]);
    expect(records[0].employeeCode).toBe('0012');
    expect(iso(records[0].clockIn)).toBe('2026-11-01T01:00:00.000Z');
    expect(iso(records[0].clockOut)).toBe('2026-11-01T09:30:00.000Z');
  });

  it.each([
    ['a.xls', 'x', '.xlsx'],
    ['a.xlsx', 'not a zip', 'เปิดไฟล์ Excel ไม่ได้'],
    ['a.csv', 'name,clock_in\nA,1', 'รหัสพนักงาน'],
    ['a.csv', 'employee_code,clock_in\nA,1', 'หัวคอลัมน์ไม่ครบ'],
    ['a.csv', 'employee_code,clock_in,clock_out\n', 'ไม่มีข้อมูล'],
  ])('ปฏิเสธไฟล์ %s พร้อมเหตุผล', async (name, body, message) => {
    await expect(parseAttendanceFile(name, Buffer.from(body), TZ)).rejects.toThrow(message);
  });
});
