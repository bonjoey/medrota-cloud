import { Body, Controller, Get, HttpCode, Module, Param, Post, Put, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AiServiceModule } from '../ai-service/ai-service.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PeriodQueryDto, ReasonDto } from '../attendance/dto/attendance.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { DecideAlertDto, ThresholdsDto } from './dto/fatigue.dto';
import { FatigueService } from './fatigue.service';

@Controller('fatigue')
export class FatigueController {
  constructor(private readonly fatigue: FatigueService) {}

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @HttpCode(200)
  @Post('calculate')
  calculate(@Body() dto: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    const wardId = actor.role === 'HEAD_NURSE' ? (actor.wardId ?? '-') : undefined;
    return this.fatigue.calculate({ month: dto.month, year: dto.year }, actor.hospitalId, wardId);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Get('overview')
  overview(@Query() q: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.overview({ month: q.month, year: q.year }, actor.hospitalId);
  }

  @Roles(Role.HEAD_NURSE)
  @Get('ward')
  ward(@Query() q: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.wardDetail({ month: q.month, year: q.year }, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get('schedules/:id/preview')
  preview(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.previewSchedule(id, actor);
  }

  @Roles(Role.HEAD_NURSE)
  @HttpCode(200)
  @Post('alerts/:id/decision')
  decide(@Param('id') id: string, @Body() dto: DecideAlertDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.decide(id, dto, actor);
  }

  @Roles(Role.HEAD_NURSE)
  @HttpCode(200)
  @Post('reviews/:id/answer')
  answer(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.answerReview(id, dto.reason, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Get('policy')
  policy(@CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.policy(actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Put('policy')
  updatePolicy(@Body() dto: ThresholdsDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.updatePolicy(dto, actor);
  }
}

/** เจ้าของคะแนน ทุก Role */
@Controller('my/fatigue')
export class MyFatigueController {
  constructor(private readonly fatigue: FatigueService) {}

  @Get()
  mine(@Query() q: PeriodQueryDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.mine({ month: q.month, year: q.year }, actor);
  }

  @Post('reviews')
  requestReview(@Query() q: PeriodQueryDto, @Body() dto: ReasonDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.fatigue.requestReview({ month: q.month, year: q.year }, dto.reason, actor);
  }
}

@Module({
  imports: [AiServiceModule, NotificationsModule],
  controllers: [FatigueController, MyFatigueController],
  providers: [FatigueService],
  exports: [FatigueService],
})
export class FatigueModule {}
