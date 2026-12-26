-- เงินโอนที่พนักงานตรวจได้ตอนปิดกะ (NULL = ไม่ได้กรอก)
-- ต้องรันก่อน deploy Worker รุ่นนี้ ไม่งั้น push/pull ของทุกร้านจะล้ม (Worker รุ่นเดิมใช้งานต่อได้หลังรัน)
ALTER TABLE shifts ADD COLUMN actual_transfer REAL;
