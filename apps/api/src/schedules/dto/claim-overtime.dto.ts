import { IsBoolean } from 'class-validator';

/** ติ๊ก OT ให้เวรในตารางที่ประกาศแล้ว มีผลเฉพาะรายงาน OT */
export class ClaimOvertimeDto {
  @IsBoolean()
  claimed!: boolean;
}
