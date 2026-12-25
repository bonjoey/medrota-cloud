import { BadRequestException, Body, Controller, Get, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { OauthExchangeDto } from './dto/oauth-exchange.dto';
import { Public } from '../common/decorators/public.decorator';
import { GoogleConfiguredGuard } from './guards/google-configured.guard';
import { OauthExchangeService } from './oauth-exchange.service';
import { GoogleOauthProfile } from './strategies/google.strategy';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly oauthExchange: OauthExchangeService,
    private readonly config: ConfigService,
  ) {}

  // API Spec หัวข้อ 8.3: POST /api/v1/auth/login
  @Public()
  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.authService.login(dto.employeeCodeOrEmail, dto.password, req.ip);
  }

  // NFR-02: Refresh Token Rotation — ขอ access token ใหม่ด้วย refresh token
  @Public()
  @Post('refresh')
  async refresh(@Body() dto: RefreshTokenDto, @Req() req: Request) {
    return this.authService.refresh(dto.refreshToken, req.ip);
  }

  // NFR-02: เพิกถอน refresh token ของอุปกรณ์นี้
  @Public()
  @Post('logout')
  async logout(@Body() dto: RefreshTokenDto) {
    await this.authService.logout(dto.refreshToken);
    return { success: true };
  }

  // INT-03 (ตัดสินใจแล้ว: ทำเฉพาะ Google — Microsoft/Facebook ยังไม่ทำในรอบนี้)
  // Step 1: Browser เรียก GET นี้ (full page navigation ไม่ใช่ fetch) → Guard ส่งต่อไป
  // หน้า consent ของ Google ให้ — ต้องตั้งค่า GOOGLE_CLIENT_ID/SECRET ก่อน ไม่งั้น
  // GoogleConfiguredGuard จะ throw error ที่อ่านเข้าใจได้ทันที
  @Public()
  @Get('google')
  @UseGuards(GoogleConfiguredGuard, AuthGuard('google'))
  async googleLogin() {
    // ไม่มีอะไรให้ทำที่นี่ — AuthGuard('google') redirect ไป Google ให้ก่อนถึง body นี้เสมอ
  }

  // Step 2: Google redirect กลับมาที่นี่พร้อม code (Passport แลก code เป็น profile ให้แล้ว
  // ก่อนถึง body นี้) — ออก one-time code สั้น ๆ แล้ว redirect กลับไปหน้า frontend
  // (ดูเหตุผลที่ไม่ส่ง JWT ตรง ๆ ผ่าน query string ที่ OauthExchangeService)
  @Public()
  @Get('google/callback')
  @UseGuards(GoogleConfiguredGuard, AuthGuard('google'))
  async googleCallback(@Req() req: Request, @Res() res: Response) {
    const profile = req.user as GoogleOauthProfile;
    const result = await this.authService.loginWithGoogle(profile, req.ip);
    const code = await this.oauthExchange.create(result);
    const webAppUrl = this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3000';
    res.redirect(`${webAppUrl}/auth/callback?code=${encodeURIComponent(code)}`);
  }

  // Step 3: หน้า frontend /auth/callback เรียกมาแลก code เป็น accessToken/refreshToken จริง
  @Public()
  @Post('oauth/exchange')
  async exchangeOauthCode(@Body() dto: OauthExchangeDto) {
    const result = await this.oauthExchange.consume(dto.code);
    if (!result) {
      throw new UnauthorizedException('รหัสเข้าสู่ระบบไม่ถูกต้องหรือหมดอายุ กรุณาเข้าสู่ระบบใหม่');
    }
    return result;
  }

  // API Spec หัวข้อ 8.3: POST /api/v1/auth/oauth/{provider}
  // ตัดสินใจแล้ว: ทำเฉพาะ Google OAuth ตาม flow ด้านบน (GET /auth/google) — endpoint นี้
  // เหลือไว้สำหรับ Microsoft/Facebook ที่ยังไม่ได้ตัดสินใจ/ยังไม่ทำ
  @Public()
  @Post('oauth/:provider')
  async oauthLogin() {
    throw new BadRequestException(
      'รองรับเฉพาะ Google OAuth ผ่าน GET /auth/google — Microsoft/Facebook ยังไม่ implement',
    );
  }
}
