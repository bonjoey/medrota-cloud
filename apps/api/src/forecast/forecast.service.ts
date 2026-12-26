import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { NursingLevel } from '../common/utils/position-level.util';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AiServiceClient, RequiredByShift } from '../ai-service/ai-service.client';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { assertWardScope } from '../common/utils/scheduling-rules.util';
import { computeShiftHours } from '../common/utils/shift-time.util';
import { decodeFileName, TableFileError } from '../common/utils/table-file.util';
import { dateFromKey, dateKeyOf, shiftDateKey } from '../common/utils/zoned-time.util';
import { CensusRow, parseCensusFile } from './census-file.parser';
import { UpsertStandardDto } from './dto/forecast.dto';

const HORIZON_DAYS = 60;
const HISTORY_ON_CHART = 90;
const LEVELS: NursingLevel[] = ['RN', 'PN', 'NA'];
const round1 = (n: number) => Math.round(n * 10) / 10;

/** INT-06, FR-AI02, FR-R05: ข้อมูลผู้ป่วย เกณฑ์อัตรากำลัง และการคาดการณ์กำลังคน */
@Injectable()
export class ForecastService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly ai: AiServiceClient,
  ) {}

  private async ward(id: string, actor: CurrentUserPayload) {
    const ward = await this.prisma.ward.findFirst({ where: { id, hospitalId: actor.hospitalId } });
    if (!ward) throw new NotFoundException('ไม่พบหอผู้ป่วย');
    assertWardScope(id, actor);
    return ward;
  }

  // ---------------------------------------------------------------- INT-06

  async importCensus(file: { originalname: string; buffer: Buffer }, dryRun: boolean, actor: CurrentUserPayload) {
    const fileName = decodeFileName(file.originalname);
    let parsed: Awaited<ReturnType<typeof parseCensusFile>>;
    try {
      parsed = await parseCensusFile(fileName, file.buffer);
    } catch (err) {
      if (err instanceof TableFileError) throw new BadRequestException(err.message);
      throw err;
    }

    const wards = await this.prisma.ward.findMany({ where: { hospitalId: actor.hospitalId }, select: { id: true, name: true } });
    const wardIds = new Map(wards.map((w) => [w.name.trim(), w.id]));
    const existing = await this.prisma.wardCensus.findMany({
      where: {
        wardId: { in: [...new Set(parsed.records.flatMap((r) => wardIds.get(r.wardName) ?? []))] },
        date: { in: [...new Set(parsed.records.map((r) => r.date))].map(dateFromKey) },
      },
    });
    const known = new Map(existing.map((e) => [`${e.wardId}|${dateKeyOf(e.date)}`, e]));

    const errors = [...parsed.errors];
    const creates: Prisma.WardCensusCreateManyInput[] = [];
    const updates: Array<{ id: string; data: Prisma.WardCensusUpdateInput }> = [];
    let unchanged = 0;
    const toData = (r: CensusRow) => ({
      adc: r.adc,
      plannedAdmissions: r.plannedAdmissions,
      source: r.isDemo ? 'DEMO' : 'FILE_IMPORT',
    });
    for (const r of parsed.records) {
      const wardId = wardIds.get(r.wardName);
      if (!wardId) {
        errors.push({ row: r.row, wardName: r.wardName, message: 'ไม่พบชื่อหอผู้ป่วยนี้ในระบบ' });
        continue;
      }
      const old = known.get(`${wardId}|${r.date}`);
      const data = toData(r);
      if (!old) creates.push({ wardId, date: dateFromKey(r.date), ...data });
      else {
        // ช่องว่างในไฟล์ใหม่ไม่ลบค่าเดิม
        const next = {
          ...data,
          adc: data.adc ?? (old.adc === null ? null : Number(old.adc)),
          plannedAdmissions: data.plannedAdmissions ?? old.plannedAdmissions,
        };
        const same =
          next.adc === (old.adc === null ? null : Number(old.adc)) &&
          next.plannedAdmissions === old.plannedAdmissions &&
          next.source === old.source;
        if (same) unchanged += 1;
        else updates.push({ id: old.id, data: next });
      }
    }
    errors.sort((a, b) => a.row - b.row);
    const summary = {
      fileName,
      dryRun,
      totalRows: parsed.totalRows,
      createdRows: creates.length,
      updatedRows: updates.length,
      unchangedRows: unchanged,
      errorRows: errors.length,
      errors: errors.slice(0, 200),
      hasDemoData: parsed.records.some((r) => r.isDemo),
    };
    if (dryRun) return summary;

    await this.prisma.$transaction(
      async (tx) => {
        await tx.wardCensus.createMany({ data: creates });
        for (const u of updates) await tx.wardCensus.update({ where: { id: u.id }, data: u.data });
      },
      { timeout: 60_000 },
    );
    await this.audit(actor, 'IMPORT', 'WardCensus', actor.hospitalId, { ...summary, errors: undefined });
    return summary;
  }

  // ---------------------------------------------------------------- เกณฑ์อัตรากำลัง

  async standards(actor: CurrentUserPayload) {
    const wards = await this.prisma.ward.findMany({
      where: { hospitalId: actor.hospitalId, ...(actor.role === 'HEAD_NURSE' ? { id: actor.wardId ?? '' } : {}) },
      include: { staffingStandard: true },
      orderBy: { name: 'asc' },
    });
    const stats = await this.prisma.wardCensus.groupBy({
      by: ['wardId'],
      where: { wardId: { in: wards.map((w) => w.id) }, adc: { not: null } },
      _count: true,
      _min: { date: true },
      _max: { date: true },
    });
    const byWard = new Map(stats.map((s) => [s.wardId, s]));
    return wards.map((w) => ({
      wardId: w.id,
      wardName: w.name,
      wardType: w.wardType,
      standard: w.staffingStandard,
      census: {
        days: byWard.get(w.id)?._count ?? 0,
        from: byWard.get(w.id)?._min.date ?? null,
        to: byWard.get(w.id)?._max.date ?? null,
      },
    }));
  }

  async upsertStandard(wardId: string, dto: UpsertStandardDto, actor: CurrentUserPayload) {
    await this.ward(wardId, actor);
    if (dto.skillMixRn + dto.skillMixPn + dto.skillMixNa !== 100) {
      throw new BadRequestException('สัดส่วน RN, PN และ NA ต้องรวมกันได้ 100%');
    }
    const shiftTypes = await this.prisma.shiftType.findMany({ where: { hospitalId: actor.hospitalId }, select: { code: true } });
    const codes = new Set(shiftTypes.map((s) => s.code));
    const entries = Object.entries(dto.patientsPerNurse);
    if (entries.length === 0 || entries.some(([c, v]) => !codes.has(c) || typeof v !== 'number' || !(v > 0 && v <= 100))) {
      throw new BadRequestException('ผู้ป่วยต่อพยาบาลของแต่ละเวรต้องมากกว่า 0 และเป็นเวรที่มีในระบบ');
    }
    const data = { ...dto, updatedById: actor.userId };
    const saved = await this.prisma.wardStaffingStandard.upsert({
      where: { wardId },
      create: { ...data, wardId },
      update: data,
    });
    await this.audit(actor, 'UPSERT', 'WardStaffingStandard', saved.id, saved);
    return saved;
  }

  // ---------------------------------------------------------------- FR-AI02

  async run(wardId: string, actor: CurrentUserPayload) {
    const ward = await this.ward(wardId, actor);
    const [standard, census, holidays] = await Promise.all([
      this.prisma.wardStaffingStandard.findUnique({ where: { wardId } }),
      this.prisma.wardCensus.findMany({ where: { wardId }, orderBy: { date: 'asc' } }),
      this.prisma.publicHoliday.findMany({ where: { hospitalId: actor.hospitalId }, select: { date: true } }),
    ]);
    if (!standard) throw new BadRequestException(`กรุณาตั้งเกณฑ์อัตรากำลังของ ${ward.name} ก่อน`);
    const history = census.filter((c) => c.adc !== null);
    if (history.length === 0) throw new BadRequestException(`ยังไม่มีข้อมูลผู้ป่วยของ ${ward.name}`);

    const result = await this.ai.forecast({
      ward_id: wardId,
      ward_type: ward.wardType,
      horizon_days: HORIZON_DAYS,
      history: history.map((c) => ({ date: dateKeyOf(c.date), adc: Number(c.adc) })),
      planned_admissions: Object.fromEntries(
        census.filter((c) => c.plannedAdmissions !== null).map((c) => [dateKeyOf(c.date), c.plannedAdmissions as number]),
      ),
      holidays: holidays.map((h) => dateKeyOf(h.date)),
      standard: {
        patients_per_nurse: standard.patientsPerNurse as Record<string, number>,
        skill_mix: { RN: standard.skillMixRn, PN: standard.skillMixPn, NA: standard.skillMixNa },
        min_per_shift: standard.minPerShift,
        plan_level: standard.planLevel,
      },
    });
    const run = await this.prisma.forecastRun.create({
      data: {
        wardId,
        modelVersion: result.model_version,
        trainedThrough: dateFromKey(result.trained_through),
        usesDemoData: census.some((c) => c.source === 'DEMO'),
        metrics: result.metrics,
        featureImportance: result.feature_importance,
        warnings: result.warnings,
        createdById: actor.userId,
        points: { create: result.points.map((p) => ({ date: dateFromKey(p.date), p50: p.p50, p90: p.p90, required: p.required })) },
      },
    });
    await this.audit(actor, 'FORECAST', 'ForecastRun', run.id, { wardId, model: run.modelVersion, metrics: result.metrics });
    return { id: run.id, modelVersion: run.modelVersion, metrics: result.metrics };
  }

  /** FR-R05: ผลล่าสุด + ส่วนต่างกำลังคนรายเดือน + ความแม่นยำเทียบค่าจริงที่ผ่านมา */
  async latest(wardId: string, actor: CurrentUserPayload) {
    const ward = await this.ward(wardId, actor);
    const run = await this.prisma.forecastRun.findFirst({
      where: { wardId },
      orderBy: { createdAt: 'desc' },
      include: { points: { orderBy: { date: 'asc' } } },
    });
    if (!run) return { ward: { id: ward.id, name: ward.name }, run: null, history: [], gap: [], accuracy: [] };
    const from = dateFromKey(shiftDateKey(dateKeyOf(run.trainedThrough), -HISTORY_ON_CHART + 1));
    const history = await this.prisma.wardCensus.findMany({
      where: { wardId, adc: { not: null }, date: { gte: from } },
      orderBy: { date: 'asc' },
    });
    return {
      ward: { id: ward.id, name: ward.name },
      run,
      history: history.map((h) => ({ date: dateKeyOf(h.date), adc: Number(h.adc) })),
      gap: await this.gap(wardId, run.points, actor),
      accuracy: await this.accuracy(wardId),
    };
  }

  private async gap(wardId: string, points: Array<{ date: Date; required: Prisma.JsonValue }>, actor: CurrentUserPayload) {
    const [standard, shiftTypes, staff] = await Promise.all([
      this.prisma.wardStaffingStandard.findUnique({ where: { wardId } }),
      this.prisma.shiftType.findMany({ where: { hospitalId: actor.hospitalId } }),
      this.prisma.user.groupBy({ by: ['positionLevel'], where: { primaryWardId: wardId, status: 'ACTIVE' }, _count: true }),
    ]);
    const hoursOf = new Map(shiftTypes.map((s) => [s.code, computeShiftHours(s.startTime, s.endTime)]));
    const have = Object.fromEntries(LEVELS.map((l) => [l, staff.find((s) => s.positionLevel === l)?._count ?? 0]));
    const months = new Map<string, { days: number; hours: Record<string, number> }>();
    for (const p of points) {
      const key = dateKeyOf(p.date).slice(0, 7);
      const m = months.get(key) ?? { days: 0, hours: { RN: 0, PN: 0, NA: 0 } };
      months.set(key, m);
      m.days += 1;
      for (const [code, n] of Object.entries(p.required as unknown as RequiredByShift)) {
        for (const l of LEVELS) m.hours[l] += n[l] * (hoursOf.get(code) ?? 8);
      }
    }
    return [...months].map(([key, m]) => {
      const [year, month] = key.split('-').map(Number);
      const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const capacity = ((standard?.monthlyHoursPerFte ?? 176) * m.days) / daysInMonth;
      return {
        year,
        month,
        coveredDays: m.days,
        daysInMonth,
        levels: LEVELS.map((level) => {
          const needed = round1(m.hours[level] / capacity);
          return { level, needed, available: have[level], gap: round1(have[level] - needed) };
        }),
      };
    });
  }

  /** FR-AI02 ขั้นที่ 5: เทียบค่าที่เคยคาดการณ์ (ล่วงหน้าไม่เกิน 30 วัน) กับค่าจริงที่เกิดขึ้นภายหลัง */
  private async accuracy(wardId: string) {
    const rows = await this.prisma.$queryRaw<Array<{ month: string; days: bigint; mape: number; covered: number }>>`
      SELECT to_char(x.date, 'YYYY-MM') AS month, count(*) AS days,
             (avg(abs(x.adc - x.p50) / x.adc) * 100)::float8 AS mape,
             (avg(CASE WHEN x.adc <= x.p90 THEN 1 ELSE 0 END) * 100)::float8 AS covered
      FROM (
        SELECT DISTINCT ON (p.date) p.date, p.p50, p.p90, c.adc
        FROM forecast_points p
        JOIN forecast_runs r ON r.id = p."runId"
        JOIN ward_census c ON c."wardId" = r."wardId" AND c.date = p.date
        WHERE r."wardId" = ${wardId} AND c.adc > 0 AND p.date - r."trainedThrough" <= 30
        ORDER BY p.date, r."createdAt" DESC
      ) x
      GROUP BY 1 ORDER BY 1`;
    return rows.map((r) => ({ month: r.month, days: Number(r.days), mape: round1(r.mape), p90Coverage: round1(r.covered) }));
  }

  private audit(actor: CurrentUserPayload, action: string, entityType: string, entityId: string, afterJson: unknown) {
    return this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action,
      entityType,
      entityId,
      afterJson,
    });
  }
}
