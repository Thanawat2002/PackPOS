-- ระบบเปิด-ปิดกะ / เปลี่ยนกะพนักงาน และสรุปยอดกะสำหรับเจ้าของร้าน
CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  device_no INTEGER NOT NULL DEFAULT 1,
  staff TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'OPEN',
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  opening_cash REAL NOT NULL DEFAULT 0,
  cash_sales REAL NOT NULL DEFAULT 0,
  transfer_sales REAL NOT NULL DEFAULT 0,
  total_sales REAL NOT NULL DEFAULT 0,
  discount_total REAL NOT NULL DEFAULT 0,
  bill_count INTEGER NOT NULL DEFAULT 0,
  void_count INTEGER NOT NULL DEFAULT 0,
  expected_cash REAL NOT NULL DEFAULT 0,
  actual_cash REAL,
  cash_diff REAL,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shifts_seq ON shifts(shop_id, seq);
CREATE INDEX IF NOT EXISTS idx_shifts_opened ON shifts(shop_id, opened_at);

ALTER TABLE sales ADD COLUMN shift_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id);
