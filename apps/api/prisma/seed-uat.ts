/**
 * สถานการณ์สำหรับทดสอบทุกฟังก์ชัน (UAT) — ต้องรัน seed, seed-test-data และ seed-demo ก่อน
 *
 *   node dist-demo/prisma/seed-uat.js
 *
 * ใช้ "เดือนถัดไป" ทั้งหมด เพื่อไม่ให้ทับตารางที่มีเวลาลงงานแล้ว
 *   MED1 ประกาศแล้ว (คำขอลา แลกเวร)  MED2 ร่างที่ตั้งใจให้ผิดกฎ  ICU รอตรวจ  ER อนุมัติแล้ว  SURG ไม่มี (ใช้ทดสอบสร้างใหม่และ AI)
 * ทำใน transaction เดียว ถ้าล้มกลางทางจะไม่เหลือข้อมูลครึ่ง ๆ กลาง ๆ และรันซ้ำจะข้าม
 */
import { randomBytes, scryptSync } from 'crypto';
import { LeaveStatus, LeaveType, Prisma, PrismaClient, ScheduleStatus, SwapStatus } from '@prisma/client';
import { dateFromKey, dateKeyOf, zonedDateKey } from '../src/common/utils/zoned-time.util';
import { shiftWindow } from '../src/overtime/overtime.calculator';
import { generateRoster, keyOf, Person, ShiftCode, WARDS } from './demo-data';
import { staffNeed } from './staff-need';

const DAY = 86_400_000;
const NEXT_MONTH_PLAN: Array<{ prefix: string; status: ScheduleStatus }> = [
  { prefix: 'MED1', status: 'PUBLISHED' },
  { prefix: 'MED2', status: 'DRAFT' },
  { prefix: 'ICU', status: 'REVIEW' },
  { prefix: 'ER', status: 'APPROVED' },
];

interface Shift {
  userId: string;
  date: string;
  code: ShiftCode;
}

function hashPassword(plain: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(plain, salt, 64).toString('hex')}`;
}

/** กติกาเดียวกับตัวสร้างตารางจำลอง: ไม่ซ้อนวัน พักพอ เวรดึกติดกันไม่เกิน 2 */
function isValid(shifts: Shift[]): boolean {
  const byDate = new Map(shifts.map((s) => [s.date, s.code]));
  if (byDate.size !== shifts.length) return false;
  return shifts.every((s) => {
    const at = (offset: number) => byDate.get(keyOf(Date.parse(s.date) + offset * DAY));
    if (s.code === 'NIGHT') return (at(1) ?? 'NIGHT') === 'NIGHT' && !(at(1) === 'NIGHT' && at(2) === 'NIGHT');
    return !(s.code === 'AFTERNOON' && at(1) === 'MORNING');
  });
}

/** หาเวรคู่หนึ่งที่สลับกันแล้วไม่ผิดกฎ โดยไม่ใช้เวรที่ถูกใช้ในคำขออื่นแล้ว */
function findSwap(roster: Shift[], pool: Shift[], a: string, others: string[], used: Set<Shift>): [Shift, Shift] {
  for (const mine of pool.filter((s) => s.userId === a && !used.has(s))) {
    for (const b of others) {
      for (const theirs of pool.filter((s) => s.userId === b && !used.has(s) && s.date !== mine.date)) {
        const swapped = (id: string, out: Shift, into: Shift) => [
          ...roster.filter((s) => s.userId === id && s !== out),
          { ...into, userId: id },
        ];
        if (isValid(swapped(a, mine, theirs)) && isValid(swapped(b, theirs, mine))) {
          used.add(mine).add(theirs);
          return [mine, theirs];
        }
      }
    }
  }
  throw new Error('หาเวรที่แลกกันได้ไม่พบ');
}

/** ตัวสุ่มเหลือบางเวรว่างได้ จึงลองจนได้ตารางที่ทุกเวรมีอย่างน้อย 2 คน */
function fullRoster(people: Person[], dates: string[], prefix: string, seed: number): Shift[] {
  const need = staffNeed(WARDS.find((w) => w.prefix === prefix)!);
  for (let i = 0; i < 100; i += 1) {
    const roster: Shift[] = generateRoster(people, dates, need, seed + i, new Set());
    const count = (date: string, code: ShiftCode) => roster.filter((s) => s.date === date && s.code === code).length;
    if (dates.every((d) => (['MORNING', 'AFTERNOON', 'NIGHT'] as const).every((c) => count(d, c) >= 2))) return roster;
  }
  throw new Error(`จัดตารางจำลองของ ${prefix} ให้ครบทุกเวรไม่ได้`);
}

/** ใส่ข้อผิดพลาดให้ "ตรวจกฎการจัดเวร" มีอะไรให้เจอ: เวรดึก 4 คืนติด ต่อด้วยเวรเช้า และเวรเช้าวันที่ 20 เหลือ 1 คน */
function breakRules(roster: Shift[], victim: string, month: string): Shift[] {
  const dates = ['10', '11', '12', '13', '14'].map((d) => `${month}-${d}`);
  const planted = dates.map((date, i) => ({ userId: victim, date, code: (i < 4 ? 'NIGHT' : 'MORNING') as ShiftCode }));
  const kept = roster.filter((s) => !(s.userId === victim && dates.includes(s.date)));
  const thin = kept.filter((s) => s.date === `${month}-20` && s.code === 'MORNING').slice(1);
  return [...kept.filter((s) => !thin.includes(s)), ...planted];
}

async function build(tx: Prisma.TransactionClient, todayKey: string) {
  const hospital = await tx.hospital.findFirstOrThrow({ orderBy: { createdAt: 'asc' } });
  const hospitalId = hospital.id;
  const [y, m] = todayKey.split('-').map(Number);
  const first = new Date(Date.UTC(y, m, 1));
  const year = first.getUTCFullYear();
  const month = first.getUTCMonth() + 1;
  const monthKey = keyOf(first.getTime()).slice(0, 7);
  const dates = Array.from({ length: new Date(Date.UTC(year, month, 0)).getUTCDate() }, (_, i) => keyOf(Date.UTC(year, month - 1, i + 1)));
  const on = (day: number) => dateFromKey(dates[day - 1]);

  const wards = new Map((await tx.ward.findMany({ where: { hospitalId } })).map((w) => [w.name, w.id]));
  const wardOf = (prefix: string) => wards.get(WARDS.find((w) => w.prefix === prefix)!.name)!;
  const shiftId = new Map((await tx.shiftType.findMany({ where: { hospitalId } })).map((s) => [s.code, s.id]));

  const passwordHash = hashPassword(process.env.SEED_TEST_NURSE_PASSWORD ?? 'Nurse1234');
  const base = { hospitalId, passwordHash, positionLevel: 'RN' as const };
  const med1 = wardOf('MED1');
  await tx.user.createMany({
    data: [
      { ...base, employeeCode: 'UAT-SUPER', fullName: 'ทดสอบ ผู้ดูแลระบบ', role: 'SUPER_ADMIN' },
      { ...base, employeeCode: 'UAT-ADMIN', fullName: 'ทดสอบ ผู้ดูแลหอผู้ป่วย', role: 'WARD_ADMIN' },
      { ...base, employeeCode: 'UAT-NEW', fullName: 'ทดสอบ พนักงานใหม่', role: 'NURSE', primaryWardId: med1, mustChangePassword: true },
      { ...base, employeeCode: 'UAT-LEAVE', fullName: 'ทดสอบ วันลาใกล้หมด', role: 'NURSE', primaryWardId: med1, annualLeaveBalance: 1, sickLeaveBalance: 30, personalLeaveBalance: 3 },
      { ...base, employeeCode: 'UAT-TIME', fullName: 'ทดสอบ นำเข้าเวลา', role: 'NURSE', primaryWardId: med1, annualLeaveBalance: 10, sickLeaveBalance: 30, personalLeaveBalance: 3 },
    ],
  });

  let med1Roster: Shift[] = [];
  let med1ScheduleId = '';
  for (const [index, plan] of NEXT_MONTH_PLAN.entries()) {
    const wardId = wardOf(plan.prefix);
    if (await tx.schedule.findUnique({ where: { wardId_month_year: { wardId, month, year } } })) {
      throw new Error(`${plan.prefix} มีตารางเวรเดือน ${month}/${year} อยู่แล้ว ใช้ฐานข้อมูลใหม่ หรือรันก่อนสร้างตารางเดือนนั้นเอง`);
    }
    const people = (
      await tx.user.findMany({
        where: { primaryWardId: wardId, status: 'ACTIVE', employeeCode: { startsWith: `${plan.prefix}-` } },
        orderBy: { employeeCode: 'asc' },
      })
    ).map((u) => ({ id: u.id, code: u.employeeCode, level: u.positionLevel }) as Person);
    let roster = fullRoster(people, dates, plan.prefix, 900 + index * 100);
    // คนที่ลงเวรดึกคืนสุดท้ายของเดือนก่อน ขึ้นเวรเช้าวันที่ 1 ไม่ได้
    const eve = dateFromKey(keyOf(first.getTime() - DAY));
    const tired = new Set((await tx.scheduleAssignment.findMany({ where: { date: eve, shiftType: { code: 'NIGHT' }, user: { primaryWardId: wardId } } })).map((a) => a.userId));
    roster = roster.filter((s) => !(s.date === dates[0] && s.code === 'MORNING' && tired.has(s.userId)));
    if (plan.status === 'DRAFT') roster = breakRules(roster, people[2].id, monthKey);
    const schedule = await tx.schedule.create({
      data: {
        hospitalId,
        wardId,
        month,
        year,
        status: plan.status,
        publishedAt: plan.status === 'PUBLISHED' ? new Date() : null,
        assignments: { createMany: { data: roster.map((r) => ({ userId: r.userId, shiftTypeId: shiftId.get(r.code)!, date: dateFromKey(r.date) })) } },
      },
    });
    if (plan.prefix === 'MED1') {
      med1Roster = roster;
      med1ScheduleId = schedule.id;
    }
  }

  const staff = await tx.user.findMany({ where: { primaryWardId: med1, status: 'ACTIVE', employeeCode: { startsWith: 'MED1-' } }, orderBy: { employeeCode: 'asc' } });
  const byCode = new Map(staff.map((u) => [u.employeeCode, u]));
  const head = byCode.get('MED1-01')!;
  const nurse = byCode.get('MED1-02')!;
  const surgeryNurse = await tx.user.findUniqueOrThrow({ where: { employeeCode: 'SURG-02' } });

  // ผู้ลงนามในรายงานตารางเวร (ชื่อสมมติ)
  const expert = 'พยาบาลวิชาชีพชำนาญการพิเศษ';
  await tx.hospital.update({
    where: { id: hospitalId },
    data: {
      reportSigners: [
        {},
        {},
        { name: 'นางสาวตัวอย่าง หัวหน้าพยาบาล', title: expert, position: 'รักษาการในตำแหน่งหัวหน้าพยาบาล' },
        { name: 'นางสาวตัวอย่าง การเงิน', position: 'เจ้าพนักงานการเงินและบัญชีปฏิบัติงาน' },
      ],
    },
  });
  await tx.ward.update({
    where: { id: med1 },
    data: {
      reportSigners: [
        { name: 'นางสาวสมหญิง ใจดี', title: expert, position: 'หัวหน้าหอผู้ป่วยอายุรกรรม 1' },
        { name: 'นางสาวตัวอย่าง หัวหน้ากลุ่มงาน', title: expert, position: 'หัวหน้ากลุ่มงานการพยาบาลผู้ป่วยอายุรกรรม' },
      ],
    },
  });

  // เวร OT: เดือนถัดไปครบ 3 ประเภทเวรให้เห็นตัวอักษรสีแดง และเดือนก่อน 1 เวรให้เห็นผลคำนวณ
  const overtimeNurse = byCode.get('MED1-10')!;
  for (const code of ['MORNING', 'AFTERNOON', 'NIGHT']) {
    const target = med1Roster.find((s) => s.userId === overtimeNurse.id && s.code === code);
    if (target) {
      await tx.scheduleAssignment.updateMany({ where: { userId: overtimeNurse.id, date: dateFromKey(target.date) }, data: { isOvertime: true } });
    }
  }
  // วันที่ขึ้น 2 เวร: เวรเช้าตามปกติ ต่อเวรบ่ายเป็น OT
  const long = med1Roster.filter((s) => s.userId === overtimeNurse.id && s.code === 'MORNING' && Number(s.date.slice(8)) >= 15)[0];
  if (long) {
    await tx.scheduleAssignment.create({
      data: { scheduleId: med1ScheduleId, userId: overtimeNurse.id, shiftTypeId: shiftId.get('AFTERNOON')!, date: dateFromKey(long.date), isOvertime: true, isManualOverride: true },
    });
  }
  await tickPastOvertime(tx, hospitalId, month, year, overtimeNurse.id);
  const lastMonth = new Date(Date.UTC(Number(todayKey.slice(0, 4)), Number(todayKey.slice(5, 7)) - 2, 1));
  const worked = await tx.scheduleAssignment.findFirstOrThrow({
    where: { userId: overtimeNurse.id, shiftType: { code: 'AFTERNOON' }, schedule: { year: lastMonth.getUTCFullYear(), month: lastMonth.getUTCMonth() + 1 } },
    orderBy: { date: 'asc' },
  });
  await tx.scheduleAssignment.update({ where: { id: worked.id }, data: { isOvertime: true } });

  // คำขอลา -------------------------------------------------------------------
  const leave = (userId: string, leaveType: LeaveType, from: Date, to: Date, reason: string, status: LeaveStatus, extra: Partial<Prisma.LeaveRequestUncheckedCreateInput> = {}) =>
    tx.leaveRequest.create({
      data: { userId, leaveType, startDate: from, endDate: to, reason, status, ...(status === 'APPROVED' || status === 'REJECTED' ? { decidedById: head.id, decidedAt: new Date() } : {}), ...extra },
    });
  const past = (days: number) => dateFromKey(keyOf(Date.parse(todayKey) - days * DAY));
  await leave(nurse.id, 'SICK', past(40), past(39), 'ไข้หวัด', 'APPROVED');
  await leave(nurse.id, 'PERSONAL', past(20), past(20), 'ธุระส่วนตัว', 'REJECTED', { rejectionReason: 'วันนั้นกำลังคนไม่พอ' });
  await leave(nurse.id, 'VACATION', past(10), past(9), 'ท่องเที่ยว', 'CANCELLED');
  const vacationer = byCode.get('MED1-03')!;
  const emergency = byCode.get('MED1-04')!;
  const shiftOf = (userId: string, fromDay: number) => med1Roster.find((s) => s.userId === userId && s.date >= dates[fromDay - 1])!;
  const vacationDay = Number(shiftOf(vacationer.id, 15).date.slice(8));
  const vacation = await leave(vacationer.id, 'VACATION', on(vacationDay), on(vacationDay), 'พาครอบครัวไปต่างจังหวัด', 'PENDING');
  const emergencyDay = Number(shiftOf(emergency.id, 18).date.slice(8));
  const urgent = await leave(emergency.id, 'EMERGENCY', on(emergencyDay), on(emergencyDay), 'บิดาเข้าโรงพยาบาลกะทันหัน', 'PENDING', { isEmergency: true });
  await leave(surgeryNurse.id, 'VACATION', on(22), on(23), 'ลาพักผ่อน (ใช้ทดสอบว่าหอ MED1 มองไม่เห็น)', 'PENDING');

  // แลกเวร -------------------------------------------------------------------
  const rows = await tx.scheduleAssignment.findMany({ where: { scheduleId: med1ScheduleId }, select: { id: true, userId: true, date: true } });
  const assignmentId = new Map(rows.map((r) => [`${r.userId}_${r.date.toISOString().slice(0, 10)}`, r.id]));
  const idOf = (s: Shift) => assignmentId.get(`${s.userId}_${s.date}`)!;
  const peers = staff.filter((u) => u.positionLevel === nurse.positionLevel && ![nurse.id, head.id, vacationer.id, emergency.id].includes(u.id));
  const used = new Set<Shift>();
  // เวรช่วงวันที่ลาถูกกันไว้ ไม่เช่นนั้นการอนุมัติลาจะกระทบคำขอแลกเวร
  const pool = med1Roster.filter((s) => Number(s.date.slice(8)) >= 3 && Number(s.date.slice(8)) <= 14);
  const swap = async (requesterFirst: boolean, status: SwapStatus, extra: Partial<Prisma.ShiftSwapRequestUncheckedCreateInput> = {}) => {
    const [mine, theirs] = findSwap(med1Roster, pool, nurse.id, peers.map((p) => p.id), used);
    const [from, to] = requesterFirst ? [mine, theirs] : [theirs, mine];
    const request = await tx.shiftSwapRequest.create({
      data: {
        requesterId: from.userId,
        counterpartyId: to.userId,
        requesterAssignmentId: idOf(from),
        counterpartyAssignmentId: idOf(to),
        status,
        constraintCheckResult: { is_valid: true, violations: [] },
        ...extra,
      },
    });
    return { request, requester: staff.find((u) => u.id === from.userId)! };
  };
  const incoming = await swap(false, 'PENDING_COUNTERPARTY');
  const waiting = await swap(true, 'PENDING_ADMIN_APPROVAL');
  await swap(true, 'REJECTED', { rejectionReason: 'ติดธุระวันนั้น', decidedAt: new Date() });
  await swap(true, 'CANCELLED');

  // แจ้งเตือน -----------------------------------------------------------------
  const note = (userId: string, category: string, title: string, body: string, entity?: [string, string], isRead = false) => ({
    userId,
    channel: 'IN_APP' as const,
    category,
    title,
    body,
    isRead,
    deliveryStatus: 'SENT',
    relatedEntityType: entity?.[0],
    relatedEntityId: entity?.[1],
  });
  const wardAdmin = await tx.user.findUniqueOrThrow({ where: { employeeCode: 'UAT-ADMIN' } });
  await tx.notification.createMany({
    data: [head, wardAdmin].flatMap((u) => [
      note(u.id, 'LEAVE_REQUEST', 'คำขอลาฉุกเฉิน — ต้องตอบกลับโดยเร็ว', `${emergency.fullName} ยื่นคำขอลา (ฉุกเฉิน ตอบภายใน 15 นาทีตามนโยบาย)`, ['LeaveRequest', urgent.id]),
      note(u.id, 'LEAVE_REQUEST', 'คำขอลาใหม่รออนุมัติ', `${vacationer.fullName} ยื่นคำขอลา`, ['LeaveRequest', vacation.id]),
      note(u.id, 'SWAP_REQUEST', 'คำขอแลกเวรรออนุมัติ', `${nurse.fullName} แลกเวรกับเพื่อนร่วมงาน อีกฝ่ายตอบรับแล้ว`, ['ShiftSwapRequest', waiting.request.id]),
    ]),
  });
  await tx.notification.createMany({
    data: [
      note(nurse.id, 'SWAP_REQUEST', 'มีคนขอแลกเวรกับคุณ', `${incoming.requester.fullName} เสนอแลกเวรกับคุณ`, ['ShiftSwapRequest', incoming.request.id]),
      note(nurse.id, 'LEAVE_DECISION', 'คำขอลาไม่ได้รับอนุมัติ', 'เหตุผล: วันนั้นกำลังคนไม่พอ', undefined, true),
    ],
  });

  return { month, year, vacationDay, emergencyDay, incoming: incoming.requester.employeeCode };
}

/** เดือนที่ผ่านมา: ติ๊ก OT ทุกเวรที่ 6 ของแต่ละคน เฉพาะเวรที่มีเวลาเข้าออกครบ ให้รายงาน OT ตรงกับตารางทุกช่อง */
async function tickPastOvertime(tx: Prisma.TransactionClient, hospitalId: string, month: number, year: number, except: string) {
  const people = await tx.user.findMany({
    where: { hospitalId, scheduleAssignments: { some: {} } },
    select: {
      id: true,
      scheduleAssignments: { where: { schedule: { status: 'PUBLISHED', NOT: { month, year } } }, include: { shiftType: true }, orderBy: { date: 'asc' } },
      timeAttendanceRecords: { where: { excludedFromCalc: false, clockIn: { not: null }, clockOut: { not: null } } },
    },
  });
  const HOUR = 3_600_000;
  const ids: string[] = [];
  for (const p of people) {
    if (p.id === except) continue;
    const worked = p.scheduleAssignments.filter((a) => {
      const { start, end } = shiftWindow({ ...a.shiftType, wardId: null, date: dateKeyOf(a.date), shiftCode: '', shiftName: '', multiplier: 1 }, 'Asia/Bangkok', true);
      return p.timeAttendanceRecords.some((r) => Math.abs(+r.clockIn! - +start) < HOUR && +r.clockOut! >= +end - HOUR / 2);
    });
    ids.push(...worked.filter((_, i) => i % 6 === 2).map((a) => a.id));
  }
  await tx.scheduleAssignment.updateMany({ where: { id: { in: ids } }, data: { isOvertime: true } });
}

async function main() {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_DATA !== 'true') {
    throw new Error('ไม่เขียนข้อมูลจำลองลงระบบจริง ถ้าเป็นระบบทดลองให้ตั้ง ALLOW_DEMO_DATA=true');
  }
  const prisma = new PrismaClient();
  try {
    if (await prisma.user.findUnique({ where: { employeeCode: 'UAT-ADMIN' } })) {
      console.log('มีข้อมูล UAT อยู่แล้ว ไม่ได้สร้างเพิ่ม');
      return;
    }
    if (!(await prisma.user.findUnique({ where: { employeeCode: 'MED1-X1' } }))) throw new Error('กรุณารัน seed-demo ก่อน');
    const todayKey = process.env.DEMO_TODAY ?? zonedDateKey(new Date(), 'Asia/Bangkok');
    const r = await prisma.$transaction((tx) => build(tx, todayKey), { timeout: 120_000, maxWait: 10_000 });
    console.log(`สร้างข้อมูล UAT เสร็จ ตารางเวรเดือน ${r.month}/${r.year + 543}`);
    console.log(`- ลาพักผ่อนรออนุมัติ: MED1-03 วันที่ ${r.vacationDay}   ลาฉุกเฉินรออนุมัติ: MED1-04 วันที่ ${r.emergencyDay}`);
    console.log(`- แลกเวรรอ MED1-02 ตอบรับ (ผู้ขอ ${r.incoming}) และอีกคำขอรอ MED1-01 อนุมัติ`);
    console.log('- บัญชีเพิ่ม: UAT-SUPER, UAT-ADMIN, UAT-NEW, UAT-LEAVE, UAT-TIME');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('สร้างข้อมูล UAT ไม่สำเร็จ:', err);
  process.exit(1);
});
