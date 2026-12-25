import { censusCsv, generateCensus, WARDS } from '../../prisma/demo-data';
import { parseCensusFile } from './census-file.parser';

const parse = (text: string) => parseCensusFile('a.csv', Buffer.from(text, 'utf8'));

describe('parseCensusFile', () => {
  it('อ่านหัวไทย ปี พ.ศ. ยอดนัดล่วงหน้า และป้ายข้อมูลจำลอง', async () => {
    const { records, errors } = await parse(
      'หอผู้ป่วย,วันที่,ผู้ป่วยเฉลี่ย,นัดรับผู้ป่วย,แหล่งข้อมูล\nICU,01/12/2569,"1,006.5",2,ข้อมูลจำลอง\nICU,02/12/2569,,3,\n',
    );
    expect(errors).toEqual([]);
    expect(records[0]).toMatchObject({ date: '2026-12-01', adc: 1006.5, plannedAdmissions: 2, isDemo: true });
    expect(records[1]).toMatchObject({ adc: null, plannedAdmissions: 3, isDemo: false });
  });

  it('แจ้งแถวผิดเฉพาะแถว', async () => {
    const { records, errors } = await parse(
      'ward,date,adc,booked\nA,2026-12-01,abc,\nA,2026-13-01,5,\n,2026-12-01,5,\nA,2026-12-02,,\nA,2026-12-03,-1,\nA,2026-12-04,5,1.5\nA,2026-12-05,5,\nA,2026-12-05,6,\n',
    );
    expect(errors.map((e) => e.row)).toEqual([2, 3, 4, 5, 6, 7, 9]);
    expect(records).toHaveLength(1);
  });

  it('ปฏิเสธไฟล์ที่ไม่มีคอลัมน์จำเป็น', async () => {
    await expect(parse('ward,x\nA,1\n')).rejects.toThrow('ผู้ป่วยเฉลี่ย');
  });

  it('ไฟล์ตัวอย่างที่สร้างให้นำเข้าได้ทุกแถว และสร้างซ้ำได้ชุดเดิม', async () => {
    const rows = generateCensus('2026-12-25');
    expect(generateCensus('2026-12-25')).toEqual(rows);
    const { records, errors } = await parse(censusCsv(rows));
    expect(errors).toEqual([]);
    expect(records).toHaveLength(rows.length);
    expect(records.every((r) => r.isDemo)).toBe(true);
    expect(rows.filter((r) => r.adc !== null)).toHaveLength(730 * WARDS.length);
  });
});
