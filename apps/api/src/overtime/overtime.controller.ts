import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Role } from '@prisma/client';
import { OvertimeService } from './overtime.service';
import { PayrollExportService } from './payroll-export.service';
import { CreateAdjustmentDto, ExportQueryDto, ResolveLineDto, UpsertPolicyDto } from './dto/overtime.dto';
import { PeriodQueryDto, ReasonDto } from '../attendance/dto/attendance.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';

/** FR-A14, FR-R03, BP-04 — HEAD_NURSE เห็นและตรวจได้เฉพาะ Ward ของตน (บังคับใน Service) */
@Controller('overtime')
export class OvertimeController {
  constructor(
    private readonly overtime: OvertimeService,
    private readonly payroll: PayrollExportService,
  ) {}

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Get('policy')
  async getPolicy(@CurrentUser() actor: CurrentUserPayload) {
    return { policy: await this.overtime.getPolicy(actor) };
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Put('policy')
  upsertPolicy(@Body() dto: UpsertPolicyDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.upsertPolicy(dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get()
  overview(@Query() query: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.overview(query, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @HttpCode(200)
  @Post('calculate')
  calculate(@Body() dto: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.calculate(dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @HttpCode(200)
  @Post('close')
  close(@Body() dto: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.close(dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Post('adjustments')
  createAdjustment(@Body() dto: CreateAdjustmentDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.createAdjustment(dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Get('export')
  async export(@Query() query: ExportQueryDto, @CurrentUser() actor: CurrentUserPayload, @Res() res: Response) {
    const { buffer, fileName } = await this.payroll.export(query, query.format, actor);
    res.setHeader(
      'Content-Type',
      query.format === 'csv'
        ? 'text/csv; charset=utf-8'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get('records/:id')
  getRecord(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.getRecord(id, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @HttpCode(200)
  @Post('records/:id/approve')
  approve(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.approve(id, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @HttpCode(200)
  @Post('records/:id/return')
  returnForReview(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.returnForReview(id, dto.reason, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Patch('lines/:id')
  resolveLine(@Param('id') id: string, @Body() dto: ResolveLineDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.resolveLine(id, dto, actor);
  }
}

/** FR-U06, FR-U07: ทุก Role ดูและชี้แจงของตนเองได้ */
@Controller('my/overtime')
export class MyOvertimeController {
  constructor(private readonly overtime: OvertimeService) {}

  @Get()
  mine(@Query() query: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.mine(query, actor);
  }

  @HttpCode(200)
  @Post(':id/explain')
  explain(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.explain(id, dto.reason, actor);
  }
}

/** FR-R02 */
@Controller('reports/manpower')
export class ManpowerReportController {
  constructor(private readonly overtime: OvertimeService) {}

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get()
  manpower(@Query() query: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.overtime.manpower(query, actor);
  }
}
