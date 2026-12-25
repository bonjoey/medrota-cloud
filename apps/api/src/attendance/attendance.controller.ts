import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Role } from '@prisma/client';
import { AttendanceService, UploadedAttendanceFile } from './attendance.service';
import { AttendanceQueryDto, CorrectAttendanceDto, CreateAttendanceDto, ReasonDto } from './dto/attendance.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';

/** INT-01 (ผ่านไฟล์), BP-04 ขั้นที่ 1-2 */
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  // 4 MB: Vercel Functions รับ request body ได้จำกัด และพอสำหรับไฟล์ 20,000 แถว
  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Post('imports')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 4 * 1024 * 1024, files: 1 } }))
  importFile(
    @UploadedFile() file: UploadedAttendanceFile | undefined,
    @Query('dryRun') dryRun: string | undefined,
    @CurrentUser() actor: CurrentUserPayload,
  ) {
    if (!file) throw new BadRequestException('กรุณาเลือกไฟล์');
    return this.attendance.importFile(file, dryRun === 'true', actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Get('imports')
  listImports(@CurrentUser() actor: CurrentUserPayload) {
    return this.attendance.listImports(actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get('records')
  findRecords(@Query() query: AttendanceQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.attendance.findRecords(query, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Post('records')
  createManual(@Body() dto: CreateAttendanceDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.attendance.createManual(dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Patch('records/:id')
  correct(@Param('id') id: string, @Body() dto: CorrectAttendanceDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.attendance.correct(id, dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Post('records/:id/exclude')
  exclude(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.attendance.exclude(id, dto.reason, actor);
  }
}
