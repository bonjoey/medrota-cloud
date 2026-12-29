/**
 * ตั้งรหัสผ่านใหม่ให้บัญชีของชุดข้อมูลจำลอง กรณีลืมรหัสที่ตั้งไว้ตอน seed
 * รันจาก GitHub Actions: Deploy database > ข้อมูลเริ่มต้น = reset-passwords
 *
 * ทำงานเฉพาะฐานข้อมูลจำลองเท่านั้น (มีโรงพยาบาลเดียว ชื่อตรงกับ SEED_HOSPITAL_NAME และมีบัญชี UAT-ADMIN)
 */
import { PrismaClient } from '@prisma/client';
import * as crypto from 'crypto';

const prisma = new PrismaClient();

function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(plain, salt, 64).toString('hex')}`;
}

function requirePassword(name: string): string {
  const value = process.env[name] ?? '';
  if (value.length < 12 || !/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    throw new Error(`${name} ต้องมีอย่างน้อย 12 ตัวอักษร และมีทั้งตัวอักษรกับตัวเลข`);
  }
  return value;
}

async function main() {
  const adminPassword = requirePassword('SEED_SUPERADMIN_PASSWORD');
  const staffPassword = requirePassword('SEED_TEST_NURSE_PASSWORD');
  if (adminPassword === staffPassword) throw new Error('รหัสผู้ดูแลกับรหัสบัญชีทดสอบต้องไม่ซ้ำกัน');
  const adminCode = process.env.SEED_SUPERADMIN_EMPLOYEE_CODE ?? 'SA0001';
  const hospitalName = process.env.SEED_HOSPITAL_NAME ?? 'โรงพยาบาลตัวอย่าง (Demo Hospital)';

  const hospitals = await prisma.hospital.findMany({ select: { id: true, name: true } });
  const marker = await prisma.user.findUnique({ where: { employeeCode: 'UAT-ADMIN' }, select: { hospitalId: true } });
  if (hospitals.length !== 1 || hospitals[0].name !== hospitalName || marker?.hospitalId !== hospitals[0].id) {
    throw new Error('ฐานข้อมูลนี้ไม่ใช่ชุดข้อมูลจำลอง จึงไม่ตั้งรหัสใหม่ให้');
  }

  const hospitalId = hospitals[0].id;
  const unlock = { failedLoginAttempts: 0, lockedUntil: null, passwordUpdatedAt: new Date() };
  const [admin, staff] = await prisma.$transaction([
    prisma.user.updateMany({
      where: { hospitalId, employeeCode: adminCode },
      data: { ...unlock, passwordHash: hashPassword(adminPassword), mustChangePassword: true },
    }),
    prisma.user.updateMany({
      where: { hospitalId, employeeCode: { not: adminCode } },
      data: { ...unlock, passwordHash: hashPassword(staffPassword) },
    }),
    // ออกจากระบบทุกเครื่องที่เข้าด้วยรหัสเดิม
    prisma.refreshToken.updateMany({ where: { revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);
  console.log(`ตั้งรหัสใหม่แล้ว: ผู้ดูแล ${admin.count} บัญชี บัญชีทดสอบ ${staff.count} บัญชี`);
}

main()
  .catch((err) => {
    console.error('ตั้งรหัสใหม่ไม่สำเร็จ:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
