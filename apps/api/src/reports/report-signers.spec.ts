import { DEFAULT_POSITIONS, resolveSigners } from './report-signers';

describe('resolveSigners', () => {
  const hospital = [{ name: 'ก', title: 'ชำนาญการ', position: 'หัวหน้าหอ' }, null, { name: 'ค', position: 'รักษาการหัวหน้าพยาบาล' }];

  it('ยังไม่ตั้งค่า ได้ 4 ตำแหน่งตั้งต้นที่เว้นชื่อไว้', () => {
    expect(resolveSigners(null, null)).toEqual(DEFAULT_POSITIONS.map((position) => ({ name: undefined, title: undefined, position })));
  });

  it('ค่าของหอแทนทั้งช่อง ไม่เอาตำแหน่งวิชาชีพของคนอื่นมาปน', () => {
    const [first, , third] = resolveSigners(hospital, [{ name: 'ข', title: ' ', position: '' }]);
    expect(first).toEqual({ name: 'ข', title: undefined, position: 'หัวหน้าหอ' });
    expect(third).toEqual({ name: 'ค', title: undefined, position: 'รักษาการหัวหน้าพยาบาล' });
  });
});
