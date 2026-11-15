import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, StrategyOptions, VerifyCallback } from 'passport-google-oauth20';

export interface GoogleOauthProfile {
  googleId: string;
  email?: string;
  displayName?: string;
}

/**
 * INT-03: Google OAuth 2.0 SSO (ตัดสินใจแล้ว: ทำเฉพาะ Google — Microsoft/Facebook
 * ยังไม่ทำในรอบนี้ ดู GOOGLE_CLIENT_ID/SECRET ที่ apps/api/.env.example)
 *
 * หมายเหตุ: Strategy นี้ไม่ provision บัญชีใหม่ — ผูก (link) oauthGoogleId เข้ากับ
 * บัญชี User ที่ Admin สร้างไว้แล้วด้วยอีเมลเดียวกันเท่านั้น (ดู AuthService.loginWithGoogle)
 * เพราะระบบเป็น multi-tenant (ADR-0003) ต้องรู้ hospitalId/role ของผู้ใช้ก่อนเสมอ
 * จะให้ Google สร้างบัญชีใหม่ให้เองไม่ได้
 */
@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(config: ConfigService) {
    const options: StrategyOptions = {
      clientID: config.get<string>('GOOGLE_CLIENT_ID') ?? '',
      clientSecret: config.get<string>('GOOGLE_CLIENT_SECRET') ?? '',
      callbackURL:
        config.get<string>('GOOGLE_CALLBACK_URL') ?? 'http://localhost:4000/api/v1/auth/google/callback',
      scope: ['email', 'profile'],
    };
    super(options);
  }

  async validate(
    _accessToken: string,
    _refreshToken: string,
    profile: { id: string; emails?: { value: string }[]; displayName?: string },
    done: VerifyCallback,
  ): Promise<void> {
    const result: GoogleOauthProfile = {
      googleId: profile.id,
      email: profile.emails?.[0]?.value,
      displayName: profile.displayName,
    };
    done(null, result);
  }
}
