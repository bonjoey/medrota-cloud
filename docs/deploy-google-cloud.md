# ขึ้นระบบบน Google Cloud (เซิร์ฟเวอร์เครื่องเดียว + Supabase)

สถานะ: เตรียมไฟล์แล้ว **ยังไม่เคยติดตั้งจริงบน Google Cloud** รอบแรกให้ใช้ข้อมูลจำลองเท่านั้น

เว็บ, api, ai, ai-worker และ Redis อยู่ในเครื่องเดียว ฐานข้อมูลอยู่ที่ Supabase (โตเกียว) ไม่ต้องใช้ Vercel หรือ Upstash
ไฟล์อยู่ที่ `deploy/server/`

## 1. สร้าง VM (Compute Engine > VM instances > Create instance)

| ช่อง | ค่า |
| --- | --- |
| Name | `smart-nurse` |
| Region | `asia-northeast1 (Tokyo)` ให้ตรงกับ Supabase |
| Machine type | `e2-standard-2` (2 vCPU, 8 GB) |
| OS | Ubuntu 24.04 LTS, x86/64 |
| Disk | Balanced 30 GB |
| Firewall | ติ๊กทั้ง Allow HTTP และ Allow HTTPS |

ประมาณ 70 USD ต่อเดือน (ราคาที่ค้น 29 ธ.ค. 2026) อยู่ในเครดิต 300 USD ของช่วงทดลอง 90 วัน

## 2. ติดตั้ง (กด SSH ในหน้ารายการ VM แล้ววาง)

```bash
git clone -b feat/cloud-deploy https://github.com/bonjoey/medrota-cloud.git
cd medrota-cloud
sudo bash deploy/server/setup.sh
```

สคริปต์จะถามที่อยู่ฐานข้อมูล (Session pooler, port 5432) หนึ่งครั้งโดยไม่แสดงบนจอ สุ่มค่าลับอื่นให้เอง เก็บใน `deploy/server/.env` ที่ root อ่านได้คนเดียว แล้วแสดงลิงก์ `https://<ip>.sslip.io`

ถ้ามีโดเมนเอง ชี้ A record มาที่ IP แล้วรัน `sudo SITE_DOMAIN=nurse.example.com bash deploy/server/setup.sh`

## 3. ดูแล

- อัปเดตโปรแกรม: `git pull && sudo bash deploy/server/setup.sh` (มี migration ใหม่ให้รัน Deploy database ใน GitHub ก่อน)
- เปลี่ยนรหัสฐานข้อมูล: `sudo bash deploy/server/setup.sh --new-db`
- ดู log: `cd deploy/server && sudo docker compose logs --tail 50 api`
- Stop แล้ว Start VM อาจได้ IP ใหม่ ลิงก์จะเปลี่ยน ให้รัน `setup.sh` ซ้ำ ส่วน restart ปกติ ระบบเปิดเองด้วยลิงก์เดิม
- เลิกใช้: ลบ VM พร้อม disk เพื่อไม่ให้ใช้เครดิตต่อ

## ข้อจำกัด

มีเครื่องเดียว ถ้าเครื่องล่มระบบหยุดทั้งหมด เหมาะกับให้ลูกค้าทดสอบ ก่อนใช้ข้อมูลจริงให้ทำตามหัวข้อ "ก่อนใส่ข้อมูลจริง" ใน `deploy-vercel-supabase.md`
