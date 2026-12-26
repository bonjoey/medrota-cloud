import { OvertimeMethod } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { PeriodQueryDto, ReasonDto } from '../../attendance/dto/attendance.dto';

export class UpsertPolicyDto {
  @IsEnum(OvertimeMethod)
  method!: OvertimeMethod;

  @ValidateIf((o: UpsertPolicyDto) => o.method === 'MONTHLY_THRESHOLD')
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(744)
  monthlyStandardHours?: number | null;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000)
  hourlyRateRn!: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000)
  hourlyRatePn!: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000)
  hourlyRateNa!: number;

  /** เจ้าหน้าที่ประจำแผนก ไม่ส่งมา = คงค่าเดิม (ไม่เคยตั้ง = ใช้อัตรา NA) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100000)
  hourlyRateStaff?: number;

  /** ไม่ส่งมา = คงค่าเดิม */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  withholdingTaxPercent?: number;

  @IsInt()
  @Min(0)
  @Max(120)
  graceMinutes!: number;

  @IsInt()
  @Min(0)
  @Max(240)
  minOtMinutes!: number;

  @IsIn([1, 5, 10, 15, 30, 60])
  roundingMinutes!: number;

  @IsBoolean()
  midnightShiftNextDay!: boolean;
}

export class ResolveLineDto extends ReasonDto {
  @IsInt()
  @Min(0)
  @Max(1440)
  otMinutes!: number;
}

export class CreateAdjustmentDto extends ReasonDto {
  @IsUUID()
  userId!: string;

  @IsInt()
  @Min(1)
  @Max(12)
  originalMonth!: number;

  @IsInt()
  @Min(2020)
  @Max(2100)
  originalYear!: number;

  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @IsInt()
  @Min(2020)
  @Max(2100)
  year!: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-744)
  @Max(744)
  hoursDelta!: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-1000000)
  @Max(1000000)
  amountDelta!: number;
}

export class ExportQueryDto extends PeriodQueryDto {
  @Type(() => String)
  @IsIn(['xlsx', 'csv'])
  format!: 'xlsx' | 'csv';
}
