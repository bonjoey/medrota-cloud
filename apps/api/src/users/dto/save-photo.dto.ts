import { IsString, MaxLength } from 'class-validator';

export class SavePhotoDto {
  /** data URL ที่เบราว์เซอร์ย่อแล้ว */
  @IsString()
  @MaxLength(90_000, { message: 'รูปใหญ่เกินไป' })
  dataUrl!: string;
}
