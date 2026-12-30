import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateUserDto } from './create-user.dto';

/** FR-A01: แก้ไข/ระงับบัญชีผู้ใช้ (รหัสผ่านตั้งผ่าน reset-password ซึ่งตรวจสิทธิ์แยก) */
export class UpdateUserDto extends PartialType(OmitType(CreateUserDto, ['password'] as const)) {}
