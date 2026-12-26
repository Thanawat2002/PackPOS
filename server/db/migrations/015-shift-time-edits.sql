-- เวลาเข้า-ออกงานที่เจ้าของแก้ ใช้คิดชั่วโมงพนักงานเท่านั้น
-- แยกจาก shifts เพราะเครื่องหน้าร้าน sync ทับแถวเดิมได้ และต้องเก็บเวลาจริงไว้
-- ต้องรันก่อน deploy Worker รุ่นนี้ (Worker รุ่นเดิมใช้งานต่อได้หลังรัน)
CREATE TABLE IF NOT EXISTS shift_time_edits (
  shift_id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closed_at TEXT NOT NULL,          -- เท่ากับ opened_at = ไม่นับกะนี้
  reason TEXT NOT NULL,
  edited_by TEXT NOT NULL,
  edited_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shift_time_edits_shop ON shift_time_edits(shop_id);
