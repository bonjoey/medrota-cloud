-- วิธีนับ OT: เฉพาะเวรที่ติ๊ก OT (ค่าใหม่ของ enum ต้องอยู่คนละ migration กับที่ใช้ค่า)
ALTER TYPE "overtime_method" ADD VALUE 'TICKED_SHIFT';
