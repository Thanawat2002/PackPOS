-- เครื่องหน้าร้าน: เชื่อมด้วย username/password แล้วได้กุญแจประจำเครื่อง + เลขเครื่องอัตโนมัติ
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,              -- device_id ที่โปรแกรมสร้างเอง (UUID)
  shop_id TEXT NOT NULL,
  device_no INTEGER NOT NULL,
  token_hash TEXT UNIQUE,           -- sha256 ของกุญแจเครื่อง (NULL = เลขที่จองไว้)
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (shop_id, device_no)
);
-- จองเลขเครื่อง 1 ให้ทุกสาขาที่มีอยู่แล้ว (เครื่องที่เชื่อมด้วย token สาขาแบบเดิมใช้เลข 1)
INSERT OR IGNORE INTO devices (id, shop_id, device_no, token_hash, created_by, created_at)
  SELECT 'legacy-' || id, id, 1, NULL, 'legacy', datetime('now') FROM shops;
