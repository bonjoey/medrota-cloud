-- รันหลัง migrate ทุกครั้งบน Supabase (ดู .github/workflows/deploy-db.yml)
--
-- Supabase เปิด Data API ให้ schema public ได้ ถ้าไม่เปิด RLS ผู้ที่มี anon key จะอ่านตารางตรงได้
-- โดยไม่ผ่านระบบสิทธิ์ของแอป เปิด RLS โดยไม่มี policy = ปฏิเสธทุก role ยกเว้นเจ้าของตาราง (ที่แอปใช้)
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
