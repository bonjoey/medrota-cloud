import { IsIn, IsInt, IsObject, Max, Min } from 'class-validator';

export class UpsertStandardDto {
  @IsInt()
  @Min(1)
  @Max(2000)
  beds!: number;

  /** { MORNING: 5, ... } ตรวจค่ารายเวรใน Service เพราะรหัสเวรตั้งเองได้ */
  @IsObject()
  patientsPerNurse!: Record<string, number>;

  @IsInt()
  @Min(0)
  @Max(100)
  skillMixRn!: number;

  @IsInt()
  @Min(0)
  @Max(100)
  skillMixPn!: number;

  @IsInt()
  @Min(0)
  @Max(100)
  skillMixNa!: number;

  @IsInt()
  @Min(1)
  @Max(50)
  minPerShift!: number;

  @IsIn(['P50', 'P90'])
  planLevel!: string;

  @IsInt()
  @Min(80)
  @Max(300)
  monthlyHoursPerFte!: number;
}
