import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ReportSignerDto } from '../../common/dto/report-signer.dto';

/** FR-A05: จัดการข้อมูลโรงพยาบาลและนโยบายการขึ้นเวรระดับองค์กร */
export class UpdateHospitalDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  logoUrl?: string;

  @IsOptional()
  @IsString()
  timezone?: string;

  /** นโยบายระดับองค์กร — ค่า default ก่อน Ward ใดมี SchedulingRule เฉพาะของตนเอง (CON-03) */
  @IsOptional()
  @IsInt()
  @Min(0)
  minHoursPerMonth?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  maxHoursPerMonth?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => ReportSignerDto)
  reportSigners?: ReportSignerDto[];
}
