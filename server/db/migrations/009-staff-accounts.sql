-- เพิ่ม parent_username ใน admin_users เพื่อรองรับบัญชีพนักงาน (staff) ที่สร้างโดยบัญชีลูกค้า (owner)
-- admin_users:
--   shop_id IS NULL                          => แอดมินระบบ (admin)
--   shop_id IS NOT NULL AND parent_username = '' => บัญชีลูกค้า / เจ้าของร้าน (owner)
--   shop_id IS NOT NULL AND parent_username != '' => บัญชีพนักงาน (staff) ใช้ล็อกอินในแอพเฉพาะร้านที่รับผิดชอบ

ALTER TABLE admin_users ADD COLUMN parent_username TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_admin_users_parent ON admin_users(parent_username);
