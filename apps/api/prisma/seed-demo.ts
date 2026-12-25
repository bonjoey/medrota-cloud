/**
 * ข้อมูลจำลองสำหรับสาธิตครบวงจร (ต้องรัน seed.ts และ seed-test-data.ts ก่อน)
 *
 *   node dist-demo/prisma/seed-demo.js                 เขียนลงฐานข้อมูล
 *   node dist-demo/prisma/seed-demo.js --files <dir>   สร้างไฟล์ตัวอย่าง CSV อย่างเดียว ไม่แตะฐานข้อมูล
 *
 * สร้าง: บุคลากรเพิ่มให้ครบตามอัตรา, ผู้ป่วยย้อนหลัง 24 เดือน, เกณฑ์อัตรากำลัง, วันหยุด, หลักเกณฑ์ OT,
 * ตารางเวรที่ประกาศแล้ว 3 เดือน และเวลาลงงานถึงเมื่อวาน — รันซ้ำได้ ไม่สร้างซ้ำ
 */
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { PositionLevel, PrismaClient } from '@prisma/client';
import { randomBytes, scryptSync } from 'crypto';
import { THAI_HOLIDAYS } from '../src/holidays/thai-holidays';
import { qualityFlag } from '../src/attendance/attendance-file.parser';
import { dateFromKey, zonedDateKey, zonedToUtc } from '../src/common/utils/zoned-time.util';
import { attendanceCsv, censusCsv, generateAttendance, generateCensus, generateRoster, keyOf, Person, ShiftCode, WARDS } from './demo-data';

const TZ = 'Asia/Bangkok';
const FIRST = ['กมล', 'ขวัญใจ', 'จารุวรรณ', 'ชนิดา', 'ณัฐธิดา', 'ดวงใจ', 'ทิพวรรณ', 'นันทนา', 'บุษบา', 'ปวีณา', 'พรทิพย์', 'ภัทรา', 'มาลี', 'รุ่งนภา', 'ลัดดา', 'วรรณา', 'ศศิธร', 'สายใจ', 'อัมพร', 'อุไร'];
const LAST = ['แก้วมณี', 'คำแสน', 'จันทร์ดี', 'ชูใจ', 'ทองสุข', 'นาคสุวรรณ', 'บุญเรือง', 'พรหมดี', 'มีสุข', 'ศรีทอง', 'สมบูรณ์', 'อินทร์แก้ว', 'วงษ์ดี'];
const LEVELS: PositionLevel[] = ['RN', 'PN', 'NA'];

function hashPassword(plain: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(plain, salt, 64).toString('hex')}`;
}

function parseWall(value: string): Date | null {
  if (!value) return null;
  const [day, time] = value.split(' ');
  const [h, m] = time.split(':').map(Number);
  return zonedToUtc(day, h * 60 + m, TZ);
}

function staffNeed(w: (typeof WARDS)[number]) {
  return Object.fromEntries(
    Object.entries(w.ratio).map(([code, ratio]) => {
      const total = Math.max(2, Math.ceil(w.base / ratio));
      const RN = Math.min(total, Math.ceil((total * w.mix[0]) / 100));
      const rest = total - RN;
      const PN = Math.round((rest * w.mix[1]) / Math.max(1, w.mix[1] + w.mix[2]));
      return [code, { RN, PN, NA: rest - PN }];
    }),
  ) as Record<ShiftCode, { RN: number; PN: number; NA: number }>;
}

function monthsBack(todayKey: string, n: number) {
  const [y, m] = todayKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { year, month, dates: Array.from({ length: days }, (_, i) => keyOf(Date.UTC(year, month - 1, i + 1))) };
}

function writeFiles(dir: string, todayKey: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'his-census-demo.csv'), censusCsv(generateCensus(todayKey)));
  const last = monthsBack(todayKey, 1);
  const w = WARDS[0];
  const people: Person[] = LEVELS.flatMap((level, li) =>
    Array.from({ length: w.staff[level] }, (_, i) => ({ id: `${li}-${i}`, code: '', level })),
  ).map((p, i) => ({ ...p, code: `${w.prefix}-${String(i + 1).padStart(2, '0')}` }));
  const codeOf = new Map(people.map((p) => [p.id, p.code]));
  const roster = generateRoster(people, last.dates, staffNeed(w), 1, new Set());
  const rows = generateAttendance(roster.map((r) => ({ code: codeOf.get(r.userId)!, date: r.date, shift: r.code })), 2);
  writeFileSync(join(dir, 'attendance-demo.csv'), attendanceCsv(rows));
  console.log(`สร้างไฟล์ตัวอย่างที่ ${dir}`);
}

async function main() {
  const todayKey = process.env.DEMO_TODAY ?? zonedDateKey(new Date(), TZ);
  const filesAt = process.argv.indexOf('--files');
  if (filesAt >= 0) return writeFiles(process.argv[filesAt + 1], todayKey);
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_DATA !== 'true') {
    throw new Error('ไม่เขียนข้อมูลจำลองลงระบบจริง ถ้าเป็นระบบทดลองให้ตั้ง ALLOW_DEMO_DATA=true');
  }

  const prisma = new PrismaClient();
  try {
    const hospital = await prisma.hospital.findFirstOrThrow({ orderBy: { createdAt: 'asc' } });
    const hospitalId = hospital.id;
    const wards = new Map((await prisma.ward.findMany({ where: { hospitalId } })).map((w) => [w.name, w]));
    if (WARDS.some((w) => !wards.has(w.name))) throw new Error('ไม่พบหอผู้ป่วยทดสอบ กรุณารัน seed-test-data ก่อน');

    if (!hospital.maxHoursPerMonth) await prisma.hospital.update({ where: { id: hospitalId }, data: { maxHoursPerMonth: 208 } });
    await prisma.publicHoliday.createMany({
      data: THAI_HOLIDAYS.map((h) => ({ hospitalId, date: dateFromKey(h.date), name: h.name })),
      skipDuplicates: true,
    });
    await prisma.overtimePolicy.upsert({
      where: { hospitalId },
      update: {},
      create: { hospitalId, hourlyRateRn: 100, hourlyRatePn: 80, hourlyRateNa: 60 },
    });

    const passwordHash = hashPassword(process.env.SEED_TEST_NURSE_PASSWORD ?? 'Nurse1234');
    let nameIndex = 0;
    for (const w of WARDS) {
      const wardId = wards.get(w.name)!.id;
      const current = await prisma.user.findMany({ where: { employeeCode: { startsWith: `${w.prefix}-` } } });
      let next = current.length;
      for (const level of LEVELS) {
        const missing = w.staff[level] - current.filter((u) => u.positionLevel === level && u.status === 'ACTIVE').length;
        for (let i = 0; i < missing; i += 1) {
          next += 1;
          const name = `${FIRST[nameIndex % FIRST.length]} ${LAST[nameIndex % LAST.length]}`;
          nameIndex += 1;
          await prisma.user.create({
            data: {
              hospitalId,
              employeeCode: `${w.prefix}-${String(next).padStart(2, '0')}`,
              fullName: name,
              passwordHash,
              role: 'NURSE',
              positionLevel: level,
              primaryWardId: wardId,
              annualLeaveBalance: 10,
              sickLeaveBalance: 30,
              personalLeaveBalance: 3,
            },
          });
        }
      }
      // ผู้ที่ลาออกไปแล้ว สำหรับ Turnover Rate
      await prisma.user.upsert({
        where: { employeeCode: `${w.prefix}-X1` },
        update: {},
        create: {
          hospitalId,
          employeeCode: `${w.prefix}-X1`,
          fullName: `(จำลอง) ผู้ลาออก ${w.prefix}`,
          role: 'NURSE',
          positionLevel: 'RN',
          primaryWardId: wardId,
          status: 'SUSPENDED',
          employmentEndDate: new Date(Date.parse(todayKey) - (60 + WARDS.indexOf(w) * 45) * 86_400_000),
        },
      });
      await prisma.wardStaffingStandard.upsert({
        where: { wardId },
        update: {},
        create: { wardId, beds: w.beds, patientsPerNurse: w.ratio, skillMixRn: w.mix[0], skillMixPn: w.mix[1], skillMixNa: w.mix[2], minPerShift: 2, planLevel: w.planLevel },
      });
    }

    await prisma.wardCensus.createMany({
      data: generateCensus(todayKey).map((r) => ({
        wardId: wards.get(r.wardName)!.id,
        date: dateFromKey(r.date),
        adc: r.adc,
        plannedAdmissions: r.plannedAdmissions,
        source: 'DEMO',
      })),
      skipDuplicates: true,
    });

    const shiftId = new Map((await prisma.shiftType.findMany({ where: { hospitalId } })).map((s) => [s.code, s.id]));
    for (const [wi, w] of WARDS.entries()) {
      const wardId = wards.get(w.name)!.id;
      const people = (await prisma.user.findMany({ where: { primaryWardId: wardId, status: 'ACTIVE' }, orderBy: { employeeCode: 'asc' } })).map(
        (u) => ({ id: u.id, code: u.employeeCode, level: u.positionLevel }) as Person,
      );
      const codeOf = new Map(people.map((p) => [p.id, p.code]));
      const overload = new Set(people.filter((p) => p.level === 'RN').slice(1, wi === 4 ? 6 : 2).map((p) => p.id));
      for (const back of [2, 1, 0]) {
        const m = monthsBack(todayKey, back);
        const exists = await prisma.schedule.findUnique({ where: { wardId_month_year: { wardId, month: m.month, year: m.year } } });
        if (exists) continue;
        const roster = generateRoster(people, m.dates, staffNeed(w), 50 + wi * 10 + back, overload);
        const publishedAt = new Date(Date.UTC(m.year, m.month - 1, 1) - 7 * 86_400_000);
        await prisma.schedule.create({
          data: {
            hospitalId,
            wardId,
            month: m.month,
            year: m.year,
            status: 'PUBLISHED',
            publishedAt,
            assignments: {
              createMany: { data: roster.map((r) => ({ userId: r.userId, shiftTypeId: shiftId.get(r.code)!, date: dateFromKey(r.date) })) },
            },
          },
        });
        const worked = roster.filter((r) => r.date < todayKey).map((r) => ({ code: codeOf.get(r.userId)!, date: r.date, shift: r.code }));
        const idOf = new Map(people.map((p) => [p.code, p.id]));
        await prisma.timeAttendanceRecord.createMany({
          data: generateAttendance(worked, 500 + wi * 10 + back).map((r) => {
            const clockIn = parseWall(r.clockIn);
            const clockOut = parseWall(r.clockOut);
            const flag = qualityFlag(clockIn, clockOut);
            return {
              userId: idOf.get(r.code)!,
              workDate: dateFromKey(zonedDateKey((clockIn ?? clockOut)!, TZ)),
              clockIn,
              clockOut,
              sourceSystem: 'DEMO',
              sourceKey: `${clockIn?.toISOString() ?? ''}|${clockOut?.toISOString() ?? ''}`,
              dataQualityFlag: flag,
              excludedFromCalc: flag !== null,
            };
          }),
          skipDuplicates: true,
        });
      }
    }
    console.log('สร้างข้อมูลจำลองเสร็จ — ใช้สาธิตเท่านั้น ห้ามใช้ตัดสินใจจริง');
    console.log('ขั้นต่อไป: เข้าระบบด้วย SA0001 แล้วกด "คาดการณ์ทุกหอ", "คำนวณ OT" และ "คำนวณความเหนื่อยล้า"');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('สร้างข้อมูลจำลองไม่สำเร็จ:', err);
  process.exit(1);
});
