-- ฐานข้อมูลกลาง (Cloudflare D1)
-- seq = ลำดับการเปลี่ยนแปลงฝั่ง server ใช้เป็น cursor ตอนเครื่องดึงข้อมูล (pull)

CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL DEFAULT 'LIFETIME',
  expires_at TEXT,
  max_devices INTEGER NOT NULL DEFAULT 5,
  last_seen TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS counter (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT OR IGNORE INTO counter (k, v) VALUES ('seq', 0);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'ใบ',
  price REAL NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  min_qty INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  barcode TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_seq ON products(seq);
CREATE INDEX IF NOT EXISTS idx_products_shop_seq ON products(shop_id, seq);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);

CREATE TABLE IF NOT EXISTS shop_settings (
  shop_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (shop_id, key)
);
CREATE INDEX IF NOT EXISTS idx_shop_settings_seq ON shop_settings(shop_id, seq);

CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  receipt_no TEXT NOT NULL,
  total REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  paid REAL NOT NULL,
  change REAL NOT NULL,
  payment TEXT NOT NULL,
  cash_amount REAL NOT NULL DEFAULT 0,
  transfer_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  void_reason TEXT NOT NULL DEFAULT '',
  voided_at TEXT,
  staff TEXT NOT NULL DEFAULT '',
  shift_id TEXT NOT NULL DEFAULT '',
  void_shift_id TEXT NOT NULL DEFAULT '', -- กะที่คืนเงิน เมื่อยกเลิกบิลหลังกะเดิมปิดแล้ว
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sales_seq ON sales(shop_id, seq);
CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(shop_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id);
CREATE INDEX IF NOT EXISTS idx_sales_void_shift ON sales(void_shift_id);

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
  actual_transfer REAL, -- เงินโอนที่ตรวจได้ตอนปิดกะ (NULL = ไม่ได้กรอก)
  cash_diff REAL,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shifts_seq ON shifts(shop_id, seq);
CREATE INDEX IF NOT EXISTS idx_shifts_opened ON shifts(shop_id, opened_at);

-- เวลาเข้า-ออกงานที่เจ้าของแก้ ใช้คิดชั่วโมงพนักงานเท่านั้น (เวลาจริงอยู่ใน shifts)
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

CREATE TABLE IF NOT EXISTS sale_items (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  sale_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  name TEXT NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL,
  price REAL NOT NULL,
  qty INTEGER NOT NULL,
  subtotal REAL NOT NULL,
  created_at TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sale_items_seq ON sale_items(shop_id, seq);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);

-- ต้นทุนต่อหน่วย มีผลตั้งแต่ effective_from (เจ้าของเห็นบนเว็บเท่านั้น ไม่ sync ลงเครื่อง)
CREATE TABLE IF NOT EXISTS product_costs (
  product_id TEXT NOT NULL,
  effective_from TEXT NOT NULL,     -- YYYY-MM-DD
  shop_id TEXT NOT NULL,
  cost REAL NOT NULL,
  edited_by TEXT NOT NULL,
  edited_at TEXT NOT NULL,
  PRIMARY KEY (product_id, effective_from)
);
CREATE INDEX IF NOT EXISTS idx_product_costs_shop ON product_costs(shop_id);

CREATE TABLE IF NOT EXISTS movements (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  doc_no TEXT NOT NULL,
  type TEXT NOT NULL,
  product_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  person TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  sale_id TEXT,
  created_at TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_movements_seq ON movements(shop_id, seq);
CREATE INDEX IF NOT EXISTS idx_movements_created ON movements(shop_id, created_at);
CREATE INDEX IF NOT EXISTS idx_movements_stock ON movements(shop_id, product_id);

-- บัญชีเข้าหน้าเว็บเจ้าของ (username/password) + session
CREATE TABLE IF NOT EXISTS admin_users (
  username TEXT PRIMARY KEY,
  pass_hash TEXT NOT NULL,          -- pbkdf2$<iter>$<salt hex>$<hash hex>
  shop_id TEXT,                     -- ว่าง = แอดมินระบบ, มีค่า = บัญชีลูกค้า/พนักงาน (ใช้ร่วมกับ user_shops)
  display_name TEXT NOT NULL DEFAULT '', -- ชื่อที่แสดง (ว่าง = ใช้ username)
  parent_username TEXT NOT NULL DEFAULT '', -- ว่าง = แอดมินหรือเจ้าของร้าน, มีค่า = พนักงานที่สร้างโดยเจ้าของร้านนั้น
  allow_branch_switch INTEGER NOT NULL DEFAULT 0, -- 0 = ล็อกเครื่องผูกสาขาเดียว, 1 = อนุญาตให้สลับสาขาบนเครื่องเดิมได้
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_users_parent ON admin_users(parent_username);

-- สิทธิ์ผูกบัญชีลูกค้ากับหลายร้าน (many-to-many)
CREATE TABLE IF NOT EXISTS user_shops (
  username TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (username, shop_id)
);
CREATE INDEX IF NOT EXISTS idx_user_shops_shop ON user_shops(shop_id);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,      -- sha256 ของ session token
  username TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(username);

-- เครื่องหน้าร้าน: เชื่อมด้วย username/password แล้วได้กุญแจประจำเครื่อง + เลขเครื่องอัตโนมัติ
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,              -- device_id ที่โปรแกรมสร้างเอง (UUID)
  shop_id TEXT NOT NULL,
  device_no INTEGER NOT NULL,
  token_hash TEXT UNIQUE,           -- sha256 ของกุญแจเครื่อง (NULL = เลขที่จองไว้)
  created_by TEXT NOT NULL DEFAULT '',
  device_name TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  last_seen TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (shop_id, device_no)
);
CREATE INDEX IF NOT EXISTS idx_devices_created_by ON devices(created_by);

-- รหัสต่ออายุ (License Keys) สำหรับให้สาขากรอกในแอพ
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
