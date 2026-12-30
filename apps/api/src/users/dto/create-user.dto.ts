import { IsDateString, IsEmail, IsEnum, IsOptional, IsString, Matches, MinLength } from 'class-validator';
import { PositionLevel, Role } from '@prisma/client';

/** FR-A01: เพิ่มผู้ใช้งาน */
export class CreateUserDto {
  @IsString()
  employeeCode!: string;

  @IsString()
  fullName!: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  /** ขึ้นต้น 0 รวม 9-10 หลัก เว้นวรรคหรือขีดได้ */
  @Matches(/^0(?:[ -]?\d){8,9}$/, { message: 'กรุณากรอกเบอร์โทรศัพท์ 9-10 หลัก ขึ้นต้นด้วย 0' })
  phone!: string;

  @IsString()
  @MinLength(8) // NFR-02
  password!: string;

  @IsEnum(Role)
  role!: Role;

  @IsEnum(PositionLevel)
  positionLevel!: PositionLevel;

  @IsOptional()
  @IsString()
  primaryWardId?: string;

  /** วันสุดท้ายที่ทำงาน (FR-R06 Turnover) — ส่งค่าว่างเพื่อล้าง */
  @IsOptional()
  @IsDateString()
  employmentEndDate?: string | null;
}
