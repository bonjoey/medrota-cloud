import { IsDateString, IsEmail, IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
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

  @IsOptional()
  @IsString()
  phone?: string;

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
