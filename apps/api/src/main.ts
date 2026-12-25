// ต้องเป็น import บรรทัดแรกสุดของไฟล์เสมอ (ไม่ใช่แค่สไตล์ — มีผลจริงกับลำดับการรัน):
// ไฟล์นี้คอมไพล์เป็น CommonJS (ดู tsconfig.json: module=commonjs) ซึ่ง require() แต่ละ
// import จะรันตามลำดับที่เขียนในไฟล์เป๊ะ ๆ (ไม่ hoist เหมือน ESM) ดังนั้นต้องโหลด .env เข้า
// process.env ให้เสร็จ "ก่อน" require('./app.module') ซึ่งจะไป require AuthModule ต่อ และ
// AuthModule อ่าน process.env.GOOGLE_CLIENT_ID ตอน evaluate @Module() decorator (ซึ่งเร็ว
// กว่าตอนที่ ConfigModule.forRoot() ข้างใน AppModule จะถูกเรียกจริงด้วยซ้ำ) ถ้าสลับลำดับ
// import สองกลุ่มนี้ Google OAuth จะดูเหมือน "ไม่ถูกตั้งค่า" เสมอแม้ .env จะมีค่าจริงก็ตาม
import 'dotenv/config';

import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { assertProductionConfig } from './common/config/production-config';

async function bootstrap() {
  assertProductionConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const isProduction = process.env.NODE_ENV === 'production';

  // บน Cloud มี proxy ของผู้ให้บริการคั่นหนึ่งชั้น ถ้าไม่ตั้ง Audit Log จะบันทึก IP ของ proxy แทนผู้ใช้
  if (isProduction) app.set('trust proxy', 1);

  // NFR-01: validate ทุก Input ตั้งแต่ชั้นเดียว ป้องกันข้อมูลผิดรูปแบบเข้าสู่ Business Logic
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors(isProduction ? { origin: process.env.WEB_APP_URL } : undefined);
  app.setGlobalPrefix('api/v1');

  const port = process.env.PORT ?? 4000;
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`MedRota Cloud API running on port ${port}`);
}

bootstrap();
