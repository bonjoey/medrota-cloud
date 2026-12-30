-- รูปโปรไฟล์ย่อขนาดแล้ว แยกตารางไม่ให้ติดไปกับทุกครั้งที่อ่านข้อมูลผู้ใช้
CREATE TABLE "user_photos" (
    "userId" TEXT NOT NULL,
    "dataUrl" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_photos_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "user_photos" ADD CONSTRAINT "user_photos_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ไม่ให้ Data API ของ Supabase อ่านรูปได้ทันทีที่สร้างตาราง (post-deploy.sql ทำซ้ำให้ทุกตาราง)
ALTER TABLE "user_photos" ENABLE ROW LEVEL SECURITY;
