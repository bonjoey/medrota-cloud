import type { PrismaService } from '../../prisma/prisma.service';
import { thaiDay } from './zoned-time.util';

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/g;

/** services/ai รู้จักแค่ id รหัสเวร และวันที่แบบ ISO แปลงเป็นชื่อคน ชื่อเวร และวันที่ไทยก่อนแสดงให้ผู้ใช้ */
export async function readableMessages(prisma: PrismaService, hospitalId: string, texts: string[]): Promise<string[]> {
  if (texts.length === 0) return texts;
  const ids = [...new Set(texts.flatMap((t) => t.match(UUID) ?? []))];
  const [users, shiftTypes] = await Promise.all([
    ids.length > 0 ? prisma.user.findMany({ where: { id: { in: ids }, hospitalId }, select: { id: true, fullName: true } }) : [],
    prisma.shiftType.findMany({ where: { hospitalId }, select: { code: true, name: true } }),
  ]);
  const names = new Map(users.map((u) => [u.id, u.fullName]));
  const shifts = new Map(shiftTypes.map((s) => [s.code, s.name]));
  return texts.map((t) =>
    t
      .replace(UUID, (id) => names.get(id) ?? id)
      .replace(/เวร ([^\s:]+)/g, (all, code: string) => shifts.get(code) ?? all)
      .replace(ISO_DATE, (d) => thaiDay(d)),
  );
}

type Finding = { message: string };
export async function nameViolations<T extends { violations: Finding[]; warnings?: Finding[] }>(prisma: PrismaService, hospitalId: string, result: T): Promise<T> {
  const warnings = result.warnings ?? [];
  const all = [...result.violations, ...warnings];
  const messages = await readableMessages(prisma, hospitalId, all.map((v) => v.message));
  const named = all.map((v, i) => ({ ...v, message: messages[i] }));
  return { ...result, violations: named.slice(0, result.violations.length), warnings: named.slice(result.violations.length) };
}
