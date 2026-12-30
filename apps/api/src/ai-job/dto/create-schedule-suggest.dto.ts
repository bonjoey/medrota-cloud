import { ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/** FR-AI01: ขอให้ AI เสนอตารางเวรประจำเดือนสำหรับ Ward หนึ่ง (รันแบบ Asynchronous ผ่าน Queue) */
export class CreateScheduleSuggestDto {
  @IsString()
  wardId!: string;

  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @IsInt()
  @Min(2000)
  year!: number;

  /** FR-AI02 ขั้นที่ 4: ใช้กำลังคนที่คาดการณ์เป็นเงื่อนไขบังคับ (ค่าเริ่มต้น: ใช้ถ้ามีครบทั้งเดือน) */
  @IsOptional()
  @IsBoolean()
  useForecast?: boolean;

  /** ความยาวเวรที่ให้ AI ใช้ เลือกได้ทั้งสองแบบ (ค่าเริ่มต้น: 8 ชม.) */
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty({ message: 'กรุณาเลือกตารางเวร 8 หรือ 12 ชั่วโมง' })
  @IsIn([8, 12], { each: true })
  shiftHours?: number[];
}
