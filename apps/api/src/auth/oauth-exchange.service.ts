import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import Redis from 'ioredis';

const CODE_TTL_MS = 60_000;
const PREFIX = 'oauth-exchange:';
const IV_BYTES = 12;
const TAG_BYTES = 16;

const digest = (purpose: string, code: string) => crypto.createHash('sha256').update(`${purpose}:${code}`).digest();

/**
 * INT-03: ตัวกลางแลก "one-time code" เป็น Access/Refresh token คู่จริง หลัง Google
 * redirect กลับมาที่ backend สำเร็จ
 *
 * ทำไมไม่ส่ง accessToken/refreshToken ไปเป็น query string ตรง ๆ ตอน redirect ไปหน้า
 * frontend: query string ของ URL ที่มี JWT จริงจะหลุดไปอยู่ใน browser history, server log,
 * และ Referer header ของหน้าถัดไปได้ จึงส่งแค่ code แบบใช้ครั้งเดียวและมีอายุสั้นแทน แล้วให้
 * frontend เรียก POST /auth/oauth/exchange มาแลกเป็น token จริงอีกที (ผ่าน body ไม่ใช่ URL)
 *
 * เก็บใน Redis เพราะบน Cloud มี apps/api หลาย instance พร้อมกัน callback กับ exchange
 * อาจตกคนละ instance ค่าที่เก็บเข้ารหัสด้วย code เอง คนที่อ่าน Redis ได้จึงยังเปิด token ไม่ได้
 */
@Injectable()
export class OauthExchangeService implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    // lazyConnect: ระบบที่ไม่ได้ใช้ Google Login ไม่ต้องเปิด connection นี้เลย
    this.redis = new Redis(config.get<string>('REDIS_URL') ?? 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
    });
    // ioredis จะล้ม process ถ้าไม่มีคนฟัง error ส่วนคำสั่งที่ล้มเหลวยัง reject ให้ผู้เรียกเห็นตามปกติ
    this.redis.on('error', () => undefined);
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }

  async create(payload: unknown): Promise<string> {
    const code = crypto.randomUUID();
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', digest('key', code), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    await this.redis.set(PREFIX + digest('id', code).toString('hex'), sealed, 'PX', CODE_TTL_MS);
    return code;
  }

  /** GETDEL อ่านและลบในคำสั่งเดียว สอง request พร้อมกันจึงใช้ code เดียวกันซ้ำไม่ได้ */
  async consume(code: string): Promise<unknown | null> {
    const sealed = await this.redis.getdel(PREFIX + digest('id', code).toString('hex'));
    if (!sealed) return null;
    const raw = Buffer.from(sealed, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', digest('key', code), raw.subarray(0, IV_BYTES));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8'));
  }
}
