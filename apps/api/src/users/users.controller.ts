import { Body, Controller, Get, Param, Patch, Post, Put, Delete, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { SavePhotoDto } from './dto/save-photo.dto';
import { ChangePasswordDto } from '../auth/dto/change-password.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';

/** FR-A01, FR-A02: เฉพาะ SuperAdmin และ WardAdmin จัดการผู้ใช้งานได้ */
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Post()
  create(@Body() dto: CreateUserDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.create(dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN, Role.HEAD_NURSE)
  @Get()
  findAll(@CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.findAll(actor);
  }

  // ต้องประกาศ 'me' routes ก่อน ':id' เสมอ เพื่อไม่ให้ Nest จับคำว่า "me" เป็น :id
  @Get('me')
  getOwnProfile(@CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.findOne(actor.userId, actor);
  }

  // NFR-02: ผู้ใช้ทุกคนเปลี่ยนรหัสผ่านของตนเองได้
  @Post('me/change-password')
  changeOwnPassword(@Body() dto: ChangePasswordDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.changeOwnPassword(dto, actor);
  }

  @Put('me/photo')
  saveOwnPhoto(@Body() dto: SavePhotoDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.savePhoto(actor.userId, dto.dataUrl, actor);
  }

  @Delete('me/photo')
  removeOwnPhoto(@CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.savePhoto(actor.userId, null, actor);
  }

  /** รูปของคนในหอ { userId: dataUrl } ใช้ในตารางเวร */
  @Get('photos')
  wardPhotos(@Query('wardId') wardId: string | undefined, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.wardPhotos(wardId, actor);
  }

  @Get(':id/photo')
  photo(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.photo(id === 'me' ? actor.userId : id, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Put(':id/photo')
  savePhoto(@Param('id') id: string, @Body() dto: SavePhotoDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.savePhoto(id, dto.dataUrl, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Delete(':id/photo')
  removePhoto(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.savePhoto(id, null, actor);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.findOne(id, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser() actor: CurrentUserPayload,
  ) {
    return this.usersService.update(id, dto, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Delete(':id')
  suspend(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.suspend(id, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Post(':id/reactivate')
  reactivate(@Param('id') id: string, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.reactivate(id, actor);
  }

  @Roles(Role.SUPER_ADMIN, Role.WARD_ADMIN)
  @Post(':id/reset-password')
  resetPassword(@Param('id') id: string, @Body() dto: ResetPasswordDto, @CurrentUser() actor: CurrentUserPayload) {
    return this.usersService.resetPassword(id, dto, actor);
  }
}
