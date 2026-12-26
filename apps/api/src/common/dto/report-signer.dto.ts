import { IsOptional, IsString, MaxLength } from 'class-validator';

/** ผู้ลงนามหนึ่งคนท้ายรายงานตารางเวร */
export class ReportSignerDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  /** ตำแหน่งวิชาชีพ เช่น พยาบาลวิชาชีพชำนาญการพิเศษ */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  /** ตำแหน่งที่ลงนาม เช่น หัวหน้าพยาบาล */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  position?: string;
}
