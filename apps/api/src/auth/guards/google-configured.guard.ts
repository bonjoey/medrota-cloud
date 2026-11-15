import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * ตรวจก่อนว่าโรงพยาบาลนี้ตั้งค่า Google OAuth (GOOGLE_CLIENT_ID/SECRET) ไว้แล้วหรือยัง
 * ก่อนปล่อยให้ AuthGuard('google') ทำงานจริง — ถ้ายังไม่ตั้งค่า ให้ error message ที่อ่าน
 * เข้าใจได้ทันที แทนปล่อยให้ passport-google-oauth20 throw error ภายในที่งงกว่า
 */
@Injectable()
export class GoogleConfiguredGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(_context: ExecutionContext): boolean {
    const clientId = this.config.get<string>('GOOGLE_CLIENT_ID');
    const clientSecret = this.config.get<string>('GOOGLE_CLIENT_SECRET');
    if (!clientId || !clientSecret) {
      throw new ServiceUnavailableException(
        'ยังไม่ได้ตั้งค่า Google OAuth (GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET) กรุณาติดต่อผู้ดูแลระบบ',
      );
    }
    return true;
  }
}
