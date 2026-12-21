-- เพิ่มระบบสิทธิ์การใช้งาน (รายเดือน / รายปี / ถาวร / ทดลองใช้) และตารางรหัสต่ออายุ
-- สาขาเดิมที่มีอยู่แล้วจะได้รับค่าเริ่มต้นเป็น LIFETIME เพื่อไม่ให้กระทบการทำงาน
ALTER TABLE shops ADD COLUMN plan TEXT NOT NULL DEFAULT 'LIFETIME';
ALTER TABLE shops ADD COLUMN expires_at TEXT;
ALTER TABLE shops ADD COLUMN max_devices INTEGER NOT NULL DEFAULT 5;

CREATE TABLE IF NOT EXISTS license_keys (
  code TEXT PRIMARY KEY,
  plan TEXT NOT NULL,
  days INTEGER,
  note TEXT NOT NULL DEFAULT '',
  used_shop_id TEXT,
  used_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_license_keys_created ON license_keys(created_at DESC);
