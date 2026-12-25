import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

const WALL_TIME = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const WALL_TIME_MESSAGE = 'วันเวลาต้องอยู่ในรูปแบบ YYYY-MM-DDTHH:MM';

export class PeriodQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @Type(() => Number)
  @IsInt()
  @Min(2020)
  @Max(2100)
  year!: number;
}

export class AttendanceQueryDto extends PeriodQueryDto {
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  issuesOnly?: boolean;
}

export class ReasonDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'กรุณาระบุเหตุผล' })
  @MaxLength(500)
  reason!: string;
}

/** เวลาท้องถิ่นของโรงพยาบาล ไม่ใช่ UTC */
export class CorrectAttendanceDto extends ReasonDto {
  @Matches(WALL_TIME, { message: WALL_TIME_MESSAGE })
  clockIn!: string;

  @Matches(WALL_TIME, { message: WALL_TIME_MESSAGE })
  clockOut!: string;
}

export class CreateAttendanceDto extends CorrectAttendanceDto {
  @IsUUID()
  userId!: string;
}
