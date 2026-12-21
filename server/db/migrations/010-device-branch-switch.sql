-- รองรับการตั้งค่าล็อก/ปลดล็อกการเปลี่ยนสาขาต่อบัญชี และเก็บรายละเอียดเครื่องที่ล็อกอิน
ALTER TABLE admin_users ADD COLUMN allow_branch_switch INTEGER NOT NULL DEFAULT 0;

ALTER TABLE devices ADD COLUMN device_name TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN platform TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN app_version TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN last_seen TEXT;

CREATE INDEX IF NOT EXISTS idx_devices_created_by ON devices(created_by);
