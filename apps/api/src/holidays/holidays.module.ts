import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsNotEmpty, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { dateFromKey } from '../common/utils/zoned-time.util';
import { THAI_HOLIDAYS } from './thai-holidays';

class YearQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(2020)
  @Max(2100)
  year!: number;
}

class CreateHolidayDto {
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;
}

@Injectable()
export class HolidaysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  list(year: number, actor: CurrentUserPayload) {
    return this.prisma.publicHoliday.findMany({
      where: { hospitalId: actor.hospitalId, date: { gte: dateFromKey(`${year}-01-01`), lte: dateFromKey(`${year}-12-31`) } },
      orderBy: { date: 'asc' },
    });
  }

  /** เติมเฉพาะวันที่ยังไม่มี ไม่ทับชื่อที่โรงพยาบาลแก้ไว้ */
  async loadDefaults(actor: CurrentUserPayload) {
    const { count } = await this.prisma.publicHoliday.createMany({
      data: THAI_HOLIDAYS.map((h) => ({ hospitalId: actor.hospitalId, date: dateFromKey(h.date), name: h.name })),
      skipDuplicates: true,
    });
    await this.record(actor, 'IMPORT', actor.hospitalId, { count });
    return { added: count };
  }

  async create(dto: CreateHolidayDto, actor: CurrentUserPayload) {
    const date = dateFromKey(dto.date);
    const existing = await this.prisma.publicHoliday.findUnique({
      where: { hospitalId_date: { hospitalId: actor.hospitalId, date } },
    });
    if (existing) throw new ConflictException('มีวันหยุดในวันที่นี้แล้ว');
    const holiday = await this.prisma.publicHoliday.create({
      data: { hospitalId: actor.hospitalId, date, name: dto.name },
    });
    await this.record(actor, 'CREATE', holiday.id, holiday);
    return holiday;
  }

  async remove(id: string, actor: CurrentUserPayload) {
    const { count } = await this.prisma.publicHoliday.deleteMany({ where: { id, hospitalId: actor.hospitalId } });
    if (count === 0) throw new NotFoundException('ไม่พบวันหยุดนี้');
    await this.record(actor, 'DELETE', id);
    return { id };
  }

  private record(actor: CurrentUserPayload, action: string, entityId: string, afterJson?: unknown) {
    return this.auditLog.record({
      hospitalId: actor.hospitalId,
      actorId: actor.userId,
      actorRole: actor.role,
      action,
      entityType: 'PublicHoliday',
      entityId,
      afterJson,
    });
  }
}

@Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
@Controller('holidays')
export class HolidaysController {
  constructor(private readonly holidays: HolidaysService) {}

  @Get()
  list(@Query() query: YearQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.holidays.list(query.year, actor);
  }

  @Post('defaults')
  loadDefaults(@CurrentUser() actor: CurrentUserPayload) {
    return this.holidays.loadDefaults(actor);
  }

  @Post()
  create(@Body() dto: CreateHolidayDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.holidays.create(dto, actor);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.holidays.remove(id, actor);
  }
}

@Module({ controllers: [HolidaysController], providers: [HolidaysService] })
export class HolidaysModule {}
