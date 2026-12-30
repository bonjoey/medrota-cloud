# ขึ้นระบบบน Vercel + Supabase

สถานะ: เตรียมไฟล์แล้ว **ยังไม่เคย deploy จริง** รอบแรกให้ใช้ข้อมูลจำลองเท่านั้น

ชุดทดสอบอยู่ที่โตเกียวทุกส่วน (Vercel `hnd1`, Supabase `ap-northeast-1`, Redis `ap-northeast-1`) ถ้าสร้างระบบจริงที่สิงคโปร์ ให้เปลี่ยน `hnd1` ใน `vercel.json` เป็น `sin1` และสร้างฐานข้อมูลกับ Redis ที่ `ap-southeast-1` ทุกส่วนต้องอยู่ที่เดียวกัน ไม่อย่างนั้นจะช้า

| ส่วน | รันที่ | หมายเหตุ |
| --- | --- | --- |
| `web` | Vercel (Next.js) | รับทุกเส้นทางที่ไม่ใช่ `/api` |
| `api` | Vercel container จาก `apps/api/Dockerfile` | โดเมนเดียวกับเว็บ ที่ `/api` |
| `ai` | Vercel container จาก `services/ai/Dockerfile.web` (ชุดเล็ก ยังไม่มีคาดการณ์กำลังคน) | เรียกจากภายนอกไม่ได้ และต้องมี `AI_SERVICE_TOKEN` |
| `ai-worker` | Vercel Daemon | จัดเวรด้วย AI ทำงานเฉพาะ production |
| ฐานข้อมูล | Supabase | |
| คิวงาน | Redis เช่น Upstash | BullMQ ถาม Redis ตลอดเวลา ให้เลือกแพ็กเกจแบบเหมาจ่าย และปิด eviction |

Services, Container Runtime และ Daemons ของ Vercel ยังเป็นรุ่น Beta (ตรวจเมื่อ 25 ธ.ค. 2026) image ชุดเดียวกันรันบนเซิร์ฟเวอร์อื่นที่มี Docker ได้ ถ้าต้องย้าย

## 1. Supabase

1. สร้าง project ในที่ตั้งเดียวกับ `vercel.json`
2. **ปิด Data API** ในการตั้งค่า (แอปนี้ไม่ใช้) ขั้นตอนที่ 4 จะเปิด RLS ให้ทุกตารางซ้ำอีกชั้น
3. กด Connect แล้วเก็บ 2 ค่า
   - Transaction pooler (port 6543) ต่อท้ายด้วย `?pgbouncer=true&connection_limit=5` ใช้เป็น `DATABASE_URL` ใน Vercel
   - Session pooler (port 5432) ใช้เป็น `DIRECT_URL` ใน GitHub

## 2. Redis

สร้างฐานในที่ตั้งเดียวกับ Supabase ปิด eviction เก็บที่อยู่แบบ `rediss://` (มี TLS)

## 3. GitHub: secrets สำหรับสร้างตาราง

Settings > Environments > สร้างชื่อ `production` ควรตั้ง Required reviewers แล้วเพิ่ม secrets

- `DIRECT_URL`
- `SEED_SUPERADMIN_PASSWORD` รหัสผ่านเริ่มต้นของผู้ดูแล ระบบบังคับเปลี่ยนเมื่อเข้าครั้งแรก
- `SEED_TEST_NURSE_PASSWORD` เฉพาะตอนใช้ข้อมูลจำลอง ห้ามใช้รหัสตัวอย่างในเอกสาร เพราะระบบอยู่บนอินเทอร์เน็ต

## 4. สร้างตาราง

Actions > **Deploy database** > Run workflow (ปุ่มจะขึ้นเมื่อไฟล์อยู่ใน `main` แล้ว)

- `demo` รอบทดลอง: ผู้ดูแลและข้อมูลจำลอง
- `admin` ระบบจริง: ผู้ดูแลคนแรกเท่านั้น
- `none` ครั้งถัดไป: อัปเดตโครงสร้างอย่างเดียว
- `reset-passwords` ลืมรหัสของชุดจำลอง: แก้ secrets `SEED_SUPERADMIN_PASSWORD` และ `SEED_TEST_NURSE_PASSWORD` ก่อน แล้วรันตัวเลือกนี้ ใช้กับข้อมูลจริงไม่ได้
- `ward-file` ล้างทุกอย่างแล้วใส่ตารางของหอผู้ป่วยจาก secret `WARD_DATA` รับเฉพาะไฟล์ที่ตัดชื่อแล้ว (`"anonymized": true`) บัญชีผู้ดูแลจะเป็น `ADMIN` รหัสตาม `SEED_TEST_NURSE_PASSWORD`

ทุกครั้งที่มี migration ใหม่ ให้รันขั้นนี้ก่อน deploy

## 5. Vercel

1. Import repo เลือก Framework Preset เป็น **Services** และ Root Directory เป็นรากของ repo
2. ใส่ Environment Variables เลือก scope **Production** เท่านั้น เพื่อไม่ให้ preview ต่อฐานข้อมูลจริง

| ตัวแปร | ค่า |
| --- | --- |
| `DATABASE_URL` | Transaction pooler จากขั้นที่ 1 |
| `REDIS_URL` | จากขั้นที่ 2 |
| `AI_JOB_QUEUE_NAME` | `ai-jobs` |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AI_SERVICE_TOKEN` | ค่าสุ่มคนละค่า |
| `WEB_APP_URL` | `https://โดเมนของคุณ` ไม่มี `/` ท้าย |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | ถ้าใช้ Google Login |
| `GOOGLE_CALLBACK_URL` | `https://โดเมนของคุณ/api/v1/auth/google/callback` ต้องตรงกับใน Google Cloud Console |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | ถ้าต้องการส่งอีเมล |

ไม่ต้องตั้ง `AI_SERVICE_BASE_URL`, `PORT`, `NODE_ENV` เพราะ `vercel.json` จัดการให้

สร้างค่าสุ่มใน PowerShell (รันแยก 3 ครั้ง):

```powershell
[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

ถ้าขึ้น error เพราะเป็น PowerShell รุ่นเก่า ใช้ `docker run --rm alpine/openssl rand -hex 32`

3. กด Deploy ถ้าตั้งค่าไม่ครบ `api` จะไม่เริ่มทำงาน และ log จะบอกชื่อตัวแปรที่ขาด

ห้ามส่งค่าเหล่านี้ทางแชตหรืออีเมล

## 6. ตรวจหลัง deploy

- เข้าสู่ระบบได้ และ Dashboard มีตัวเลข
- หน้าตารางเวร: "ตรวจกฎการจัดเวร" ได้ผล = `api` คุยกับ `ai` ได้
- "ให้ AI จัดเวรให้" เสร็จ = Redis และ `ai-worker` ทำงาน
- ส่งออก PDF แล้วอ่านภาษาไทยได้
- Supabase > Security Advisor ไม่มีตารางที่ปิด RLS

## ก่อนใส่ข้อมูลจริง

- UAT ผ่าน และยืนยันกติกา OT กับจำนวนวันขึ้นเวรติดกัน
- โรงพยาบาลอนุมัติการเก็บข้อมูลบุคลากรในประเทศที่ตั้งระบบ (PDPA)
- เปิดการสำรองข้อมูล และลองกู้คืนจริงหนึ่งครั้ง
- ล้างข้อมูลจำลองโดยสร้างฐานข้อมูลใหม่ ไม่ใช้ฐานเดิมต่อ
