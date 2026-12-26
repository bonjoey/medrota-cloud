# ข้อมูลทดสอบทุกฟังก์ชัน (UAT)

ข้อมูลทั้งหมดเป็นข้อมูลจำลอง รันตามลำดับบนฐานข้อมูลใหม่ (ชุดที่ 4 ใช้เดือนถัดไปทั้งหมด)

```bash
docker compose exec api npx prisma migrate deploy
docker compose exec api node dist-seed/seed.js
docker compose exec api node dist-seed/seed-test-data.js
docker compose exec api node dist-demo/prisma/seed-demo.js
docker compose exec api node dist-demo/prisma/seed-uat.js
```

`seed-uat` ทำทั้งหมดใน transaction เดียว รันซ้ำจะข้าม และจะไม่ทำงานถ้าเดือนถัดไปมีตารางของ MED1, MED2, ICU หรือ ER อยู่แล้ว

## บัญชีสำหรับแต่ละบทบาท

รหัสผ่านทุกบัญชีคือ `Nurse1234` บนเครื่อง ส่วนบน Cloud ใช้ค่า secret `SEED_TEST_NURSE_PASSWORD`

| บทบาท | รหัสประจำตัว |
| --- | --- |
| ผู้ดูแลระบบ | `UAT-SUPER` |
| ผู้ดูแลหอผู้ป่วย | `UAT-ADMIN` |
| หัวหน้าหอ อายุรกรรม 1 | `MED1-01` |
| พยาบาล อายุรกรรม 1 | `MED1-02` |

ห้ามใช้ฐานข้อมูลนี้ต่อกับข้อมูลจริง ให้สร้างฐานใหม่

## ตารางเวร

| หอ | ตารางเดือนถัดไป | ใช้ทดสอบ |
| --- | --- | --- |
| อายุรกรรม 1 | ประกาศแล้ว | คำขอลา หาคนแทน แลกเวร มุมมองพยาบาล |
| อายุรกรรม 2 | ร่าง มีข้อผิดกฎ 4 รายการ | ตรวจกฎ และการกันไม่ให้อนุมัติ |
| ICU | รอตรวจ | อนุมัติ |
| ER | อนุมัติแล้ว | ประกาศใช้ |
| ศัลยกรรม | ยังไม่มี | สร้างตารางเองและให้ AI จัด |

ไฟล์นำเข้าที่มีแถวผิดปนอยู่: `docs/samples/uat/`

## ทดสอบอัตโนมัติ

`tests/uat/run_uat.py` กดผ่านหน้าจอจริงตามรายการทดสอบ 67 ข้อ และเก็บภาพหน้าจอทุกข้อ ต้องเริ่มจากฐานข้อมูลที่เพิ่งรัน `seed-uat` และห้ามใช้กับระบบที่มีข้อมูลจริง

```bash
pip install playwright openpyxl && playwright install chromium
python tests/uat/run_uat.py --base http://localhost:3000 --out uat-result
```

ตัวเลขที่ตรวจอ้างอิงข้อมูลที่สร้างด้วย `DEMO_TODAY=2026-12-25`

## ใช้ตารางจริงของหอผู้ป่วยแทนข้อมูลจำลอง

`import-ward-month.js` ล้างข้อมูลทั้งหมดแล้วใส่โรงพยาบาล เจ้าหน้าที่ และตารางเวร 1 เดือนจากไฟล์ `*.real.json` (รูปแบบอยู่ต้นไฟล์ `apps/api/prisma/import-ward-month.ts`) ไฟล์มีชื่อบุคคลจริง ห้ามใส่ใน Git

```bash
docker compose cp <ไฟล์>.real.json api:/tmp/ward.real.json
docker compose exec api node dist-demo/prisma/import-ward-month.js /tmp/ward.real.json --wipe
```

เวลาลงงานถูกสร้างให้ตรงตามตาราง เพราะใบรายงานไม่มีเวลาสแกนจริง
