/**
 * Test-Data Seed — ข้อมูลทดสอบสำหรับทดสอบมือ (Manual UAT) บน Docker Compose Local
 *
 * สร้างข้อมูลอ้างอิงที่จำเป็นสำหรับทดสอบโมดูลต่าง ๆ โดย "ไม่" สร้างข้อมูลตารางเวร
 * (Schedule / ScheduleAssignment) ตามคำขอ — ครอบคลุม:
 *   1. แผนก (Department)              — 4 แผนก
 *   2. หอผู้ป่วย (Ward)                — 5 หอ ผูกกับแผนกและระบุ WardType
 *   3. ประเภทเวร (ShiftType)           — เช้า/บ่าย/ดึก (MORNING/AFTERNOON/NIGHT)
 *   4. กฎการจัดเวร (SchedulingRule)     — Hard 5 กฎ + Soft 3 กฎ (ตรงกับ rule_key ที่
 *      services/ai/app/solver/constraint_model.py รองรับจริง)
 *   5. พยาบาลประจำแผนก (User role=HEAD_NURSE/NURSE ผูก primaryWardId)
 *
 * รันด้วย (ต้อง build ก่อนตาม tsconfig.seed.json เพราะ ts-node ใช้ไม่ได้บน
 * Node 20 Alpine ใน container — ดู apps/api/Dockerfile):
 *   npm run build:seed
 *   node dist-seed/seed-test-data.js
 * หรือในคอนเทนเนอร์ที่ build แล้ว (เมื่อ build:seed รันตั้งแต่ตอน build image):
 *   docker compose exec api node dist-seed/seed-test-data.js
 *
 * Idempotent: รันซ้ำได้ ข้อมูลที่มีอยู่แล้ว (ตาม employeeCode / code / name) จะไม่ถูกสร้างซ้ำ
 */
// หมายเหตุ: ตั้งใจ import เฉพาะ PrismaClient (ไม่ import enum type เช่น WardType/Role/
// PositionLevel/RuleType) แล้วใช้ string literal ตรง ๆ แทน — รูปแบบเดียวกับ prisma/seed.ts
// เดิม เพราะ environment ที่ build/verify สคริปต์นี้อาจไม่สามารถดาวน์โหลด Prisma engine
// binary ได้ (ถูกบล็อกเครือข่าย) ทำให้ไม่มี enum type จริงให้ import — แต่ string literal
// เหล่านี้ตรงกับค่า enum จริงใน schema.prisma ทุกตัว ใช้งานได้ปกติกับ Prisma Client ที่
// generate สมบูรณ์แล้ว (เช่นใน Docker container ของผู้ใช้)
import { PrismaClient } from '@prisma/client';
import * as crypto from 'crypto';

type WardType = 'ICU' | 'GENERAL' | 'ER' | 'OTHER';
type Role = 'SUPER_ADMIN' | 'WARD_ADMIN' | 'HEAD_NURSE' | 'NURSE';
type PositionLevel = 'RN' | 'PN' | 'NA';
type RuleType = 'HARD' | 'SOFT';

const prisma = new PrismaClient();

const DEFAULT_NURSE_PASSWORD = process.env.SEED_TEST_NURSE_PASSWORD ?? 'Nurse1234';

function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

async function getOrCreateHospital() {
  const hospital = await prisma.hospital.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!hospital) {
    throw new Error(
      'ไม่พบ Hospital ในระบบ — กรุณารัน bootstrap seed ก่อน (npm run prisma:seed หรือ ' +
        'prisma:seed:docker) เพื่อสร้าง Hospital + SuperAdmin คนแรก',
    );
  }
  return hospital;
}

async function getOrCreateDepartment(hospitalId: string, name: string) {
  const existing = await prisma.department.findFirst({ where: { hospitalId, name } });
  if (existing) return existing;
  const dept = await prisma.department.create({ data: { hospitalId, name } });
  console.log(`  + แผนก: ${dept.name}`);
  return dept;
}

async function getOrCreateWard(
  hospitalId: string,
  departmentId: string,
  name: string,
  wardType: WardType,
  building: string,
) {
  const existing = await prisma.ward.findFirst({ where: { hospitalId, name } });
  if (existing) return existing;
  const ward = await prisma.ward.create({
    data: { hospitalId, departmentId, name, wardType, building },
  });
  console.log(`  + หอผู้ป่วย: ${ward.name} (${wardType}, ${building})`);
  return ward;
}

async function upsertShiftType(
  hospitalId: string,
  code: string,
  name: string,
  startTime: string,
  endTime: string,
  crossesMidnight: boolean,
  compensationRate: number,
) {
  const shift = await prisma.shiftType.upsert({
    where: { hospitalId_code: { hospitalId, code } },
    update: {},
    create: { hospitalId, code, name, startTime, endTime, crossesMidnight, compensationRate },
  });
  console.log(`  + ประเภทเวร: ${shift.code} (${shift.name}) ${startTime}-${endTime}`);
  return shift;
}

async function getOrCreateRule(
  hospitalId: string,
  wardId: string | null,
  ruleType: RuleType,
  ruleKey: string,
  // JSON-safe flat object (ไม่ใช้ Record<string, unknown> เพราะ Prisma's InputJsonValue
  // ต้องการ value ที่เป็น JSON-compatible เท่านั้น — unknown ไม่ผ่าน type check ตอน build
  // จริงใน container ที่ generate Prisma Client สมบูรณ์ แม้ sandbox พัฒนาจะไม่ฟ้อง เพราะใช้
  // stub client (PrismaClient: any) ที่ข้าม type check ส่วนนี้ไปเฉย ๆ
  parameters: Record<string, string | number | boolean | null>,
  weight: number | null,
  description: string,
) {
  const existing = await prisma.schedulingRule.findFirst({
    where: { hospitalId, wardId, ruleKey, ruleType },
  });
  if (existing) return existing;
  const rule = await prisma.schedulingRule.create({
    data: { hospitalId, wardId, ruleType, ruleKey, parameters, weight, isActive: true },
  });
  console.log(`  + กฎ (${ruleType}): ${ruleKey}${wardId ? ' [เฉพาะ Ward]' : ' [ทั้งโรงพยาบาล]'} — ${description}`);
  return rule;
}

async function upsertNurse(
  hospitalId: string,
  wardId: string,
  employeeCode: string,
  fullName: string,
  role: Role,
  positionLevel: PositionLevel,
  status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE',
) {
  const email = `${employeeCode.toLowerCase()}@demo-hospital.local`;
  const nurse = await prisma.user.upsert({
    where: { employeeCode },
    update: {},
    create: {
      hospitalId,
      employeeCode,
      fullName,
      email,
      passwordHash: hashPassword(DEFAULT_NURSE_PASSWORD),
      role,
      positionLevel,
      primaryWardId: wardId,
      status,
      annualLeaveBalance: 10,
      sickLeaveBalance: 30,
      personalLeaveBalance: 3,
      mustChangePassword: false,
    },
  });
  console.log(`  + พยาบาล: ${nurse.employeeCode} ${nurse.fullName} (${role}/${positionLevel})`);
  return nurse;
}

async function main() {
  const hospital = await getOrCreateHospital();
  console.log(`ใช้ Hospital: ${hospital.name} (${hospital.id})\n`);

  // 1) แผนก ----------------------------------------------------------------
  console.log('กำลังสร้างแผนก...');
  const deptMedicine = await getOrCreateDepartment(hospital.id, 'อายุรกรรม');
  const deptSurgery = await getOrCreateDepartment(hospital.id, 'ศัลยกรรม');
  const deptCriticalCare = await getOrCreateDepartment(hospital.id, 'เวชบำบัดวิกฤต');
  const deptEmergency = await getOrCreateDepartment(hospital.id, 'อุบัติเหตุและฉุกเฉิน');

  // 2) หอผู้ป่วย --------------------------------------------------------------
  console.log('\nกำลังสร้างหอผู้ป่วย...');
  const wardMed1 = await getOrCreateWard(
    hospital.id,
    deptMedicine.id,
    'หอผู้ป่วยอายุรกรรม 1',
    'GENERAL',
    'อาคาร 1',
  );
  const wardMed2 = await getOrCreateWard(
    hospital.id,
    deptMedicine.id,
    'หอผู้ป่วยอายุรกรรม 2',
    'GENERAL',
    'อาคาร 1',
  );
  const wardSurgery = await getOrCreateWard(
    hospital.id,
    deptSurgery.id,
    'หอผู้ป่วยศัลยกรรม',
    'GENERAL',
    'อาคาร 2',
  );
  const wardIcu = await getOrCreateWard(
    hospital.id,
    deptCriticalCare.id,
    'หอผู้ป่วยวิกฤต (ICU)',
    'ICU',
    'อาคาร 3',
  );
  const wardEr = await getOrCreateWard(
    hospital.id,
    deptEmergency.id,
    'ห้องฉุกเฉิน (ER)',
    'ER',
    'อาคาร 1',
  );

  // 3) ประเภทเวร (เช้า/บ่าย/ดึก) ------------------------------------------------
  console.log('\nกำลังสร้างประเภทเวร...');
  await upsertShiftType(hospital.id, 'MORNING', 'เวรเช้า', '08:00', '16:00', false, 1.0);
  await upsertShiftType(hospital.id, 'AFTERNOON', 'เวรบ่าย', '16:00', '00:00', false, 1.1);
  // NIGHT ต้องตั้ง crossesMidnight = true เพราะ solver (constraint_model.py) ใช้ flag นี้
  // ระบุว่าเวรใดคือ "เวรดึก" สำหรับกฎ Quick Return / เวรดึกติดต่อกัน — ไม่ได้คำนวณจากเวลาเอง
  await upsertShiftType(hospital.id, 'NIGHT', 'เวรดึก', '00:00', '08:00', true, 1.3);

  // 4) กฎการจัดเวร ------------------------------------------------------------
  // ruleKey ต้องตรงกับที่ services/ai/app/solver/constraint_model.py รองรับจริง
  console.log('\nกำลังสร้างกฎการจัดเวร...');

  // Hard — ทั้งโรงพยาบาล
  await getOrCreateRule(
    hospital.id,
    null,
    'HARD',
    'MIN_STAFF_PER_SHIFT',
    { shiftCode: 'MORNING', min: 2 },
    null,
    'เวรเช้าต้องมีพยาบาลอย่างน้อย 2 คนต่อหอ (ค่าเริ่มต้นทั้งโรงพยาบาล)',
  );
  await getOrCreateRule(
    hospital.id,
    null,
    'HARD',
    'MAX_CONSECUTIVE_NIGHT_SHIFTS',
    { shiftCode: 'NIGHT', maxConsecutiveDays: 2 },
    null,
    'ห้ามขึ้นเวรดึกติดต่อกันเกิน 2 วัน',
  );
  await getOrCreateRule(
    hospital.id,
    null,
    'HARD',
    'MIN_REST_HOURS',
    { minHours: 8, description: 'ห้าม Quick Return: เวรดึกต่อด้วยเวรเช้าวันถัดไปทันที' },
    null,
    'พักขั้นต่ำระหว่างเวร (ป้องกัน Quick Return)',
  );
  await getOrCreateRule(
    hospital.id,
    null,
    'HARD',
    'APPROVED_LEAVE_BLOCK',
    {},
    null,
    'ห้ามมอบหมายเวรทับวันลาที่อนุมัติแล้ว (บังคับใช้เสมอ)',
  );

  // Hard — เฉพาะ ICU (ต้องการกำลังคนเวรดึกมากกว่าหอทั่วไป)
  await getOrCreateRule(
    hospital.id,
    wardIcu.id,
    'HARD',
    'MIN_STAFF_PER_SHIFT',
    { shiftCode: 'NIGHT', min: 2 },
    null,
    'เวรดึกของ ICU ต้องมีพยาบาลอย่างน้อย 2 คน (สูงกว่าหอทั่วไป)',
  );

  // Soft — ทั้งโรงพยาบาล
  await getOrCreateRule(
    hospital.id,
    null,
    'SOFT',
    'NIGHT_SHIFT_FAIRNESS',
    {},
    5,
    'กระจายเวรดึกให้เท่าเทียมกันระหว่างพยาบาล',
  );
  await getOrCreateRule(
    hospital.id,
    null,
    'SOFT',
    'HOLIDAY_SHIFT_FAIRNESS',
    {},
    3,
    'กระจายเวรวันหยุด (เสาร์-อาทิตย์) ให้เท่าเทียมกัน',
  );
  await getOrCreateRule(
    hospital.id,
    null,
    'SOFT',
    'SHIFT_PATTERN_CONTINUITY',
    {},
    2,
    'ลดการสลับรูปแบบเวรกะทันหัน (เช่น บ่าย→เช้าวันรุ่งขึ้น) เพื่อความต่อเนื่อง',
  );

  // 5) พยาบาลประจำแผนก/หอผู้ป่วย -----------------------------------------------
  console.log('\nกำลังสร้างพยาบาลประจำแผนก...');

  type NurseSpec = {
    code: string;
    name: string;
    role: Role;
    level: PositionLevel;
    status?: 'ACTIVE' | 'SUSPENDED';
  };

  const wardStaffPlan: Array<{ ward: { id: string }; staff: NurseSpec[] }> = [
    {
      ward: wardMed1,
      staff: [
        { code: 'MED1-01', name: 'สมหญิง ใจดี', role: 'HEAD_NURSE', level: 'RN' },
        { code: 'MED1-02', name: 'นภา รุ่งเรือง', role: 'NURSE', level: 'RN' },
        { code: 'MED1-03', name: 'กานดา ศรีสุข', role: 'NURSE', level: 'RN' },
        { code: 'MED1-04', name: 'พิมพ์ใจ แสงทอง', role: 'NURSE', level: 'PN' },
      ],
    },
    {
      ward: wardMed2,
      staff: [
        { code: 'MED2-01', name: 'วิไล ชื่นบาน', role: 'HEAD_NURSE', level: 'RN' },
        { code: 'MED2-02', name: 'อรุณี พงษ์ไทย', role: 'NURSE', level: 'RN' },
        { code: 'MED2-03', name: 'ธิดา มั่นคง', role: 'NURSE', level: 'PN' },
        { code: 'MED2-04', name: 'สุนีย์ ทองดี', role: 'NURSE', level: 'NA' },
      ],
    },
    {
      ward: wardSurgery,
      staff: [
        { code: 'SURG-01', name: 'ประภา เกษมสุข', role: 'HEAD_NURSE', level: 'RN' },
        { code: 'SURG-02', name: 'จันทร์เพ็ญ วงศ์สวัสดิ์', role: 'NURSE', level: 'RN' },
        { code: 'SURG-03', name: 'รัตนา บุญมาก', role: 'NURSE', level: 'RN' },
        { code: 'SURG-04', name: 'ศิริพร แก้วใส', role: 'NURSE', level: 'PN' },
      ],
    },
    {
      ward: wardIcu,
      staff: [
        { code: 'ICU-01', name: 'มณี เพชรรัตน์', role: 'HEAD_NURSE', level: 'RN' },
        { code: 'ICU-02', name: 'สุภาพร ไชยวงศ์', role: 'NURSE', level: 'RN' },
        { code: 'ICU-03', name: 'ชลธิชา นิลวรรณ', role: 'NURSE', level: 'RN' },
        { code: 'ICU-04', name: 'กมลวรรณ สายทอง', role: 'NURSE', level: 'RN' },
        { code: 'ICU-05', name: 'ปรียา ศรีวิไล', role: 'NURSE', level: 'PN' },
      ],
    },
    {
      ward: wardEr,
      staff: [
        { code: 'ER-01', name: 'อนงค์ รักษ์ดี', role: 'HEAD_NURSE', level: 'RN' },
        { code: 'ER-02', name: 'ธนพร ยิ่งยงค์', role: 'NURSE', level: 'RN' },
        { code: 'ER-03', name: 'นงลักษณ์ ประดิษฐ์', role: 'NURSE', level: 'RN' },
        // ตัวอย่าง User ที่ถูกระงับบัญชี — มีไว้ทดสอบ filter ตาม UserStatus
        { code: 'ER-04', name: 'วีระยุทธ จันทร์แจ้ง', role: 'NURSE', level: 'NA', status: 'SUSPENDED' },
      ],
    },
  ];

  for (const { ward, staff } of wardStaffPlan) {
    for (const s of staff) {
      await upsertNurse(hospital.id, ward.id, s.code, s.name, s.role, s.level, s.status ?? 'ACTIVE');
    }
  }

  console.log(`\nเสร็จสิ้น — รหัสผ่านเริ่มต้นของพยาบาลทดสอบทุกคน: ${process.env.SEED_TEST_NURSE_PASSWORD ? 'ตามที่ตั้งใน SEED_TEST_NURSE_PASSWORD' : DEFAULT_NURSE_PASSWORD}`);
  console.log('(ไม่ได้สร้างข้อมูลตารางเวร/การมอบหมายเวร — Schedule / ScheduleAssignment — ตามคำขอ)');
}

main()
  .catch((err) => {
    console.error('Seed ข้อมูลทดสอบล้มเหลว:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
