import { assertProductionConfig, productionConfigProblems } from './production-config';

const good = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x',
  REDIS_URL: 'rediss://x',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  JWT_REFRESH_SECRET: 'b'.repeat(40),
  AI_SERVICE_BASE_URL: 'http://ai',
  AI_SERVICE_TOKEN: 'c'.repeat(40),
  WEB_APP_URL: 'https://x',
};

describe('productionConfigProblems', () => {
  it('ผ่านเมื่อตั้งครบ', () => expect(productionConfigProblems(good)).toEqual([]));

  it('จับค่าที่หายไป ค่าตัวอย่าง ค่าสั้น และค่าซ้ำ โดยไม่เปิดเผยค่า', () => {
    const text = productionConfigProblems({
      ...good,
      REDIS_URL: '',
      AI_SERVICE_TOKEN: 'short-secret',
      JWT_ACCESS_SECRET: `change-me-${'x'.repeat(40)}`,
      JWT_REFRESH_SECRET: `change-me-${'x'.repeat(40)}`,
    }).join('\n');
    for (const name of ['REDIS_URL', 'AI_SERVICE_TOKEN', 'JWT_ACCESS_SECRET', 'ไม่ซ้ำกัน']) expect(text).toContain(name);
    expect(text).not.toContain('short-secret');
  });

  it('ไม่บังคับตอนพัฒนา แต่หยุดระบบจริง', () => {
    expect(() => assertProductionConfig({ NODE_ENV: 'development' })).not.toThrow();
    expect(() => assertProductionConfig({ NODE_ENV: 'production' })).toThrow('DATABASE_URL');
  });
});
