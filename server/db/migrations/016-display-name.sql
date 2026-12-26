-- ชื่อที่แสดงของบัญชี (ว่าง = แสดง username) ประวัติบิลและกะยังเก็บ username เหมือนเดิม
-- ต้องรันก่อน deploy Worker รุ่นนี้ ไม่งั้น pull ของทุกร้านจะล้ม (Worker รุ่นเดิมใช้งานต่อได้หลังรัน)
ALTER TABLE admin_users ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
