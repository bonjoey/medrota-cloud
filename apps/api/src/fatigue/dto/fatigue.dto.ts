import { Type } from 'class-transformer';
import { IsIn, IsInt, Max, Min, ValidateNested } from 'class-validator';
import { ReasonDto } from '../../attendance/dto/attendance.dto';

export class DecideAlertDto extends ReasonDto {
  @IsIn(['ADJUSTED', 'NOT_ADJUSTED'])
  decision!: 'ADJUSTED' | 'NOT_ADJUSTED';
}

class LimitDto {
  @IsInt()
  @Min(1)
  @Max(100)
  WARNING!: number;

  @IsInt()
  @Min(1)
  @Max(100)
  CRITICAL!: number;
}

export class ThresholdsDto {
  @ValidateNested()
  @Type(() => LimitDto)
  ICU!: LimitDto;

  @ValidateNested()
  @Type(() => LimitDto)
  ER!: LimitDto;

  @ValidateNested()
  @Type(() => LimitDto)
  GENERAL!: LimitDto;

  @ValidateNested()
  @Type(() => LimitDto)
  OTHER!: LimitDto;
}
