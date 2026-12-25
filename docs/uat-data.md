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
