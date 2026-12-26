import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { FatigueService } from '../fatigue/fatigue.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { dateFromKey, monthRange, monthsBetween, toMinutes, zonedDateKey, zonedToUtc } from '../common/utils/zoned-time.util';
import {
  ParsedAttendance,
  ParseResult,
  parseAttendanceFile,
  qualityFlag,
  RowError,
} from './attendance-file.parser';
import { decodeFileName, TableFileError } from '../common/utils/table-file.util';
import { AttendanceQueryDto, CorrectAttendanceDto, CreateAttendanceDto } from './dto/attendance.dto';

export interface UploadedAttendanceFile {
  originalname: string;
  buffer: Buffer;
}

const MAX_STORED_ERRORS = 200;
const EXCLUDED = 'EXCLUDED_BY_ADMIN';

const sourceKeyOf = (clockIn: Date | null, clockOut: Date | null) =>
  `${clockIn?.toISOString() ?? ''}|${clockOut?.toISOString() ?? ''}`;

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === 'P2002';

/** INT-01 / RK-03 / BP-04 ขั้นที่ 1-2: นำเข้าไฟล์ลงเวลาและจัดการรายการที่ข้อมูลไม่สมบูรณ์ */
@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly fatigue: FatigueService,
  ) {}

  private async timeZoneOf(hospitalId: string): Promise<string> {
    const hospital = await this.prisma.hospital.findUniqueOrThrow({
      where: { id: hospitalId },
      select: { timezone: true },
    });
    return hospital.timezone;
  }

  private async closedMonths(hospitalId: string): Promise<Set<string>> {
    const periods = await this.prisma.overtimePeriod.findMany({
      where: { hospitalId, status: 'CLOSED' },
      select: { month: true, year: true },
    });
    return new Set(periods.map((p) => `${p.year}-${String(p.month).padStart(2, '0')}`));
  }

  private async assertOpen(hospitalId: string, workDates: string[]) {
    const closed = await this.closedMonths(hospitalId);
    if (workDates.some((d) => closed.has(d.slice(0, 7)))) {
      throw new BadRequestException('รอบเดือนนี้ปิดแล้ว แก้เวลาย้อนหลังไม่ได้ ให้ใช้รายการปรับปรุงในรอบถัดไป');
    }
  }

  /** dryRun = ตรวจไฟล์และบอกผลล่วงหน้า ไม่บันทึกอะไรเลย */
  async importFile(file: UploadedAttendanceFile, dryRun: boolean, actor: CurrentUserPayload) {
    const timeZone = await this.timeZoneOf(actor.hospitalId);
    const fileName = decodeFileName(file.originalname);

    let parsed: ParseResult;
    try {
      parsed = await parseAttendanceFile(fileName, file.buffer, timeZone);
    } catch (err) {
      if (err instanceof TableFileError) throw new BadRequestException(err.message);
      throw err;
    }

    const plan = await this.planImport(parsed, actor.hospitalId);
    const summary = {
      fileName,
      totalRows: parsed.totalRows,
      createdRows: plan.creates.length,
      updatedRows: plan.updates.length,
      duplicateRows: plan.duplicates,
      flaggedRows: [...plan.creates, ...plan.updates].filter((r) => r.flag).length,
      errorRows: plan.errors.length,
      errors: plan.errors.slice(0, MAX_STORED_ERRORS),
    };
    if (dryRun) return { ...summary, id: null, dryRun: true };

    try {
      const saved = await this.prisma.$transaction(
        async (tx) => {
          const batch = await tx.attendanceImport.create({
            data: {
              ...summary,
              errors: summary.errors as unknown as Prisma.InputJsonValue,
              hospitalId: actor.hospitalId,
              importedById: actor.userId,
            },
          });
          await tx.timeAttendanceRecord.createMany({
            data: plan.creates.map((r) => ({ ...this.toRow(r), userId: r.userId, importId: batch.id })),
          });
          for (const r of plan.updates) {
            await tx.timeAttendanceRecord.update({
              where: { id: r.existingId },
              data: { ...this.toRow(r), importId: batch.id },
            });
          }
          return batch;
        },
        { timeout: 60_000 },
      );
      await this.audit(actor, 'IMPORT', 'AttendanceImport', saved.id, undefined, { ...summary, errors: undefined });
      const dates = [...plan.creates, ...plan.updates].map((r) => r.workDate).sort();
      if (dates.length > 0) {
        // BP-05: ได้เวลาจริงแล้ว คำนวณความเหนื่อยล้าใหม่แทนค่าประมาณจากแผน
        await this.fatigue.calculateQuietly(monthsBetween(dates[0], dates[dates.length - 1]), actor.hospitalId);
      }
      return { ...summary, id: saved.id, dryRun: false };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('มีการนำเข้าไฟล์อื่นพร้อมกัน ไม่มีข้อมูลถูกบันทึก กรุณาลองใหม่');
      }
      throw err;
    }
  }

  private toRow(r: ParsedAttendance) {
    return {
      workDate: dateFromKey(r.workDate),
      clockIn: r.clockIn,
      clockOut: r.clockOut,
      sourceKey: sourceKeyOf(r.clockIn, r.clockOut),
      importMethod: 'FILE_IMPORT' as const,
      dataQualityFlag: r.flag,
      excludedFromCalc: r.flag !== null,
    };
  }

  private async planImport(parsed: ParseResult, hospitalId: string) {
    const errors: RowError[] = [...parsed.errors];
    const creates: Array<ParsedAttendance & { userId: string }> = [];
    const updates: Array<ParsedAttendance & { existingId: string }> = [];
    let duplicates = 0;
    if (parsed.records.length === 0) return { creates, updates, duplicates, errors };

    const users = await this.prisma.user.findMany({
      where: { hospitalId, employeeCode: { in: [...new Set(parsed.records.map((r) => r.employeeCode))] } },
      select: { id: true, employeeCode: true },
    });
    const userIdByCode = new Map(users.map((u) => [u.employeeCode, u.id]));
    const closed = await this.closedMonths(hospitalId);

    const dates = parsed.records.map((r) => r.workDate).sort();
    const from = dateFromKey(dates[0]);
    const to = dateFromKey(dates[dates.length - 1]);
    from.setUTCDate(from.getUTCDate() - 2);
    to.setUTCDate(to.getUTCDate() + 2);

    type Known = {
      id: string | null;
      clockIn: Date | null;
      clockOut: Date | null;
      sourceKey: string | null;
      touched: boolean;
      pending?: ParsedAttendance & { userId: string };
    };
    const knownByUser = new Map<string, Known[]>();
    const existing = await this.prisma.timeAttendanceRecord.findMany({
      where: { userId: { in: users.map((u) => u.id) }, workDate: { gte: from, lte: to } },
    });
    for (const e of existing) {
      const list = knownByUser.get(e.userId) ?? [];
      list.push({
        id: e.id,
        clockIn: e.clockIn,
        clockOut: e.clockOut,
        sourceKey: e.sourceKey,
        touched: e.correctedById !== null,
      });
      knownByUser.set(e.userId, list);
    }

    const same = (a: Date | null, b: Date | null) => a !== null && b !== null && a.getTime() === b.getTime();
    for (const r of parsed.records) {
      const userId = userIdByCode.get(r.employeeCode);
      if (!userId) {
        errors.push({ row: r.row, employeeCode: r.employeeCode, message: 'ไม่พบรหัสพนักงานนี้ในระบบ' });
        continue;
      }
      if (closed.has(r.workDate.slice(0, 7))) {
        errors.push({ row: r.row, employeeCode: r.employeeCode, message: `รอบเดือนของวันที่ ${r.workDate} ปิดแล้ว` });
        continue;
      }
      const list = knownByUser.get(userId) ?? [];
      knownByUser.set(userId, list);
      const key = sourceKeyOf(r.clockIn, r.clockOut);
      if (list.some((k) => k.sourceKey === key || (same(k.clockIn, r.clockIn) && same(k.clockOut, r.clockOut)))) {
        duplicates += 1;
        continue;
      }
      const sibling = list.find((k) => same(k.clockIn, r.clockIn) || (!k.clockIn && same(k.clockOut, r.clockOut)));
      if (sibling) {
        const incomingIsPartial = !r.clockIn || !r.clockOut;
        const storedIsPartial = !sibling.clockIn || !sibling.clockOut;
        if (incomingIsPartial || sibling.touched) {
          duplicates += 1; // ของเดิมครบกว่า หรือ Admin ตัดสินไปแล้ว
        } else if (storedIsPartial) {
          // ไฟล์รอบใหม่มีเวลาที่เคยขาด เติมลงรายการเดิม
          if (sibling.pending) Object.assign(sibling.pending, r);
          else updates.push({ ...r, existingId: sibling.id! });
          Object.assign(sibling, { clockIn: r.clockIn, clockOut: r.clockOut, sourceKey: key });
        } else {
          errors.push({
            row: r.row,
            employeeCode: r.employeeCode,
            message: 'เวลาเข้าเดียวกันแต่เวลาออกไม่ตรงกับที่มีอยู่ ระบบคงค่าเดิมไว้',
          });
        }
        continue;
      }
      const pending = { ...r, userId };
      creates.push(pending);
      list.push({ id: null, clockIn: r.clockIn, clockOut: r.clockOut, sourceKey: key, touched: false, pending });
    }
    errors.sort((a, b) => a.row - b.row);
    return { creates, updates, duplicates, errors };
  }

  listImports(actor: CurrentUserPayload) {
    return this.prisma.attendanceImport.findMany({
      where: { hospitalId: actor.hospitalId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }

  findRecords(query: AttendanceQueryDto, actor: CurrentUserPayload) {
    const range = monthRange(query.year, query.month);
    return this.prisma.timeAttendanceRecord.findMany({
      where: {
        workDate: { gte: dateFromKey(range.first), lt: dateFromKey(range.next) },
        user: {
          hospitalId: actor.hospitalId,
          ...(actor.role === 'HEAD_NURSE' ? { primaryWardId: actor.wardId ?? '' } : {}),
        },
        ...(query.issuesOnly ? { dataQualityFlag: { not: null, notIn: [EXCLUDED] } } : {}),
      },
      include: {
        user: { select: { id: true, fullName: true, employeeCode: true, primaryWard: { select: { name: true } } } },
      },
      orderBy: [{ workDate: 'asc' }, { user: { employeeCode: 'asc' } }],
    });
  }

  private assertCanEditFor(user: { id: string; primaryWardId: string | null }, actor: CurrentUserPayload) {
    if (user.id === actor.userId) throw new ForbiddenException('แก้เวลาลงงานของตนเองไม่ได้ ต้องให้ผู้อื่นเป็นผู้แก้');
    if (actor.role === 'HEAD_NURSE' && user.primaryWardId !== actor.wardId) {
      throw new ForbiddenException('ไม่มีสิทธิ์แก้ข้อมูลของหอผู้ป่วยอื่น');
    }
  }

  private async findOwnedRecord(id: string, actor: CurrentUserPayload) {
    const record = await this.prisma.timeAttendanceRecord.findFirst({
      where: { id, user: { hospitalId: actor.hospitalId } },
      include: { user: { select: { id: true, primaryWardId: true } } },
    });
    if (!record) throw new NotFoundException('ไม่พบรายการลงเวลา');
    this.assertCanEditFor(record.user, actor);
    const { user: _user, ...plain } = record;
    return plain;
  }

  private parseTimes(dto: CorrectAttendanceDto, timeZone: string) {
    const toUtc = (wall: string) => {
      const [day, time] = wall.split('T');
      if (Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || dateFromKey(day).toISOString().slice(0, 10) !== day) {
        throw new BadRequestException('วันที่ไม่ถูกต้อง');
      }
      return zonedToUtc(day, toMinutes(time), timeZone);
    };
    const clockIn = toUtc(dto.clockIn);
    const clockOut = toUtc(dto.clockOut);
    if (qualityFlag(clockIn, clockOut)) {
      throw new BadRequestException('เวลาออกต้องหลังเวลาเข้า และห่างกันไม่เกิน 20 ชั่วโมง');
    }
    return { clockIn, clockOut, workDate: zonedDateKey(clockIn, timeZone) };
  }

  async correct(id: string, dto: CorrectAttendanceDto, actor: CurrentUserPayload) {
    const before = await this.findOwnedRecord(id, actor);
    const times = this.parseTimes(dto, await this.timeZoneOf(actor.hospitalId));
    await this.assertOpen(actor.hospitalId, [before.workDate.toISOString().slice(0, 10), times.workDate]);
    const after = await this.guardDuplicate(() =>
      this.prisma.timeAttendanceRecord.update({
        where: { id },
        data: {
          clockIn: times.clockIn,
          clockOut: times.clockOut,
          workDate: dateFromKey(times.workDate),
          dataQualityFlag: null,
          excludedFromCalc: false,
          correctionReason: dto.reason,
          correctedById: actor.userId,
        },
      }),
    );
    await this.audit(actor, 'UPDATE', 'TimeAttendanceRecord', id, before, after);
    return after;
  }

  async exclude(id: string, reason: string, actor: CurrentUserPayload) {
    const before = await this.findOwnedRecord(id, actor);
    await this.assertOpen(actor.hospitalId, [before.workDate.toISOString().slice(0, 10)]);
    const after = await this.prisma.timeAttendanceRecord.update({
      where: { id },
      data: {
        dataQualityFlag: EXCLUDED,
        excludedFromCalc: true,
        correctionReason: reason,
        correctedById: actor.userId,
      },
    });
    await this.audit(actor, 'EXCLUDE', 'TimeAttendanceRecord', id, before, after);
    return after;
  }

  async createManual(dto: CreateAttendanceDto, actor: CurrentUserPayload) {
    const user = await this.prisma.user.findFirst({
      where: { id: dto.userId, hospitalId: actor.hospitalId },
      select: { id: true, primaryWardId: true },
    });
    if (!user) throw new NotFoundException('ไม่พบบุคลากร');
    this.assertCanEditFor(user, actor);
    const times = this.parseTimes(dto, await this.timeZoneOf(actor.hospitalId));
    await this.assertOpen(actor.hospitalId, [times.workDate]);
    const record = await this.guardDuplicate(() =>
      this.prisma.timeAttendanceRecord.create({
        data: {
          userId: user.id,
          clockIn: times.clockIn,
          clockOut: times.clockOut,
          workDate: dateFromKey(times.workDate),
          importMethod: 'MANUAL',
          correctionReason: dto.reason,
          correctedById: actor.userId,
        },
      }),
    );
    await this.audit(actor, 'CREATE', 'TimeAttendanceRecord', record.id, undefined, record);
    return record;
  }

  private async guardDuplicate<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('มีรายการที่เวลาเข้าเดียวกันของบุคลากรคนนี้อยู่แล้ว');
      throw err;
    }
  }

  private audit(
    actor: CurrentUserPayload,
    action: string,
    entityType: string,
    entityId: string,
    beforeJson?: unknown,
    afterJson?: unknown,
  ) {
    return this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action,
      entityType,
      entityId,
      beforeJson,
      afterJson,
    });
  }
}
