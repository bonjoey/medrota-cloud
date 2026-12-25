import type { PrismaService } from '../../prisma/prisma.service';

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

/** services/ai ไม่รู้จักชื่อคน ข้อความที่ส่งกลับจึงอ้างด้วย id แทนที่เป็นชื่อก่อนแสดงให้ผู้ใช้ */
export async function withStaffNames(prisma: PrismaService, hospitalId: string, texts: string[]): Promise<string[]> {
  const ids = [...new Set(texts.flatMap((t) => t.match(UUID) ?? []))];
  if (ids.length === 0) return texts;
  const users = await prisma.user.findMany({ where: { id: { in: ids }, hospitalId }, select: { id: true, fullName: true } });
  const names = new Map(users.map((u) => [u.id, u.fullName]));
  return texts.map((t) => t.replace(UUID, (id) => names.get(id) ?? id));
}

export async function nameViolations<T extends { violations: Array<{ message: string }> }>(prisma: PrismaService, hospitalId: string, result: T): Promise<T> {
  const messages = await withStaffNames(prisma, hospitalId, result.violations.map((v) => v.message));
  return { ...result, violations: result.violations.map((v, i) => ({ ...v, message: messages[i] })) };
}
