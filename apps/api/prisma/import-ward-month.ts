/**
 * ล้างข้อมูลทั้งหมด แล้วใส่ตารางเวรจริงของหอผู้ป่วย 1 เดือนจากไฟล์ JSON
 *
 *   node dist-demo/prisma/import-ward-month.js <ไฟล์.real.json> --wipe
 *
 * ไฟล์มีชื่อบุคคลจริง ห้ามใส่ใน Git (.gitignore กัน *.real.json ไว้แล้ว)
 * รหัสในช่อง: c b d = เช้า บ่าย ดึก, C B D = เวรนั้นเป็น OT, Cc = เช้าปกติที่นับ OT เพิ่ม (ช่องนับ 1 เวร), V = ลาพักผ่อน, O = หยุด (รวมลาวิชาการ "ชว" ในใบจริง)
 * ล้างและใส่ใน transaction เดียว ถ้าใส่ไม่สำเร็จข้อมูลเดิมยังอยู่ครบ
 */
import { readFileSync } from 'fs';
import { randomBytes, scryptSync } from 'crypto';
import { PositionLevel, Prisma, PrismaClient, Role } from '@prisma/client';
import { shiftWindow } from '../src/overtime/overtime.calculator';
import { dateFromKey, shiftDateKey } from '../src/common/utils/zoned-time.util';

interface WardMonth {
  /** true = แทนชื่อคน รหัส และชื่อโรงพยาบาลแล้ว จำเป็นเมื่อนำขึ้น Cloud ผ่าน GitHub Actions */
  anonymized?: boolean;
  hospital: string;
  department: string;
  ward: string;
  year: number;
  month: number;
  /** บาทต่อเวร 8 ชม. */
  overtimePerShift: Record<PositionLevel, number>;
  signers: Array<{ name: string; title: string; position: string }>;
  holidays: Array<{ date: string; name: string }>;
  staff: Array<{ code: string; name: string; level: PositionLevel; role: Role; days: string[] }>;
}

const TZ = 'Asia/Bangkok';
const SHIFTS = [
  { letter: 'c', code: 'MORNING', name: 'เวรเช้า', startTime: '08:00', endTime: '16:00', crossesMidnight: false },
  { letter: 'b', code: 'AFTERNOON', name: 'เวรบ่าย', startTime: '16:00', endTime: '00:00', crossesMidnight: false },
  { letter: 'd', code: 'NIGHT', name: 'เวรดึก', startTime: '00:00', endTime: '08:00', crossesMidnight: true },
];
const LOCAL_HOSTS = ['localhost', '127.0.0.1', 'postgres', 'db'];

function hashPassword(plain: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(plain, salt, 64).toString('hex')}`;
}

async function wipe(tx: Prisma.TransactionClient) {
  const tables = await tx.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename::text AS tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations'`;
  await tx.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
}

async function load(tx: Prisma.TransactionClient, data: WardMonth, password: string) {
  const { id: hospitalId } = await tx.hospital.create({ data: { name: data.hospital, timezone: TZ, reportSigners: data.signers } });
  const department = await tx.department.create({ data: { hospitalId, name: data.department } });
  const ward = await tx.ward.create({ data: { hospitalId, departmentId: department.id, name: data.ward, wardType: 'GENERAL' } });
  const shiftIds = new Map<string, string>();
  for (const { letter, ...s } of SHIFTS) {
    // ใบเบิกจ่ายเท่ากันทุกเวร จึงใช้ตัวคูณ 1
    shiftIds.set(letter, (await tx.shiftType.create({ data: { ...s, hospitalId, compensationRate: 1 } })).id);
  }
  const hourly = (level: PositionLevel) => data.overtimePerShift[level] / 8;
  await tx.overtimePolicy.create({ data: { hospitalId, hourlyRateRn: hourly('RN'), hourlyRatePn: hourly('PN'), hourlyRateNa: hourly('NA'), hourlyRateStaff: hourly('STAFF') } });
  await tx.schedulingRule.create({ data: { hospitalId, ruleType: 'HARD', ruleKey: 'APPROVED_LEAVE_BLOCK', parameters: {} } });
  await tx.publicHoliday.createMany({ data: data.holidays.map((h) => ({ hospitalId, date: dateFromKey(h.date), name: h.name })) });

  const passwordHash = hashPassword(password);
  const admin = await tx.user.create({
    data: { hospitalId, employeeCode: 'ADMIN', fullName: 'ผู้ดูแลระบบ', role: 'SUPER_ADMIN', positionLevel: 'RN', passwordHash, passwordUpdatedAt: new Date() },
  });
  const schedule = await tx.schedule.create({
    data: { hospitalId, wardId: ward.id, month: data.month, year: data.year, status: 'PUBLISHED', publishedAt: new Date(), publishedById: admin.id },
  });

  const dayCount = new Date(Date.UTC(data.year, data.month, 0)).getUTCDate();
  const firstDay = `${data.year}-${String(data.month).padStart(2, '0')}-01`;
  const total = { shifts: 0, overtime: 0, leave: 0 };
  // ใส่ทีเดียวตอนท้าย เพราะฐานข้อมูลบน Cloud อยู่ไกล ใส่ทีละแถวจะช้าจนหมดเวลา
  const assignments: Prisma.ScheduleAssignmentCreateManyInput[] = [];
  const attendance: Prisma.TimeAttendanceRecordCreateManyInput[] = [];
  // หน้าตารางเรียงคนที่สร้างล่าสุดก่อน จึงใส่จากท้ายใบขึ้นไป ให้ลำดับบนจอตรงกับใบจริง
  for (const person of [...data.staff].reverse()) {
    if (person.days.length !== dayCount) throw new Error(`${person.code} มี ${person.days.length} วัน ต้องมี ${dayCount} วัน`);
    const user = await tx.user.create({
      data: {
        hospitalId,
        employeeCode: person.code,
        fullName: person.name,
        role: person.role,
        positionLevel: person.level,
        primaryWardId: ward.id,
        passwordHash,
        passwordUpdatedAt: new Date(),
      },
    });
    for (const [i, cell] of person.days.entries()) {
      const key = shiftDateKey(firstDay, i);
      if (!/^(O|V?[cbdCBD]*)$/.test(cell) || cell === '') throw new Error(`${person.code} วันที่ ${i + 1}: อ่านรหัส "${cell}" ไม่ได้`);
      if (cell.includes('V')) {
        total.leave += 1;
        await tx.leaveRequest.create({
          data: { userId: user.id, leaveType: 'VACATION', startDate: dateFromKey(key), endDate: dateFromKey(key), reason: 'นำเข้าจากตารางเวรเดิม', status: 'APPROVED', decidedById: admin.id, decidedAt: new Date() },
        });
      }
      for (const { letter, ...s } of SHIFTS) {
        const normal = cell.includes(letter);
        const overtime = cell.includes(letter.toUpperCase());
        if (!normal && !overtime) continue;
        total.shifts += 1;
        total.overtime += overtime ? 1 : 0;
        assignments.push({
          scheduleId: schedule.id,
          userId: user.id,
          shiftTypeId: shiftIds.get(letter)!,
          date: dateFromKey(key),
          isManualOverride: true,
          isOvertime: overtime && !normal,
          overtimeClaimed: overtime && normal,
        });
        const { start, end } = shiftWindow({ id: '', wardId: null, date: key, shiftCode: s.code, shiftName: s.name, multiplier: 1, ...s }, TZ, true);
        attendance.push({ userId: user.id, workDate: dateFromKey(s.crossesMidnight ? shiftDateKey(key, 1) : key), clockIn: start, clockOut: end, sourceSystem: 'ตามตารางเวร' });
      }
    }
  }
  await tx.scheduleAssignment.createMany({ data: assignments });
  await tx.timeAttendanceRecord.createMany({ data: attendance });
  return total;
}

async function main() {
  const [file, ...flags] = process.argv.slice(2);
  if (!file || !flags.includes('--wipe')) {
    throw new Error('วิธีใช้: import-ward-month.js <ไฟล์.real.json> --wipe  (--wipe = ยืนยันว่าลบข้อมูลเดิมทั้งหมด)');
  }
  const host = new URL(process.env.DATABASE_URL ?? '').hostname;
  if (!LOCAL_HOSTS.includes(host) && !flags.includes(`--host=${host}`)) {
    throw new Error(`ฐานข้อมูลอยู่ที่ ${host} ไม่ใช่เครื่องนี้ ถ้าตั้งใจล้างจริงให้เพิ่ม --host=${host}`);
  }
  const data = JSON.parse(readFileSync(file, 'utf8')) as WardMonth;
  if (flags.includes('--require-anonymized') && data.anonymized !== true) {
    throw new Error('ไฟล์นี้มีชื่อบุคคลจริง ใช้กับ Cloud ไม่ได้ ให้ใช้ไฟล์ที่ตัดชื่อแล้ว (anonymized: true)');
  }
  const prisma = new PrismaClient();
  try {
    const total = await prisma.$transaction(
      async (tx) => {
        await wipe(tx);
        return load(tx, data, process.env.SEED_TEST_NURSE_PASSWORD ?? 'Nurse1234');
      },
      { timeout: 300_000, maxWait: 10_000 },
    );
    console.log(`ล้างข้อมูลเดิมแล้วใส่ ${data.hospital} ${data.ward} เดือน ${data.month}/${data.year + 543}`);
    console.log(`เจ้าหน้าที่ ${data.staff.length} คน  เวร ${total.shifts}  เป็น OT ${total.overtime}  วันลา ${total.leave}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('นำเข้าไม่สำเร็จ ข้อมูลเดิมไม่ถูกแตะ:', err instanceof Error ? err.message : err);
  process.exit(1);
});
