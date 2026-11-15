import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';

const CODE_TTL_MS = 60_000;

/**
 * INT-03: ตัวกลางแลก "one-time code" เป็น Access/Refresh token คู่จริง หลัง Google
 * redirect กลับมาที่ backend สำเร็จ
 *
 * ทำไมไม่ส่ง accessToken/refreshToken ไปเป็น query string ตรง ๆ ตอน redirect ไปหน้า
 * frontend: query string ของ URL ที่มี JWT จริงจะหลุดไปอยู่ใน browser history, server log,
 * และ Referer header ของหน้าถัดไปได้ จึงส่งแค่ code แบบใช้ครั้งเดียวและมีอายุสั้นแทน แล้วให้
 * frontend เรียก POST /auth/oauth/exchange มาแลกเป็น token จริงอีกที (ผ่าน body ไม่ใช่ URL)
 *
 * หมายเหตุ Known Limitation: เก็บใน Memory ของ process เดียว (ไม่ใช้ Redis) — ถ้า deploy
 * แบบหลาย instance ของ apps/api พร้อมกันโดยไม่มี sticky session ที่ load balancer อาจมี
 * โอกาสที่ callback ไปตก instance หนึ่งแต่ exchange ไปตกอีก instance ทำให้แลก code ไม่เจอ
 * ถ้าจะ scale แบบนั้นในอนาคตให้ย้าย store นี้ไปใช้ Redis (มี REDIS_URL อยู่แล้วจาก BullMQ)
 */
@Injectable()
export class OauthExchangeService {
  private readonly store = new Map<string, { payload: unknown; expiresAt: number }>();

  create(payload: unknown): string {
    this.cleanupExpired();
    const code = crypto.randomUUID();
    this.store.set(code, { payload, expiresAt: Date.now() + CODE_TTL_MS });
    return code;
  }

  /** ใช้ครั้งเดียวแล้วลบทันที ไม่ว่าจะหมดอายุหรือไม่ก็ตาม */
  consume(code: string): unknown | null {
    const entry = this.store.get(code);
    this.store.delete(code);
    if (!entry || entry.expiresAt < Date.now()) return null;
    return entry.payload;
  }

  private cleanupExpired(): void {
    const now = Date.now();
    for (const [key, value] of this.store) {
      if (value.expiresAt < now) this.store.delete(key);
    }
  }
}
