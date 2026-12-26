import { ArrayMaxSize, IsArray, IsEnum, IsOptional, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ReportSignerDto } from '../../common/dto/report-signer.dto';
import { WardType } from '@prisma/client';

/** FR-A04: จัดการข้อมูล Ward/แผนก/อาคาร/ประเภทหอผู้ป่วย */
export class CreateWardDto {
  @IsString()
  name!: string;

  @IsEnum(WardType)
  wardType!: WardType;

  @IsOptional()
  @IsString()
  departmentId?: string;

  @IsOptional()
  @IsString()
  building?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => ReportSignerDto)
  reportSigners?: ReportSignerDto[];
}
