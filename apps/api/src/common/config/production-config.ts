const REQUIRED = ['DATABASE_URL', 'REDIS_URL', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'AI_SERVICE_BASE_URL', 'AI_SERVICE_TOKEN', 'WEB_APP_URL'];
const SECRETS = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'AI_SERVICE_TOKEN'];
const MIN_SECRET_LENGTH = 32;

/** คืนรายการปัญหาโดยบอกแค่ชื่อตัวแปร ห้ามใส่ค่าลงข้อความ เพราะข้อความนี้ไปอยู่ใน log */
export function productionConfigProblems(env: NodeJS.ProcessEnv): string[] {
  const problems = REQUIRED.filter((name) => !env[name]).map((name) => `${name} ยังไม่ได้ตั้งค่า`);
  for (const name of SECRETS) {
    const value = env[name];
    if (value && (value.length < MIN_SECRET_LENGTH || value.includes('change-me'))) {
      problems.push(`${name} ต้องเป็นค่าสุ่มยาวอย่างน้อย ${MIN_SECRET_LENGTH} ตัวอักษร`);
    }
  }
  if (env.JWT_ACCESS_SECRET && env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
    problems.push('JWT_ACCESS_SECRET กับ JWT_REFRESH_SECRET ต้องไม่ซ้ำกัน');
  }
  return problems;
}

/** ระบบจริงต้องไม่เริ่มทำงานด้วยค่าตัวอย่าง เพราะใครก็ปลอม token เข้าระบบได้ */
export function assertProductionConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  const problems = productionConfigProblems(env);
  if (problems.length) throw new Error(`ตั้งค่าระบบไม่ครบ:\n- ${problems.join('\n- ')}`);
}
