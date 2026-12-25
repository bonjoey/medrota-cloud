import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Role } from '@prisma/client';
import { AiServiceModule } from '../ai-service/ai-service.module';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { UpsertStandardDto } from './dto/forecast.dto';
import { ForecastService } from './forecast.service';

@Controller('forecast')
export class ForecastController {
  constructor(private readonly forecast: ForecastService) {}

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @HttpCode(200)
  @Post('census')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 4 * 1024 * 1024, files: 1 } }))
  importCensus(
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @Query('dryRun') dryRun: string | undefined,
    @CurrentUser() actor: CurrentUserPayload,
  ) {
    if (!file) throw new BadRequestException('กรุณาเลือกไฟล์');
    return this.forecast.importCensus(file, dryRun === 'true', actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get('wards')
  standards(@CurrentUser() actor: CurrentUserPayload) {
    return this.forecast.standards(actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Put('wards/:wardId/standard')
  upsertStandard(@Param('wardId') id: string, @Body() dto: UpsertStandardDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.forecast.upsertStandard(id, dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Post('wards/:wardId/run')
  run(@Param('wardId') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.forecast.run(id, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get('wards/:wardId')
  latest(@Param('wardId') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.forecast.latest(id, actor);
  }
}

@Module({ imports: [AiServiceModule], controllers: [ForecastController], providers: [ForecastService] })
export class ForecastModule {}
