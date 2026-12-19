-- บัญชีของสาขา: shop_id ว่าง = บัญชีเจ้าของ (เข้าหน้าเว็บได้), มีค่า = บัญชีสาขา (เชื่อมเครื่องได้เฉพาะสาขานั้น)
ALTER TABLE admin_users ADD COLUMN shop_id TEXT;
