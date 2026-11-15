import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { GoogleStrategy } from './strategies/google.strategy';
import { GoogleConfiguredGuard } from './guards/google-configured.guard';
import { OauthExchangeService } from './oauth-exchange.service';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_ACCESS_SECRET'),
        signOptions: { expiresIn: config.get<string>('JWT_ACCESS_EXPIRES_IN') ?? '15m' },
      }),
    }),
  ],
  // INT-03: ลง GoogleStrategy เป็น provider เฉพาะเมื่อตั้งค่า GOOGLE_CLIENT_ID/SECRET แล้ว
  // เท่านั้น — สำคัญมาก: passport-oauth2 (ที่ passport-google-oauth20 extend มา) throw
  // TypeError('OAuth2Strategy requires a clientID option') ตั้งแต่ "ตอนสร้าง instance"
  // (constructor) ถ้า clientID เป็นค่าว่าง ไม่ใช่ตอนถูกเรียกใช้จริง — ถ้าลง provider นี้
  // เสมอโดยไม่เช็คก่อน แอปทั้งตัวจะ bootstrap ไม่ขึ้นเลยในทุกโรงพยาบาลที่ยังไม่ได้ตั้งค่า
  // Google OAuth (เช่น dev/sandbox นี้ที่ .env.example ปล่อยว่างไว้) ไม่ใช่แค่ endpoint
  // /auth/google ใช้งานไม่ได้เฉย ๆ — ตอนที่ยังไม่ตั้งค่า ผู้ใช้จะเจอ error จาก
  // GoogleConfiguredGuard (อ่านเข้าใจได้) ก่อนที่ AuthGuard('google') จะถูกเรียกเสมอ
  // (ดู auth.controller.ts: UseGuards(GoogleConfiguredGuard, AuthGuard('google')))
  providers: [
    AuthService,
    JwtStrategy,
    GoogleConfiguredGuard,
    OauthExchangeService,
    ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? [GoogleStrategy] : []),
  ],
  controllers: [AuthController],
  exports: [AuthService],
})
export class AuthModule {}
