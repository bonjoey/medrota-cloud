import { IsBoolean, IsString, MinLength } from 'class-validator';

/** ผู้ดูแลตั้งรหัสผ่านใหม่ให้ผู้ใช้ที่ลืมรหัสหรือบัญชีถูกล็อก */
export class ResetPasswordDto {
  @IsString()
  @MinLength(8, { message: 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร' })
  password!: string;

  /** บังคับให้เจ้าของบัญชีตั้งรหัสของตนเองเมื่อเข้าใช้ครั้งถัดไป */
  @IsBoolean()
  mustChange!: boolean;
}
