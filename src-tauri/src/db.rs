use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{Local, Utc};
use rusqlite::{
    backup::Backup, params, Connection, OptionalExtension, Transaction, TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::rounds::{
    assign_rounds, bill_day_sql, round_map_json, RoundInfo, RoundShift,
    ROUND_JOIN_SQL,
};

const SCHEMA_VERSION: i64 = 11;

/// id ของรายการกลับยอด = REVERSAL_PREFIX + id เดิม (ต้องตรงกับ server/src/index.js)
const REVERSAL_PREFIX: &str = "rev-";

/// ขนาดข้อมูลต่อการ push หนึ่งครั้ง (รูปสินค้าทำให้ 200 แถวใหญ่หลาย MB ได้)
const MAX_PUSH_BYTES: usize = 1_000_000;

/// ค่าประจำเครื่องและการ login ที่ต้องคงไว้เมื่อกู้คืนไฟล์สำรอง
const DEVICE_KEYS: &[&str] = &[
    "server_url",
    "token",
    "device_no",
    "device_id",
    "shop_id",
    "shop_code",
    "shop_label",
    "logged_in_user",
    "account_role",
    "display_names",
    "auth_required",
    "license_json",
    "license_last_time",
    "printer",
    "paper_width",
    "auto_print",
];

const NOT_A_BACKUP: &str = "ไฟล์นี้ไม่ใช่ไฟล์สำรองของ PackPOS หรือไฟล์เสียหาย";

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{suffix}", path.display()))
}

/// ลบไฟล์ฐานข้อมูลพร้อม -wal และ -shm (ไม่มีไฟล์อยู่แล้วถือว่าสำเร็จ)
fn remove_db_files(path: &Path) -> Result<(), String> {
    for ext in ["", "-wal", "-shm"] {
        if let Err(e) = std::fs::remove_file(with_suffix(path, ext)) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(e.to_string());
            }
        }
    }
    Ok(())
}

const SCHEMA_V4: &str = r#"
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT 'ใบ',
    price REAL NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    min_qty INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    stock_qty INTEGER NOT NULL DEFAULT 0,
    barcode TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sales (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL DEFAULT '',
    receipt_no TEXT NOT NULL,
    total REAL NOT NULL,
    discount REAL NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    paid REAL NOT NULL,
    change REAL NOT NULL,
    payment TEXT NOT NULL,
    cash_amount REAL NOT NULL DEFAULT 0,
    transfer_amount REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'PAID',
    void_reason TEXT NOT NULL DEFAULT '',
    voided_at TEXT,
    staff TEXT NOT NULL DEFAULT '',
    shift_id TEXT NOT NULL DEFAULT '',
    void_shift_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS shifts (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL DEFAULT '',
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
    actual_transfer REAL,
    cash_diff REAL,
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sale_items (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL DEFAULT '',
    sale_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    name TEXT NOT NULL,
    size TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL,
    price REAL NOT NULL,
    qty INTEGER NOT NULL,
    subtotal REAL NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS movements (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL DEFAULT '',
    doc_no TEXT NOT NULL,
    type TEXT NOT NULL,
    product_id TEXT NOT NULL,
    qty INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    person TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    sale_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS shop_settings (
    shop_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (shop_id, key)
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    tbl TEXT NOT NULL,
    row_id TEXT NOT NULL,
    UNIQUE (tbl, row_id)
  );
  CREATE INDEX IF NOT EXISTS idx_mov_shop_created ON movements(shop_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_mov_product ON movements(product_id);
  CREATE INDEX IF NOT EXISTS idx_sales_shop_created ON sales(shop_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id);
  CREATE INDEX IF NOT EXISTS idx_shifts_shop_opened ON shifts(shop_id, opened_at);
  CREATE INDEX IF NOT EXISTS idx_items_sale ON sale_items(sale_id);
"#;

const SHOP_DEFAULTS: &[(&str, &str)] = &[
    ("shop_name", "PackPOS"),
    ("address", ""),
    ("phone", ""),
    ("tax_id", ""),
    ("vat_mode", "NONE"),
    ("footer", "ขอบคุณค่ะ"),
    ("logo", ""),
    ("qr_image", ""),
    ("qr_label", ""),
    ("promptpay_id", ""),
    ("show_qr", "1"),
];

const LOCAL_DEFAULTS: &[(&str, &str)] = &[
    ("printer", ""),
    ("paper_width", "58"),
    ("auto_print", "1"),
];

pub const SYNC_TABLE_NAMES: &[&str] = &[
    "products",
    "shop_settings",
    "sales",
    "sale_items",
    "movements",
    "shifts",
];

fn r2(n: f64) -> f64 {
    (n * 100.0).round() / 100.0
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn now_local() -> String {
    Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

fn new_uuid() -> String {
    Uuid::new_v4().to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Product {
    pub id: String,
    pub name: String,
    pub size: String,
    pub unit: String,
    pub price: f64,
    pub sort_order: i64,
    pub min_qty: i64,
    pub active: i64,
    pub stock_qty: i64,
    pub barcode: String,
    pub category: String,
    /// ตัวรูปโหลดแยกด้วย `product_images`
    pub has_image: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveProductInput {
    pub id: Option<String>,
    pub name: String,
    pub size: Option<String>,
    pub unit: Option<String>,
    pub price: Option<f64>,
    pub min_qty: Option<i64>,
    pub sort_order: Option<i64>,
    pub barcode: Option<String>,
    pub category: Option<String>,
    pub image: Option<String>,
}

/// แก้สินค้าหลายตัวพร้อมกัน ช่องที่เป็น None คงค่าเดิม
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ProductPatch {
    pub id: String,
    pub price: Option<f64>,
    pub unit: Option<String>,
    pub min_qty: Option<i64>,
    pub category: Option<String>,
    pub active: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Movement {
    pub id: String,
    pub shop_id: String,
    pub doc_no: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub product_id: String,
    pub qty: i64,
    pub balance_after: i64,
    pub person: String,
    pub note: String,
    pub sale_id: Option<String>,
    pub created_at: String,
    pub name: String,
    pub size: String,
    pub unit: String,
    /// false = ถูกกลับยอดแล้ว หรือเป็นรายการกลับยอดเอง
    #[serde(default)]
    pub can_reverse: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AddMovementInput {
    #[serde(rename = "type")]
    pub kind: String,
    pub product_id: String,
    pub qty: i64,
    pub person: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MovementFilter {
    pub from: Option<String>,
    pub to: Option<String>,
    pub product_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaleItem {
    pub id: String,
    pub shop_id: String,
    pub sale_id: String,
    pub product_id: String,
    pub name: String,
    pub size: String,
    pub unit: String,
    pub price: f64,
    pub qty: i64,
    pub subtotal: f64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sale {
    pub id: String,
    pub shop_id: String,
    pub receipt_no: String,
    pub total: f64,
    pub discount: f64,
    pub note: String,
    pub paid: f64,
    pub change: f64,
    pub payment: String,
    pub cash_amount: f64,
    pub transfer_amount: f64,
    pub status: String,
    pub void_reason: String,
    pub voided_at: Option<String>,
    pub staff: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<SaleItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items_text: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateSaleItemInput {
    pub product_id: String,
    pub qty: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateSaleInput {
    pub items: Vec<CreateSaleItemInput>,
    pub payment: Option<String>,
    pub paid: Option<f64>,
    pub cash_amount: Option<f64>,
    pub transfer_amount: Option<f64>,
    pub discount: Option<f64>,
    pub note: Option<String>,
    pub staff: Option<String>,
}

/// บิล `s` ที่ไม่มีกะในเครื่องนี้ (บิลจากแอปรุ่นก่อนมีระบบกะ)
const NO_SHIFT_SQL: &str = "NOT EXISTS (SELECT 1 FROM shifts x WHERE x.id = s.shift_id)";

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SalesFilter {
    /// บิลของกะเดียว (ไม่สนช่วงวัน) ถ้าเป็นค่าว่าง = บิลที่ไม่มีกะในช่วงวันที่เลือก
    pub shift_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub status: Option<String>,
    pub q: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SalesSummary {
    pub bills: i64,
    pub total: f64,
    pub discount: f64,
    pub cash: f64,
    pub transfer: f64,
    pub voided: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SalesItemSummaryRow {
    pub name: String,
    pub size: String,
    pub unit: String,
    pub qty: i64,
    pub subtotal: f64,
}

/// กะที่เลือกดูได้ในหน้าประวัติบิล (`id` ว่าง = บิลที่ไม่มีกะของวันนั้น)
#[derive(Debug, Clone, Serialize)]
pub struct HistoryShift {
    pub id: String,
    pub staff: String,
    pub device_no: i64,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub bills: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryDay {
    pub day: String,
    pub shifts: Vec<HistoryShift>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Shift {
    pub id: String,
    pub shop_id: String,
    pub device_no: i64,
    pub staff: String,
    pub status: String,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub opening_cash: f64,
    pub cash_sales: f64,
    pub transfer_sales: f64,
    pub total_sales: f64,
    pub discount_total: f64,
    pub bill_count: i64,
    pub void_count: i64,
    pub expected_cash: f64,
    pub actual_cash: Option<f64>,
    pub cash_diff: Option<f64>,
    /// เงินโอนที่ตรวจได้ตอนปิดกะ (None = ไม่ได้กรอก)
    #[serde(default)]
    pub actual_transfer: Option<f64>,
    pub note: String,
    pub updated_at: String,
    #[serde(default)]
    pub stock_in_count: i64,
    #[serde(default)]
    pub stock_in_qty: i64,
    #[serde(default)]
    pub stock_out_count: i64,
    #[serde(default)]
    pub stock_out_qty: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OpenShiftInput {
    pub staff: String,
    pub opening_cash: Option<f64>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CloseShiftInput {
    pub shift_id: String,
    pub actual_cash: Option<f64>,
    #[serde(default)]
    pub actual_transfer: Option<f64>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncConfig {
    pub server_url: String,
    pub token: String,
    pub device_no: String,
    pub device_id: String,
    pub shop_id: String,
    pub shop_code: String,
    pub shop_label: String,
    pub logged_in_user: String,
    pub account_role: String,
    pub last_sync: String,
    pub last_error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShopInfo {
    #[serde(default)]
    pub id: String,
    pub code: String,
    pub name: String,
}

pub struct PendingBatch {
    pub changes: Map<String, Value>,
    pub max_seq: i64,
    pub count: usize,
}

pub struct Db {
    pub path: PathBuf,
    conn: Connection,
}

impl Db {
    pub fn open(path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("สร้างโฟลเดอร์ฐานข้อมูลไม่ได้: {e}"))?;
        }
        let conn = Connection::open(&path).map_err(|e| format!("เปิดฐานข้อมูลไม่ได้: {e}"))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| format!("ตั้งค่า WAL ไม่สำเร็จ: {e}"))?;
        let mut me = Self { path, conn };
        me.migrate()?;
        Ok(me)
    }

    /// ปิด file handle ของ SQLite บนดิสก์ก่อนลบ/กู้คืนไฟล์ (จำเป็นบน Windows เพื่อไม่ให้ติด file lock)
    pub fn close_file(&mut self) -> Result<(), String> {
        let dummy = Connection::open_in_memory()
            .map_err(|e| format!("ปิดฐานข้อมูลชั่วคราวไม่สำเร็จ: {e}"))?;
        let old = std::mem::replace(&mut self.conn, dummy);
        drop(old);
        Ok(())
    }

    pub fn reopen(&mut self) -> Result<(), String> {
        let conn = Connection::open(&self.path).map_err(|e| format!("เปิดฐานข้อมูลไม่ได้: {e}"))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| format!("ตั้งค่า WAL ไม่สำเร็จ: {e}"))?;
        self.conn = conn;
        self.migrate()?;
        Ok(())
    }

    fn migrate(&mut self) -> Result<(), String> {
        let version: i64 = self
            .conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap_or(0);
        if version >= SCHEMA_VERSION {
            return Ok(());
        }
        if version < 3 {
            self.conn
                .execute_batch(SCHEMA_V4)
                .map_err(|e| format!("สร้างตารางไม่สำเร็จ: {e}"))?;
        } else {
            if version == 3 {
                let mut stmt = self
                    .conn
                    .prepare("PRAGMA table_info(sales)")
                    .map_err(|e| e.to_string())?;
                let cols: Vec<String> = stmt
                    .query_map([], |r| r.get::<_, String>(1))
                    .map_err(|e| e.to_string())?
                    .filter_map(Result::ok)
                    .collect();
                if !cols.iter().any(|c| c == "discount") {
                    self.conn
                        .execute("ALTER TABLE sales ADD COLUMN discount REAL NOT NULL DEFAULT 0", [])
                        .map_err(|e| e.to_string())?;
                }
                if !cols.iter().any(|c| c == "note") {
                    self.conn
                        .execute("ALTER TABLE sales ADD COLUMN note TEXT NOT NULL DEFAULT ''", [])
                        .map_err(|e| e.to_string())?;
                }
            }
            if version < 5 {
                let mut stmt = self
                    .conn
                    .prepare("PRAGMA table_info(products)")
                    .map_err(|e| e.to_string())?;
                let cols: Vec<String> = stmt
                    .query_map([], |r| r.get::<_, String>(1))
                    .map_err(|e| e.to_string())?
                    .filter_map(Result::ok)
                    .collect();
                if !cols.iter().any(|c| c == "barcode") {
                    self.conn
                        .execute("ALTER TABLE products ADD COLUMN barcode TEXT NOT NULL DEFAULT ''", [])
                        .map_err(|e| e.to_string())?;
                }
            }
            if version < 6 {
                let mut stmt = self
                    .conn
                    .prepare("PRAGMA table_info(sales)")
                    .map_err(|e| e.to_string())?;
                let cols: Vec<String> = stmt
                    .query_map([], |r| r.get::<_, String>(1))
                    .map_err(|e| e.to_string())?
                    .filter_map(Result::ok)
                    .collect();
                if !cols.iter().any(|c| c == "shift_id") {
                    self.conn
                        .execute("ALTER TABLE sales ADD COLUMN shift_id TEXT NOT NULL DEFAULT ''", [])
                        .map_err(|e| e.to_string())?;
                }
                self.conn
                    .execute_batch(
                        "CREATE TABLE IF NOT EXISTS shifts (
                          id TEXT PRIMARY KEY,
                          shop_id TEXT NOT NULL DEFAULT '',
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
                          updated_at TEXT NOT NULL
                        );",
                    )
                    .map_err(|e| e.to_string())?;
            }
            if version < 7 {
                let mut stmt = self
                    .conn
                    .prepare("PRAGMA table_info(products)")
                    .map_err(|e| e.to_string())?;
                let cols: Vec<String> = stmt
                    .query_map([], |r| r.get::<_, String>(1))
                    .map_err(|e| e.to_string())?
                    .filter_map(Result::ok)
                    .collect();
                if !cols.iter().any(|c| c == "category") {
                    self.conn
                        .execute(
                            "ALTER TABLE products ADD COLUMN category TEXT NOT NULL DEFAULT ''",
                            [],
                        )
                        .map_err(|e| e.to_string())?;
                }
            }
            if version < 8 {
                let mut stmt = self
                    .conn
                    .prepare("PRAGMA table_info(sales)")
                    .map_err(|e| e.to_string())?;
                let cols: Vec<String> = stmt
                    .query_map([], |r| r.get::<_, String>(1))
                    .map_err(|e| e.to_string())?
                    .filter_map(Result::ok)
                    .collect();
                if !cols.iter().any(|c| c == "cash_amount") {
                    self.conn
                        .execute(
                            "ALTER TABLE sales ADD COLUMN cash_amount REAL NOT NULL DEFAULT 0",
                            [],
                        )
                        .map_err(|e| e.to_string())?;
                }
                if !cols.iter().any(|c| c == "transfer_amount") {
                    self.conn
                        .execute(
                            "ALTER TABLE sales ADD COLUMN transfer_amount REAL NOT NULL DEFAULT 0",
                            [],
                        )
                        .map_err(|e| e.to_string())?;
                }
            }
            if version < 9 {
                let mut stmt = self
                    .conn
                    .prepare("PRAGMA table_info(products)")
                    .map_err(|e| e.to_string())?;
                let cols: Vec<String> = stmt
                    .query_map([], |r| r.get::<_, String>(1))
                    .map_err(|e| e.to_string())?
                    .filter_map(Result::ok)
                    .collect();
                if !cols.iter().any(|c| c == "image") {
                    self.conn
                        .execute(
                            "ALTER TABLE products ADD COLUMN image TEXT NOT NULL DEFAULT ''",
                            [],
                        )
                        .map_err(|e| e.to_string())?;
                }
                // แอปรุ่นก่อนไม่ได้เก็บหมวดและรูป ต้องดึงสินค้าใหม่ ไม่งั้นแก้สินค้าแล้วจะส่งค่าว่างไปทับ
                self.set_cursor("products", 0)?;
            }
            if version < 10 {
                let exists: bool = self
                    .conn
                    .query_row(
                        "SELECT EXISTS (SELECT 1 FROM pragma_table_info('sales') WHERE name = 'void_shift_id')",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !exists {
                    self.conn
                        .execute(
                            "ALTER TABLE sales ADD COLUMN void_shift_id TEXT NOT NULL DEFAULT ''",
                            [],
                        )
                        .map_err(|e| e.to_string())?;
                }
            }
            if version < 11 {
                let exists: bool = self
                    .conn
                    .query_row(
                        "SELECT EXISTS (SELECT 1 FROM pragma_table_info('shifts') WHERE name = 'actual_transfer')",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !exists {
                    self.conn
                        .execute("ALTER TABLE shifts ADD COLUMN actual_transfer REAL", [])
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        let _ = self
            .conn
            .execute("CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode)", []);
        let _ = self
            .conn
            .execute("CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id)", []);
        let _ = self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_shifts_shop_opened ON shifts(shop_id, opened_at)",
            [],
        );
        self.conn
            .pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(|e| e.to_string())?;
        self.recompute_stock()?;
        Ok(())
    }

    pub fn get_local(&self, key: &str, fallback: &str) -> String {
        self.conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .ok()
            .flatten()
            .unwrap_or_else(|| fallback.to_string())
    }

    pub fn set_local(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn is_staff(&self) -> bool {
        self.get_local("account_role", "") == "staff"
    }

    fn assert_owner(&self, action: &str) -> Result<(), String> {
        if self.is_staff() {
            return Err(format!("เฉพาะเจ้าของร้านเท่านั้นที่{action}ได้"));
        }
        Ok(())
    }

    pub fn shop_id(&self) -> String {
        self.get_local("shop_id", "")
    }

    /// ทำทุกคำสั่งใน `f` เป็น transaction เดียว: สำเร็จทั้งหมด หรือไม่เกิดอะไรเลย (เรียกซ้อนกันได้)
    pub fn tx<T>(&self, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        if !self.conn.is_autocommit() {
            return f();
        }
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let out = f()?; // ถ้า error ตัวแปร tx ถูก drop แล้ว rollback ให้เอง
        tx.commit().map_err(|e| format!("บันทึกข้อมูลไม่สำเร็จ: {e}"))?;
        Ok(out)
    }

    fn enqueue(&self, tbl: &str, row_id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO outbox (tbl, row_id) VALUES (?1, ?2)",
                params![tbl, row_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn recompute_stock(&self) -> Result<(), String> {
        let sid = self.shop_id();
        self.conn
            .execute(
                "UPDATE products SET stock_qty = COALESCE((SELECT SUM(qty) FROM movements WHERE movements.product_id = products.id AND movements.shop_id = ?1), 0)",
                [sid],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn next_no(&self, table: &str, kind: &str) -> Result<String, String> {
        let col = if table == "sales" { "receipt_no" } else { "doc_no" };
        let code = self.get_local("shop_code", "");
        let dev = self.get_local("device_no", "1");
        let prefix = if code.is_empty() {
            kind.to_string()
        } else {
            format!("{code}{dev}-{kind}")
        };
        let like = format!("{prefix}-%");
        let start_idx = (prefix.len() + 2) as i64;
        let sql = format!(
            "SELECT MAX(CAST(substr({col}, ?1) AS INTEGER)) FROM {table} WHERE {col} LIKE ?2 AND shop_id = ?3"
        );
        let max_n: Option<i64> = self
            .conn
            .query_row(&sql, params![start_idx, like, self.shop_id()], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        Ok(format!("{prefix}-{:06}", max_n.unwrap_or(0) + 1))
    }

    // ---------- products ----------
    pub fn list_products(&self, include_inactive: bool) -> Result<Vec<Product>, String> {
        let sql = if include_inactive {
            "SELECT id,name,size,unit,price,sort_order,min_qty,active,stock_qty,barcode,category,image != '',updated_at FROM products WHERE active >= 0 ORDER BY name, size"
        } else {
            "SELECT id,name,size,unit,price,sort_order,min_qty,active,stock_qty,barcode,category,image != '',updated_at FROM products WHERE active = 1 ORDER BY name, size"
        };
        let mut stmt = self.conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Product {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    size: r.get(2)?,
                    unit: r.get(3)?,
                    price: r.get(4)?,
                    sort_order: r.get(5)?,
                    min_qty: r.get(6)?,
                    active: r.get(7)?,
                    stock_qty: r.get(8)?,
                    barcode: r.get(9)?,
                    category: r.get(10)?,
                    has_image: r.get(11)?,
                    updated_at: r.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    /// รูปของสินค้าที่ขอ เฉพาะตัวที่มีรูป
    pub fn product_images(&self, ids: &[String]) -> Result<HashMap<String, String>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT image FROM products WHERE id = ?1 AND image != ''")
            .map_err(|e| e.to_string())?;
        let mut out = HashMap::new();
        for id in ids {
            let image: Option<String> =
                stmt.query_row([id], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
            if let Some(image) = image {
                out.insert(id.clone(), image);
            }
        }
        Ok(out)
    }

    pub fn save_product(&self, p: SaveProductInput) -> Result<String, String> {
        self.assert_owner("แก้สินค้า")?;
        self.tx(|| self.save_product_in_tx(p))
    }

    fn save_product_in_tx(&self, p: SaveProductInput) -> Result<String, String> {
        let name = p.name.trim().to_string();
        if name.is_empty() {
            return Err("กรุณาใส่ชื่อสินค้า".to_string());
        }
        let price = r2(p.price.unwrap_or(0.0));
        if !price.is_finite() || price < 0.0 {
            return Err("ราคาไม่ถูกต้อง".to_string());
        }
        let id = p.id.filter(|s| !s.is_empty()).unwrap_or_else(new_uuid);
        let size = p.size.unwrap_or_default().trim().to_string();
        let unit_raw = p.unit.unwrap_or_else(|| "ชิ้น".to_string());
        let unit = if unit_raw.trim().is_empty() {
            "ชิ้น".to_string()
        } else {
            unit_raw.trim().to_string()
        };
        let min_qty = p.min_qty.unwrap_or(0).max(0);
        let sort_order = p.sort_order.unwrap_or(0);
        let barcode = p.barcode.unwrap_or_default().trim().to_string();
        let category = p.category.unwrap_or_default().trim().to_string();
        let image = p.image.unwrap_or_default().trim().to_string();
        let updated_at = now_iso();

        self.conn
            .execute(
                "INSERT INTO products (id,name,size,unit,price,min_qty,sort_order,barcode,category,image,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
                 ON CONFLICT(id) DO UPDATE SET name=?2, size=?3, unit=?4, price=?5, min_qty=?6, sort_order=?7, barcode=?8, category=?9, image=?10, updated_at=?11",
                params![id, name, size, unit, price, min_qty, sort_order, barcode, category, image, updated_at],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("products", &id)?;
        Ok(id)
    }

    /// แก้หลายตัวใน transaction เดียว ถ้าตัวใดผิดจะไม่เปลี่ยนเลยสักตัว
    pub fn update_products(&self, patches: Vec<ProductPatch>) -> Result<(), String> {
        self.assert_owner("แก้สินค้า")?;
        self.tx(|| {
            let updated_at = now_iso();
            for p in &patches {
                let price = p.price.map(r2);
                if price.is_some_and(|v| !v.is_finite() || v < 0.0) {
                    return Err("ราคาไม่ถูกต้อง".to_string());
                }
                if p.min_qty.is_some_and(|v| v < 0) {
                    return Err("จุดแจ้งเตือนต้องไม่ติดลบ".to_string());
                }
                let unit = p.unit.as_deref().map(str::trim);
                if unit == Some("") {
                    return Err("กรุณาใส่หน่วย".to_string());
                }
                let changed = self
                    .conn
                    .execute(
                        "UPDATE products SET price = COALESCE(?1, price), unit = COALESCE(?2, unit),
                           min_qty = COALESCE(?3, min_qty), category = COALESCE(?4, category),
                           active = COALESCE(?5, active), updated_at = ?6
                         WHERE id = ?7 AND active >= 0",
                        params![price, unit, p.min_qty, p.category.as_deref().map(str::trim), p.active, updated_at, p.id],
                    )
                    .map_err(|e| e.to_string())?;
                if changed == 0 {
                    return Err("มีสินค้าที่ถูกลบไปแล้ว กรุณาเปิดหน้าต่างนี้ใหม่".to_string());
                }
                self.enqueue("products", &p.id)?;
            }
            Ok(())
        })
    }

    pub fn set_product_active(&self, id: &str, active: bool) -> Result<(), String> {
        self.assert_owner("เปิดหรือปิดขายสินค้า")?;
        self.tx(|| self.set_product_active_in_tx(id, active))
    }

    fn set_product_active_in_tx(&self, id: &str, active: bool) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE products SET active = ?1, updated_at = ?2 WHERE id = ?3",
                params![if active { 1 } else { 0 }, now_iso(), id],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("products", id)?;
        Ok(())
    }

    pub fn delete_product(&self, id: &str) -> Result<(), String> {
        self.assert_owner("ลบสินค้า")?;
        self.tx(|| self.delete_product_in_tx(id))
    }

    fn delete_product_in_tx(&self, id: &str) -> Result<(), String> {
        let changed = self
            .conn
            .execute(
                "UPDATE products SET active = -1, updated_at = ?1 WHERE id = ?2 AND active >= 0",
                params![now_iso(), id],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err("ไม่พบสินค้านี้".to_string());
        }
        self.enqueue("products", id)?;
        Ok(())
    }

    /// "ลบ" รายการสต๊อก = เพิ่มรายการกลับยอด ไม่ลบแถวเดิม เพราะเครื่องอื่นรับรู้ได้เฉพาะแถวที่เพิ่มเข้ามา
    pub fn delete_movement(&self, id: &str) -> Result<(), String> {
        self.assert_owner("กลับยอดรายการสต๊อก")?;
        self.tx(|| {
            let mv = self
                .get_movement(id)?
                .ok_or_else(|| "ไม่พบรายการความเคลื่อนไหวนี้".to_string())?;
            if !matches!(mv.kind.as_str(), "IN" | "OUT" | "ADJUST") {
                return Err(
                    "ลบได้เฉพาะรายการรับเข้า / เบิกออก / ปรับสต๊อกเท่านั้น (รายการขายให้ยกเลิกที่หน้าบิล)"
                        .to_string(),
                );
            }
            if !mv.can_reverse {
                return Err("รายการนี้ถูกกลับยอดไปแล้ว".to_string());
            }
            self.insert_movement_once(
                &format!("{REVERSAL_PREFIX}{id}"),
                &mv.doc_no,
                "ADJUST",
                &mv.product_id,
                -mv.qty,
                self.stock_of(&mv.product_id)? - mv.qty,
                &self.get_local("logged_in_user", ""),
                &format!("กลับยอดรายการ {}", mv.doc_no),
                None,
                &now_local(),
            )?;
            self.recompute_stock()
        })
    }

    fn stock_of(&self, product_id: &str) -> Result<i64, String> {
        Ok(self
            .conn
            .query_row("SELECT stock_qty FROM products WHERE id = ?1", [product_id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(0))
    }

    // ---------- movements ----------
    fn insert_movement(
        &self,
        doc_no: &str,
        kind: &str,
        product_id: &str,
        qty: i64,
        balance_after: i64,
        person: &str,
        note: &str,
        sale_id: Option<&str>,
        created_at: &str,
    ) -> Result<String, String> {
        let id = new_uuid();
        self.insert_movement_once(
            &id, doc_no, kind, product_id, qty, balance_after, person, note, sale_id, created_at,
        )?;
        Ok(id)
    }

    /// บันทึกรายการด้วย id ที่กำหนดเอง คืน false ถ้ามี id นี้อยู่แล้ว (ใช้กันการคืนสต๊อกหรือกลับยอดซ้ำ)
    #[allow(clippy::too_many_arguments)]
    fn insert_movement_once(
        &self,
        id: &str,
        doc_no: &str,
        kind: &str,
        product_id: &str,
        qty: i64,
        balance_after: i64,
        person: &str,
        note: &str,
        sale_id: Option<&str>,
        created_at: &str,
    ) -> Result<bool, String> {
        let sid = self.shop_id();
        let added = self
            .conn
            .execute(
                "INSERT INTO movements (id,shop_id,doc_no,type,product_id,qty,balance_after,person,note,sale_id,created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) ON CONFLICT(id) DO NOTHING",
                params![id, sid, doc_no, kind, product_id, qty, balance_after, person, note, sale_id, created_at],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("movements", id)?;
        Ok(added > 0)
    }

    pub fn get_movement(&self, id: &str) -> Result<Option<Movement>, String> {
        let sql = "SELECT m.id,m.shop_id,m.doc_no,m.type,m.product_id,m.qty,m.balance_after,m.person,m.note,m.sale_id,m.created_at,
                   COALESCE(p.name,'(ไม่พบสินค้า)'), COALESCE(p.size,''), COALESCE(p.unit,''),
                   (m.id NOT LIKE 'rev-%' AND NOT EXISTS (SELECT 1 FROM movements r WHERE r.id = 'rev-' || m.id))
                   FROM movements m LEFT JOIN products p ON p.id = m.product_id WHERE m.id = ?1";
        self.conn
            .query_row(sql, [id], |r| {
                Ok(Movement {
                    id: r.get(0)?,
                    shop_id: r.get(1)?,
                    doc_no: r.get(2)?,
                    kind: r.get(3)?,
                    product_id: r.get(4)?,
                    qty: r.get(5)?,
                    balance_after: r.get(6)?,
                    person: r.get(7)?,
                    note: r.get(8)?,
                    sale_id: r.get(9)?,
                    created_at: r.get(10)?,
                    name: r.get(11)?,
                    size: r.get(12)?,
                    unit: r.get(13)?,
                    can_reverse: r.get(14)?,
                })
            })
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn add_movement(&self, m: AddMovementInput) -> Result<Movement, String> {
        if m.kind == "ADJUST" {
            self.assert_owner("ปรับยอดสต๊อก")?;
        }
        self.tx(|| self.add_movement_in_tx(m))
    }

    fn add_movement_in_tx(&self, m: AddMovementInput) -> Result<Movement, String> {
        let prefix = match m.kind.as_str() {
            "IN" => "IN",
            "OUT" => "OUT",
            "ADJUST" => "ADJ",
            _ => return Err("ประเภทรายการไม่ถูกต้อง".to_string()),
        };
        let (stock_qty, unit): (i64, String) = self
            .conn
            .query_row(
                "SELECT stock_qty, unit FROM products WHERE id = ?1",
                [&m.product_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "ไม่พบสินค้า".to_string())?;

        if m.qty < 0 || (m.kind != "ADJUST" && m.qty == 0) {
            return Err("จำนวนไม่ถูกต้อง".to_string());
        }

        let delta = match m.kind.as_str() {
            "IN" => m.qty,
            "OUT" => {
                if m.qty > stock_qty {
                    return Err(format!("สต๊อกไม่พอ (คงเหลือ {stock_qty} {unit})"));
                }
                -m.qty
            }
            _ => {
                let d = m.qty - stock_qty;
                if d == 0 {
                    return Err("ยอดเท่าเดิม ไม่ต้องปรับ".to_string());
                }
                d
            }
        };

        let balance = stock_qty + delta;
        self.conn
            .execute(
                "UPDATE products SET stock_qty = ?1 WHERE id = ?2",
                params![balance, m.product_id],
            )
            .map_err(|e| e.to_string())?;
        let doc_no = self.next_no("movements", prefix)?;
        let id = self.insert_movement(
            &doc_no,
            &m.kind,
            &m.product_id,
            delta,
            balance,
            m.person.as_deref().unwrap_or("").trim(),
            m.note.as_deref().unwrap_or("").trim(),
            None,
            &now_local(),
        )?;
        self.get_movement(&id)?
            .ok_or_else(|| "ไม่สามารถอ่านรายการที่บันทึกได้".to_string())
    }

    pub fn list_movements(&self, f: MovementFilter) -> Result<Vec<Movement>, String> {
        let mut conds = vec!["m.shop_id = ?1".to_string()];
        let mut binds: Vec<String> = vec![self.shop_id()];
        if let Some(from) = f.from.filter(|s| !s.is_empty()) {
            binds.push(from);
            conds.push(format!("date(m.created_at) >= date(?{})", binds.len()));
        }
        if let Some(to) = f.to.filter(|s| !s.is_empty()) {
            binds.push(to);
            conds.push(format!("date(m.created_at) <= date(?{})", binds.len()));
        }
        if let Some(pid) = f.product_id.filter(|s| !s.is_empty()) {
            binds.push(pid);
            conds.push(format!("m.product_id = ?{}", binds.len()));
        }
        if let Some(kind) = f.kind.filter(|s| !s.is_empty()) {
            binds.push(kind);
            conds.push(format!("m.type = ?{}", binds.len()));
        }
        let sql = format!(
            "SELECT m.id,m.shop_id,m.doc_no,m.type,m.product_id,m.qty,m.balance_after,m.person,m.note,m.sale_id,m.created_at,
             COALESCE(p.name,'(ไม่พบสินค้า)'), COALESCE(p.size,''), COALESCE(p.unit,''),
             (m.id NOT LIKE 'rev-%' AND NOT EXISTS (SELECT 1 FROM movements r WHERE r.id = 'rev-' || m.id))
             FROM movements m LEFT JOIN products p ON p.id = m.product_id
             WHERE {} ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1000",
            conds.join(" AND ")
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_refs: Vec<&dyn rusqlite::ToSql> =
            binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
        let rows = stmt
            .query_map(params_refs.as_slice(), |r| {
                Ok(Movement {
                    id: r.get(0)?,
                    shop_id: r.get(1)?,
                    doc_no: r.get(2)?,
                    kind: r.get(3)?,
                    product_id: r.get(4)?,
                    qty: r.get(5)?,
                    balance_after: r.get(6)?,
                    person: r.get(7)?,
                    note: r.get(8)?,
                    sale_id: r.get(9)?,
                    created_at: r.get(10)?,
                    name: r.get(11)?,
                    size: r.get(12)?,
                    unit: r.get(13)?,
                    can_reverse: r.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    // ---------- sales ----------
    pub fn create_sale(&self, s: CreateSaleInput) -> Result<Sale, String> {
        self.tx(|| self.create_sale_in_tx(s))
    }

    fn create_sale_in_tx(&self, s: CreateSaleInput) -> Result<Sale, String> {
        if s.items.is_empty() {
            return Err("ยังไม่มีสินค้าในตะกร้า".to_string());
        }
        let mut merged: Vec<(String, i64)> = Vec::new();
        for it in s.items {
            if it.qty <= 0 {
                return Err("จำนวนไม่ถูกต้อง".to_string());
            }
            if let Some(pos) = merged.iter().position(|(id, _)| id == &it.product_id) {
                merged[pos].1 += it.qty;
            } else {
                merged.push((it.product_id, it.qty));
            }
        }

        let mut lines: Vec<(Product, i64, f64)> = Vec::new();
        for (pid, qty) in merged {
            let p: Product = self
                .conn
                .query_row(
                    "SELECT id,name,size,unit,price,sort_order,min_qty,active,stock_qty,barcode,category,image != '',updated_at FROM products WHERE id = ?1",
                    [&pid],
                    |r| {
                        Ok(Product {
                            id: r.get(0)?,
                            name: r.get(1)?,
                            size: r.get(2)?,
                            unit: r.get(3)?,
                            price: r.get(4)?,
                            sort_order: r.get(5)?,
                            min_qty: r.get(6)?,
                            active: r.get(7)?,
                            stock_qty: r.get(8)?,
                            barcode: r.get(9)?,
                            category: r.get(10)?,
                            has_image: r.get(11)?,
                            updated_at: r.get(12)?,
                        })
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "มีสินค้าที่ไม่พบหรือปิดใช้งานแล้ว".to_string())?;
            if p.active != 1 {
                return Err("มีสินค้าที่ไม่พบหรือปิดใช้งานแล้ว".to_string());
            }
            if qty > p.stock_qty {
                let label = if p.size.is_empty() {
                    p.name.clone()
                } else {
                    format!("{} เบอร์ {}", p.name, p.size)
                };
                return Err(format!("{label} สต๊อกไม่พอ (คงเหลือ {} {})", p.stock_qty, p.unit));
            }
            let subtotal = r2(p.price * qty as f64);
            lines.push((p, qty, subtotal));
        }

        let subtotal_sum = r2(lines.iter().map(|(_, _, sub)| *sub).sum());
        let discount = r2(s.discount.unwrap_or(0.0).max(0.0));
        if !discount.is_finite() || discount > subtotal_sum {
            return Err("ส่วนลดมากกว่ายอดสินค้าไม่ได้".to_string());
        }
        let after_discount = r2(subtotal_sum - discount);
        let vat_mode = self
            .get_shop_setting("vat_mode")
            .unwrap_or_else(|| "NONE".to_string());
        let total = if vat_mode == "EXCLUDED" {
            r2(after_discount * 1.07)
        } else {
            after_discount
        };

        let payment = match s.payment.as_deref() {
            Some("TRANSFER") => "TRANSFER",
            Some("MIXED") => "MIXED",
            _ => "CASH",
        };
        let (paid, change, cash_amount, transfer_amount) = if payment == "TRANSFER" {
            (total, 0.0, 0.0, total)
        } else if payment == "MIXED" {
            let transfer_amt = r2(s.transfer_amount.unwrap_or(0.0).max(0.0));
            if !transfer_amt.is_finite() || transfer_amt <= 0.0 || transfer_amt >= total {
                return Err("กรุณาระบุยอดโอนให้มากกว่า 0 และน้อยกว่ายอดรวมสุทธิ".to_string());
            }
            let cash_needed = r2(total - transfer_amt);
            let cash_tendered = r2(s.cash_amount.or(s.paid).unwrap_or(cash_needed));
            if !cash_tendered.is_finite() || cash_tendered + 0.001 < cash_needed {
                return Err("รับเงินสดไม่พอสำหรับยอดที่เหลือ".to_string());
            }
            let total_paid = r2(cash_tendered + transfer_amt);
            let chg = r2((total_paid - total).max(0.0));
            (total_paid, chg, cash_needed, transfer_amt)
        } else {
            let p_val = r2(s.paid.unwrap_or(0.0));
            if !p_val.is_finite() || p_val + 0.001 < total {
                return Err("รับเงินไม่พอ".to_string());
            }
            (p_val, r2((p_val - total).max(0.0)), total, 0.0)
        };

        let sale_id = new_uuid();
        let sid = self.shop_id();
        let staff = s.staff.unwrap_or_default().trim().to_string();
        let shift_id = self.ensure_shift(&staff)?.id;
        let receipt_no = self.next_no("sales", "R")?;
        let note = s.note.unwrap_or_default().trim().to_string();
        let created_at = now_local();
        let updated_at = now_iso();

        self.conn
            .execute(
                "INSERT INTO sales (id,shop_id,receipt_no,total,discount,note,paid,change,payment,cash_amount,transfer_amount,staff,shift_id,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
                params![
                    sale_id,
                    sid,
                    receipt_no,
                    total,
                    discount,
                    note,
                    paid,
                    change,
                    payment,
                    cash_amount,
                    transfer_amount,
                    staff,
                    shift_id,
                    created_at,
                    updated_at
                ],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("sales", &sale_id)?;

        for (p, qty, subtotal) in lines {
            let item_id = new_uuid();
            self.conn
                .execute(
                    "INSERT INTO sale_items (id,shop_id,sale_id,product_id,name,size,unit,price,qty,subtotal,created_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                    params![
                        item_id, sid, sale_id, p.id, p.name, p.size, p.unit, p.price, qty,
                        subtotal, created_at
                    ],
                )
                .map_err(|e| e.to_string())?;
            self.enqueue("sale_items", &item_id)?;
            let balance = p.stock_qty - qty;
            self.conn
                .execute(
                    "UPDATE products SET stock_qty = ?1 WHERE id = ?2",
                    params![balance, p.id],
                )
                .map_err(|e| e.to_string())?;
            self.insert_movement(
                &receipt_no,
                "SALE",
                &p.id,
                -qty,
                balance,
                "",
                "",
                Some(&sale_id),
                &created_at,
            )?;
        }

        self.get_sale(&sale_id)?
            .ok_or_else(|| "ไม่พบบิลที่สร้าง".to_string())
    }

    pub fn void_sale(&self, id: &str, reason: &str) -> Result<Sale, String> {
        self.assert_owner("ยกเลิกบิล")?;
        self.tx(|| self.void_sale_in_tx(id, reason))
    }

    /// กะที่ต้องหักเงินคืนของบิลนี้: ถ้ากะเดิมยังเปิดอยู่ ยอดลดเองจึงคืนค่าว่าง
    /// ถ้าปิดไปแล้วให้หักจากกะปัจจุบัน เพราะเงินออกจากลิ้นชักตอนนี้ และยอดกะเดิมนับไปแล้ว
    fn shift_for_refund(&self, sale: &Sale) -> Result<String, String> {
        let still_open: bool = self
            .conn
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM sales s JOIN shifts sh ON sh.id = s.shift_id
                 WHERE s.id = ?1 AND sh.status = 'OPEN')",
                [&sale.id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if still_open {
            return Ok(String::new());
        }
        let shift = self.ensure_shift("")?;
        let refund = format!("คืนเงินบิล {} ของกะก่อน {:.2} บาท", sale.receipt_no, sale.total);
        let note = if shift.note.is_empty() {
            refund
        } else {
            format!("{} | {refund}", shift.note)
        };
        self.conn
            .execute(
                "UPDATE shifts SET note = ?1, updated_at = ?2 WHERE id = ?3",
                params![note, now_iso(), shift.id],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("shifts", &shift.id)?;
        Ok(shift.id)
    }

    fn void_sale_in_tx(&self, id: &str, reason: &str) -> Result<Sale, String> {
        let sale = self
            .get_sale(id)?
            .ok_or_else(|| "ไม่พบบิล".to_string())?;
        if sale.status == "VOID" {
            return Err("บิลนี้ถูกยกเลิกไปแล้ว".to_string());
        }
        let note = reason.trim();
        let refund_shift = self.shift_for_refund(&sale)?;
        self.conn
            .execute(
                "UPDATE sales SET status='VOID', void_reason=?1, voided_at=?2, updated_at=?3, void_shift_id=?4 WHERE id=?5",
                params![note, now_local(), now_iso(), refund_shift, id],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("sales", id)?;

        if let Some(items) = sale.items {
            for it in items {
                let balance = self.stock_of(&it.product_id)? + it.qty;
                // id คงที่ต่อรายการในบิล → หลายเครื่องยกเลิกบิลเดียวกันก็คืนสต๊อกครั้งเดียว
                let added = self.insert_movement_once(
                    &format!("void-{}", it.id),
                    &sale.receipt_no,
                    "VOID",
                    &it.product_id,
                    it.qty,
                    balance,
                    "",
                    note,
                    Some(id),
                    &now_local(),
                )?;
                if added {
                    self.conn
                        .execute(
                            "UPDATE products SET stock_qty = ?1 WHERE id = ?2",
                            params![balance, it.product_id],
                        )
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        self.get_sale(id)?
            .ok_or_else(|| "ไม่พบบิล".to_string())
    }

    pub fn get_sale(&self, id: &str) -> Result<Option<Sale>, String> {
        let sale = self
            .conn
            .query_row(
                "SELECT id,shop_id,receipt_no,total,discount,note,paid,change,payment,cash_amount,transfer_amount,status,void_reason,voided_at,staff,created_at,updated_at
                 FROM sales WHERE id = ?1",
                [id],
                |r| {
                    Ok(Sale {
                        id: r.get(0)?,
                        shop_id: r.get(1)?,
                        receipt_no: r.get(2)?,
                        total: r.get(3)?,
                        discount: r.get(4)?,
                        note: r.get(5)?,
                        paid: r.get(6)?,
                        change: r.get(7)?,
                        payment: r.get(8)?,
                        cash_amount: r.get(9)?,
                        transfer_amount: r.get(10)?,
                        status: r.get(11)?,
                        void_reason: r.get(12)?,
                        voided_at: r.get(13)?,
                        staff: r.get(14)?,
                        created_at: r.get(15)?,
                        updated_at: r.get(16)?,
                        items: None,
                        items_text: None,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let mut sale = match sale {
            Some(s) => s,
            None => return Ok(None),
        };
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id,shop_id,sale_id,product_id,name,size,unit,price,qty,subtotal,created_at
                 FROM sale_items WHERE sale_id = ?1 ORDER BY rowid",
            )
            .map_err(|e| e.to_string())?;
        let items: Vec<SaleItem> = stmt
            .query_map([id], |r| {
                Ok(SaleItem {
                    id: r.get(0)?,
                    shop_id: r.get(1)?,
                    sale_id: r.get(2)?,
                    product_id: r.get(3)?,
                    name: r.get(4)?,
                    size: r.get(5)?,
                    unit: r.get(6)?,
                    price: r.get(7)?,
                    qty: r.get(8)?,
                    subtotal: r.get(9)?,
                    created_at: r.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        sale.items = Some(items);
        Ok(Some(sale))
    }

    /// ต้องอ่านทุกกะ: ร้านที่ใช้บัญชีเดียวทำต่อกันไม่ขาด จุดเริ่มรอบจะเลื่อนถ้าเริ่มอ่านจากกลางทาง ทำให้บิลซ้ำหรือหาย
    fn load_rounds(
        &self,
    ) -> Result<(Vec<RoundShift>, HashMap<String, RoundInfo>), String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id,shop_id,device_no,staff,opened_at,closed_at FROM shifts
                 WHERE shop_id = ?1 ORDER BY opened_at, id",
            )
            .map_err(|e| e.to_string())?;
        let shifts = stmt
            .query_map(params![self.shop_id()], |r| {
                Ok(RoundShift {
                    id: r.get(0)?,
                    shop_id: r.get(1)?,
                    device_no: r.get(2)?,
                    staff: r.get(3)?,
                    opened_at: r.get(4)?,
                    closed_at: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        let rounds = assign_rounds(&shifts);
        Ok((shifts, rounds))
    }

    /// พนักงานเห็นเฉพาะบิลของกะที่เปิดอยู่บนเครื่องนี้ ไม่ว่าหน้าจอจะขออะไรมา
    pub fn visible_sales_filter(&self, f: SalesFilter) -> Result<SalesFilter, String> {
        if !self.is_staff() {
            return Ok(f);
        }
        let active = self.get_active_shift()?.map(|s| s.id);
        Ok(SalesFilter { shift_id: Some(active.unwrap_or_else(|| "-".into())), from: None, to: None, ..f })
    }

    /// กะของวันที่เลือก (ตามวันที่เปิดกะ ล่าสุดก่อน) ไม่ระบุวัน = วันของกะที่หน้าประวัติบิลควรเปิดมาเจอ
    /// ซึ่งอยู่ตัวแรกเสมอ: กะที่เปิดอยู่ในเครื่องนี้ ถ้ายังไม่มีบิลใช้กะล่าสุดของร้านที่มีบิล
    pub fn history_shifts(&self, day: Option<&str>) -> Result<HistoryDay, String> {
        let sid = self.shop_id();
        let active = self.get_active_shift()?.map(|s| s.id).unwrap_or_default();
        let query = |cond: &str, arg: &str| -> Result<Vec<HistoryShift>, String> {
            let sql = format!(
                "SELECT * FROM (
                   SELECT sh.id, sh.staff, sh.device_no, sh.opened_at, sh.closed_at,
                          (SELECT COUNT(*) FROM sales s WHERE s.shift_id = sh.id AND s.shop_id = sh.shop_id) AS bills
                   FROM shifts sh WHERE sh.shop_id = ?1
                 ) WHERE {cond} ORDER BY opened_at DESC, id"
            );
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![sid, arg], |r| {
                    Ok(HistoryShift {
                        id: r.get(0)?,
                        staff: r.get(1)?,
                        device_no: r.get(2)?,
                        opened_at: r.get(3)?,
                        closed_at: r.get(4)?,
                        bills: r.get(5)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
        };
        let day_of = |s: &HistoryShift| s.opened_at.get(..10).unwrap_or_default().to_string();

        let current = query("id = ?2", &active)?.into_iter().next();
        if self.is_staff() {
            let day = current.as_ref().map_or_else(|| now_local()[..10].to_string(), day_of);
            return Ok(HistoryDay { day, shifts: current.into_iter().collect() });
        }
        let first = match (day, current) {
            (Some(_), _) => None,
            (None, Some(sh)) if sh.bills > 0 => Some(sh),
            (None, current) => query("bills > 0 AND id != ?2", "")?.into_iter().next().or(current),
        };
        let day = match (day, &first) {
            (Some(d), _) => d.to_string(),
            (None, Some(sh)) => day_of(sh),
            (None, None) => now_local()[..10].to_string(),
        };
        // เจ้าของที่เปิดแอปดูเฉยๆ ก็มีกะ จึงซ่อนกะที่ไม่มีบิล ยกเว้นกะของเครื่องนี้
        let mut shifts = query("substr(opened_at, 1, 10) = ?2", &day)?;
        shifts.retain(|s| s.bills > 0 || s.id == active);
        if let Some(first) = first {
            shifts.sort_by_key(|s| s.id != first.id);
        }
        let orphans: i64 = self
            .conn
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM sales s WHERE s.shop_id = ?1 AND s.created_at >= ?2
                     AND s.created_at < date(?2, '+1 day') AND {NO_SHIFT_SQL}"
                ),
                params![sid, day],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if orphans > 0 {
            shifts.push(HistoryShift {
                id: String::new(),
                staff: String::new(),
                device_no: 0,
                opened_at: day.clone(),
                closed_at: None,
                bills: orphans,
            });
        }
        Ok(HistoryDay { day, shifts })
    }

    /// JOIN + WHERE ของ `sales s` ตามวันของรอบทำงาน (ไม่ใช่วันตามปฏิทิน)
    fn sales_where(&self, f: &SalesFilter) -> Result<(String, Vec<String>), String> {
        let one_shift = f.shift_id.as_deref().filter(|s| !s.is_empty());
        let from = f.from.as_deref().filter(|s| !s.is_empty() && one_shift.is_none());
        let to = f.to.as_deref().filter(|s| !s.is_empty() && one_shift.is_none());
        let day = bill_day_sql();
        let mut conds = vec!["s.shop_id = ?1".to_string()];
        let mut binds = vec![self.shop_id(), round_map_json(&self.load_rounds()?.1, from, to)];
        if let Some(id) = one_shift {
            binds.push(id.to_string());
            conds.push(format!("s.shift_id = ?{}", binds.len()));
        } else if f.shift_id.is_some() {
            conds.push(NO_SHIFT_SQL.to_string());
        }
        // กรองหยาบด้วย created_at ก่อนเพื่อให้ใช้ index ได้
        if let Some(from) = from {
            binds.push(from.to_string());
            let n = binds.len();
            conds.push(format!("s.created_at >= date(?{n}) AND {day} >= date(?{n})"));
        }
        if let Some(to) = to {
            binds.push(to.to_string());
            let n = binds.len();
            conds.push(format!("s.created_at < date(?{n},'+2 days') AND {day} <= date(?{n})"));
        }
        if let Some(st) = f.status.as_deref().filter(|s| *s == "PAID" || *s == "VOID") {
            binds.push(st.to_string());
            conds.push(format!("s.status = ?{}", binds.len()));
        }
        if let Some(q) = f.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let like = format!("%{q}%");
            binds.push(like.clone());
            let i1 = binds.len();
            binds.push(like.clone());
            let i2 = binds.len();
            binds.push(like);
            let i3 = binds.len();
            // บิลเก็บ username แต่ผู้ใช้เห็นชื่อที่แสดง จึงต้องค้นจากชื่อได้ด้วย
            let needle = q.to_lowercase();
            let users: Vec<String> = self
                .display_names()
                .into_iter()
                .filter(|(_, name)| name.to_lowercase().contains(&needle))
                .map(|(user, _)| user.to_lowercase())
                .collect();
            binds.push(json!(users).to_string());
            let i4 = binds.len();
            conds.push(format!(
                "(s.receipt_no LIKE ?{i1} OR s.staff LIKE ?{i2} OR s.note LIKE ?{i3}
                  OR LOWER(TRIM(s.staff)) IN (SELECT value FROM json_each(?{i4})))"
            ));
        }
        Ok((format!("{ROUND_JOIN_SQL} WHERE {}", conds.join(" AND ")), binds))
    }

    pub fn list_sales(&self, f: &SalesFilter) -> Result<Vec<Sale>, String> {
        let (w_sql, binds) = self.sales_where(f)?;
        let sql = format!(
            "SELECT s.id,s.shop_id,s.receipt_no,s.total,s.discount,s.note,s.paid,s.change,s.payment,s.cash_amount,s.transfer_amount,s.status,s.void_reason,s.voided_at,s.staff,s.created_at,s.updated_at,
             (SELECT group_concat(TRIM(name || ' ' || size) || ' x' || qty, ', ') FROM sale_items WHERE sale_id = s.id) AS items_text
             FROM sales s {w_sql} ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1000"
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_refs: Vec<&dyn rusqlite::ToSql> =
            binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
        let rows = stmt
            .query_map(params_refs.as_slice(), |r| {
                Ok(Sale {
                    id: r.get(0)?,
                    shop_id: r.get(1)?,
                    receipt_no: r.get(2)?,
                    total: r.get(3)?,
                    discount: r.get(4)?,
                    note: r.get(5)?,
                    paid: r.get(6)?,
                    change: r.get(7)?,
                    payment: r.get(8)?,
                    cash_amount: r.get(9)?,
                    transfer_amount: r.get(10)?,
                    status: r.get(11)?,
                    void_reason: r.get(12)?,
                    voided_at: r.get(13)?,
                    staff: r.get(14)?,
                    created_at: r.get(15)?,
                    updated_at: r.get(16)?,
                    items: None,
                    items_text: r.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn sales_summary(&self, f: &SalesFilter) -> Result<SalesSummary, String> {
        let (w_sql, binds) = self.sales_where(f)?;
        let sql = format!(
            "SELECT
              COALESCE(SUM(status='PAID'), 0),
              COALESCE(SUM(CASE WHEN status='PAID' THEN total END), 0),
              COALESCE(SUM(CASE WHEN status='PAID' THEN discount END), 0),
              COALESCE(SUM(CASE WHEN status='PAID' AND payment='MIXED' THEN cash_amount WHEN status='PAID' AND payment='CASH' THEN total END), 0),
              COALESCE(SUM(CASE WHEN status='PAID' AND payment='MIXED' THEN transfer_amount WHEN status='PAID' AND payment='TRANSFER' THEN total END), 0),
              COALESCE(SUM(status='VOID'), 0)
             FROM sales s {w_sql}"
        );
        let params_refs: Vec<&dyn rusqlite::ToSql> =
            binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
        self.conn
            .query_row(&sql, params_refs.as_slice(), |r| {
                Ok(SalesSummary {
                    bills: r.get(0)?,
                    total: r.get(1)?,
                    discount: r.get(2)?,
                    cash: r.get(3)?,
                    transfer: r.get(4)?,
                    voided: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())
    }

    pub fn sales_item_summary(
        &self,
        f: &SalesFilter,
    ) -> Result<Vec<SalesItemSummaryRow>, String> {
        let (w_sql, binds) = self.sales_where(&SalesFilter { status: Some("PAID".into()), ..f.clone() })?;
        let sql = format!(
            "SELECT i.name, i.size, i.unit, SUM(i.qty) AS qty, SUM(i.subtotal) AS subtotal
             FROM sale_items i JOIN sales s ON s.id = i.sale_id
             {w_sql}
             GROUP BY i.product_id, i.name, i.size, i.unit
             ORDER BY subtotal DESC, qty DESC"
        );
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_refs: Vec<&dyn rusqlite::ToSql> =
            binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
        let rows = stmt
            .query_map(params_refs.as_slice(), |r| {
                Ok(SalesItemSummaryRow {
                    name: r.get(0)?,
                    size: r.get(1)?,
                    unit: r.get(2)?,
                    qty: r.get(3)?,
                    subtotal: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    // ---------- settings & staff ----------
    pub fn get_shop_setting(&self, key: &str) -> Option<String> {
        self.conn
            .query_row(
                "SELECT value FROM shop_settings WHERE shop_id = ?1 AND key = ?2",
                params![self.shop_id(), key],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
    }

    pub fn set_shop_setting(&self, key: &str, value: &str) -> Result<(), String> {
        self.assert_owner("แก้การตั้งค่าร้าน")?;
        self.tx(|| self.set_shop_setting_in_tx(key, value))
    }

    fn set_shop_setting_in_tx(&self, key: &str, value: &str) -> Result<(), String> {
        let sid = self.shop_id();
        self.conn
            .execute(
                "INSERT INTO shop_settings (shop_id,key,value,updated_at) VALUES (?1,?2,?3,?4)
                 ON CONFLICT(shop_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                params![sid, key, value, now_iso()],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("shop_settings", &format!("{sid}|{key}"))?;
        Ok(())
    }

    pub fn get_settings(&self) -> HashMap<String, String> {
        let mut out = HashMap::new();
        let shop_label = self.get_local("shop_label", "");
        for (k, def) in SHOP_DEFAULTS {
            let fallback = if *k == "shop_name" && !shop_label.is_empty() {
                shop_label.clone()
            } else {
                (*def).to_string()
            };
            out.insert((*k).to_string(), self.get_shop_setting(k).unwrap_or(fallback));
        }
        for (k, def) in LOCAL_DEFAULTS {
            out.insert((*k).to_string(), self.get_local(k, def));
        }
        out
    }

    pub fn save_settings(&self, obj: &HashMap<String, String>) -> Result<(), String> {
        self.tx(|| self.save_settings_in_tx(obj))
    }

    fn save_settings_in_tx(&self, obj: &HashMap<String, String>) -> Result<(), String> {
        let current = self.get_settings();
        for (k, _) in SHOP_DEFAULTS {
            if let Some(val) = obj.get(*k) {
                if current.get(*k) != Some(val) {
                    self.set_shop_setting(k, val)?;
                }
            }
        }
        for (k, _) in LOCAL_DEFAULTS {
            if let Some(val) = obj.get(*k) {
                self.set_local(k, val)?;
            }
        }
        Ok(())
    }

    /// username → ชื่อที่แสดง (ได้จาก server ตอน sync)
    pub fn display_names(&self) -> HashMap<String, String> {
        serde_json::from_str(&self.get_local("display_names", "{}")).unwrap_or_default()
    }

    pub fn list_staff(&self) -> Vec<String> {
        let raw = self
            .get_shop_setting("staff")
            .unwrap_or_else(|| "[]".to_string());
        serde_json::from_str(&raw).unwrap_or_default()
    }

    pub fn save_staff(&self, names: Vec<String>) -> Result<Vec<String>, String> {
        let mut clean = Vec::new();
        for n in names {
            let t = n.trim().to_string();
            if !t.is_empty() && !clean.contains(&t) {
                clean.push(t);
            }
        }
        let json_str = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
        self.set_shop_setting("staff", &json_str)?;
        Ok(clean)
    }

    pub fn list_categories(&self) -> Vec<String> {
        let raw = self
            .get_shop_setting("categories")
            .unwrap_or_else(|| "[]".to_string());
        let mut list: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
        // รวมหมวดหมู่ที่ผูกอยู่กับสินค้าเดิมด้วย (ไม่ซ้ำ)
        if let Ok(mut stmt) = self
            .conn
            .prepare("SELECT DISTINCT category FROM products WHERE active >= 0 AND TRIM(category) != '' ORDER BY category")
        {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for cat in rows.filter_map(Result::ok) {
                    let t = cat.trim().to_string();
                    if !t.is_empty() && !list.contains(&t) {
                        list.push(t);
                    }
                }
            }
        }
        list
    }

    pub fn save_categories(&self, names: Vec<String>) -> Result<Vec<String>, String> {
        let mut clean = Vec::new();
        for n in names {
            let t = n.trim().to_string();
            if !t.is_empty() && !clean.contains(&t) {
                clean.push(t);
            }
        }
        let json_str = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
        self.set_shop_setting("categories", &json_str)?;
        Ok(clean)
    }

    pub fn rename_category(&self, old_name: &str, new_name: &str) -> Result<Vec<String>, String> {
        self.assert_owner("แก้หมวดหมู่")?;
        self.tx(|| self.rename_category_in_tx(old_name, new_name))
    }

    fn rename_category_in_tx(&self, old_name: &str, new_name: &str) -> Result<Vec<String>, String> {
        let old_t = old_name.trim();
        let new_t = new_name.trim();
        if old_t.is_empty() || new_t.is_empty() {
            return Err("กรุณาใส่ชื่อหมวดหมู่".to_string());
        }
        let mut list = self.list_categories();
        for item in &mut list {
            if item == old_t {
                *item = new_t.to_string();
            }
        }
        let updated_at = now_iso();
        let mut ids = Vec::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT id FROM products WHERE TRIM(category) = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([old_t], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for id in rows.filter_map(Result::ok) {
                ids.push(id);
            }
        }
        if !ids.is_empty() {
            self.conn
                .execute(
                    "UPDATE products SET category = ?1, updated_at = ?2 WHERE TRIM(category) = ?3",
                    params![new_t, updated_at, old_t],
                )
                .map_err(|e| e.to_string())?;
            for id in ids {
                self.enqueue("products", &id)?;
            }
        }
        self.save_categories(list)
    }

    pub fn delete_category(&self, name: &str) -> Result<Vec<String>, String> {
        self.assert_owner("ลบหมวดหมู่")?;
        self.tx(|| self.delete_category_in_tx(name))
    }

    fn delete_category_in_tx(&self, name: &str) -> Result<Vec<String>, String> {
        let target = name.trim();
        if target.is_empty() {
            return Err("ไม่พบชื่อหมวดหมู่".to_string());
        }
        let list: Vec<String> = self
            .list_categories()
            .into_iter()
            .filter(|c| c != target)
            .collect();
        let updated_at = now_iso();
        let mut ids = Vec::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT id FROM products WHERE TRIM(category) = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([target], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for id in rows.filter_map(Result::ok) {
                ids.push(id);
            }
        }
        if !ids.is_empty() {
            self.conn
                .execute(
                    "UPDATE products SET category = '', updated_at = ?1 WHERE TRIM(category) = ?2",
                    params![updated_at, target],
                )
                .map_err(|e| e.to_string())?;
            for id in ids {
                self.enqueue("products", &id)?;
            }
        }
        self.save_categories(list)
    }

    pub fn set_category_products(
        &self,
        category: &str,
        product_ids: Vec<String>,
    ) -> Result<(), String> {
        self.assert_owner("จัดหมวดหมู่สินค้า")?;
        self.tx(|| self.set_category_products_in_tx(category, product_ids))
    }

    fn set_category_products_in_tx(
        &self,
        category: &str,
        product_ids: Vec<String>,
    ) -> Result<(), String> {
        let cat = category.trim();
        if cat.is_empty() {
            return Err("ไม่พบชื่อหมวดหมู่".to_string());
        }
        let target_set: std::collections::HashSet<String> = product_ids.into_iter().collect();
        let updated_at = now_iso();
        let mut to_clear: Vec<String> = Vec::new();
        let mut to_assign: Vec<String> = Vec::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT id, TRIM(category) FROM products WHERE active >= 0")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for (id, cur_cat) in rows.filter_map(Result::ok) {
                let want = target_set.contains(&id);
                if want && cur_cat != cat {
                    to_assign.push(id);
                } else if !want && cur_cat == cat {
                    to_clear.push(id);
                }
            }
        }
        for id in &to_assign {
            self.conn
                .execute(
                    "UPDATE products SET category = ?1, updated_at = ?2 WHERE id = ?3",
                    params![cat, updated_at, id],
                )
                .map_err(|e| e.to_string())?;
            self.enqueue("products", id)?;
        }
        for id in &to_clear {
            self.conn
                .execute(
                    "UPDATE products SET category = '', updated_at = ?1 WHERE id = ?2",
                    params![updated_at, id],
                )
                .map_err(|e| e.to_string())?;
            self.enqueue("products", id)?;
        }
        Ok(())
    }

    // ---------- shifts ----------
    /// ยอดของกะ = บิลที่ขายในกะ ลบเงินที่คืนในกะนี้ให้บิลของกะก่อน (`void_shift_id`)
    fn compute_shift_totals(&self, shift_id: &str) -> Result<(f64, f64, f64, f64, i64, i64), String> {
        self.conn
            .query_row(
                "SELECT
                   COALESCE(SUM(sign * CASE payment WHEN 'MIXED' THEN cash_amount WHEN 'CASH' THEN total ELSE 0 END), 0),
                   COALESCE(SUM(sign * CASE payment WHEN 'MIXED' THEN transfer_amount WHEN 'TRANSFER' THEN total ELSE 0 END), 0),
                   COALESCE(SUM(sign * total), 0),
                   COALESCE(SUM(CASE WHEN sign = 1 THEN discount ELSE 0 END), 0),
                   COUNT(CASE WHEN sign = 1 THEN 1 END),
                   COUNT(CASE WHEN status='VOID' THEN 1 END)
                 FROM (
                   SELECT *, CASE WHEN status='PAID' THEN 1 ELSE 0 END AS sign
                     FROM sales WHERE shift_id = ?1 AND (status='PAID' OR void_shift_id = '')
                   UNION ALL
                   SELECT *, -1 FROM sales WHERE void_shift_id = ?1 AND status='VOID'
                 )",
                [shift_id],
                |r| {
                    Ok((
                        r2(r.get::<_, f64>(0)?),
                        r2(r.get::<_, f64>(1)?),
                        r2(r.get::<_, f64>(2)?),
                        r2(r.get::<_, f64>(3)?),
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())
    }

    fn compute_shift_movements(
        &self,
        shop_id: &str,
        opened_at: &str,
        closed_at: Option<&str>,
    ) -> Result<(i64, i64, i64, i64), String> {
        self.conn
            .query_row(
                "SELECT
                   COUNT(CASE WHEN type='IN' THEN 1 END),
                   COALESCE(SUM(CASE WHEN type='IN' THEN qty ELSE 0 END), 0),
                   COUNT(CASE WHEN type='OUT' THEN 1 END),
                   COALESCE(SUM(CASE WHEN type='OUT' THEN ABS(qty) ELSE 0 END), 0)
                 FROM movements
                 WHERE shop_id = ?1 AND type IN ('IN','OUT')
                   AND NOT EXISTS (SELECT 1 FROM movements r WHERE r.id = 'rev-' || movements.id)
                   AND created_at >= ?2
                   AND (?3 IS NULL OR created_at <= ?3)",
                params![shop_id, opened_at, closed_at],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| e.to_string())
    }

    fn row_to_shift(r: &rusqlite::Row<'_>) -> rusqlite::Result<Shift> {
        Ok(Shift {
            id: r.get(0)?,
            shop_id: r.get(1)?,
            device_no: r.get(2)?,
            staff: r.get(3)?,
            status: r.get(4)?,
            opened_at: r.get(5)?,
            closed_at: r.get(6)?,
            opening_cash: r.get(7)?,
            cash_sales: r.get(8)?,
            transfer_sales: r.get(9)?,
            total_sales: r.get(10)?,
            discount_total: r.get(11)?,
            bill_count: r.get(12)?,
            void_count: r.get(13)?,
            expected_cash: r.get(14)?,
            actual_cash: r.get(15)?,
            cash_diff: r.get(16)?,
            note: r.get(17)?,
            updated_at: r.get(18)?,
            actual_transfer: r.get(19)?,
            stock_in_count: 0,
            stock_in_qty: 0,
            stock_out_count: 0,
            stock_out_qty: 0,
        })
    }

    fn hydrate_open_shift(&self, mut sh: Shift) -> Result<Shift, String> {
        if sh.status == "OPEN" {
            let (cash, transfer, total, disc, bills, voids) = self.compute_shift_totals(&sh.id)?;
            sh.cash_sales = cash;
            sh.transfer_sales = transfer;
            sh.total_sales = total;
            sh.discount_total = disc;
            sh.bill_count = bills;
            sh.void_count = voids;
            sh.expected_cash = r2(sh.opening_cash + cash);
        }
        let (in_c, in_q, out_c, out_q) =
            self.compute_shift_movements(&sh.shop_id, &sh.opened_at, sh.closed_at.as_deref())?;
        sh.stock_in_count = in_c;
        sh.stock_in_qty = in_q;
        sh.stock_out_count = out_c;
        sh.stock_out_qty = out_q;
        Ok(sh)
    }

    pub fn get_active_shift(&self) -> Result<Option<Shift>, String> {
        let sid = self.shop_id();
        let device_no = self.get_local("device_no", "1").parse::<i64>().unwrap_or(1);
        let row = self
            .conn
            .query_row(
                "SELECT id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at,actual_transfer
                 FROM shifts WHERE shop_id = ?1 AND device_no = ?2 AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1",
                params![sid, device_no],
                Self::row_to_shift,
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match row {
            Some(sh) => Ok(Some(self.hydrate_open_shift(sh)?)),
            None => Ok(None),
        }
    }

    /// กะที่บิลถัดไปต้องเข้า: ใช้กะที่เปิดอยู่ถ้าเป็นของผู้ใช้ปัจจุบัน
    /// ถ้าค้างเป็นของคนอื่นให้ปิดก่อน แล้วเปิดกะใหม่ (`fallback` = ชื่อที่ใช้เมื่อไม่มีบัญชีที่ login)
    pub fn ensure_shift(&self, fallback: &str) -> Result<Shift, String> {
        self.tx(|| {
            let user = self.get_local("logged_in_user", "").trim().to_string();
            if let Some(sh) = self.get_active_shift()? {
                if user.is_empty() || sh.staff.trim().eq_ignore_ascii_case(&user) {
                    return Ok(sh);
                }
                self.close_shift(CloseShiftInput {
                    shift_id: sh.id,
                    actual_cash: None,
                    actual_transfer: None,
                    note: Some(format!("ปิดอัตโนมัติ เพราะ {user} เข้าใช้งานต่อ")),
                })?;
            }
            let staff = [user.as_str(), fallback.trim(), "หน้าร้าน"]
                .into_iter()
                .find(|n| !n.is_empty())
                .unwrap_or_default()
                .to_string();
            self.open_shift(OpenShiftInput {
                staff,
                opening_cash: None,
                note: None,
            })
        })
    }

    pub fn open_shift(&self, input: OpenShiftInput) -> Result<Shift, String> {
        self.tx(|| self.open_shift_in_tx(input))
    }

    fn open_shift_in_tx(&self, input: OpenShiftInput) -> Result<Shift, String> {
        let staff = input.staff.trim().to_string();
        if staff.is_empty() {
            return Err("กรุณาระบุชื่อพนักงานเปิดกะ".to_string());
        }
        let opening_cash = r2(input.opening_cash.unwrap_or(0.0));
        if !opening_cash.is_finite() || opening_cash < 0.0 {
            return Err("เงินทอนตั้งต้นต้องไม่ติดลบ".to_string());
        }
        if self.get_active_shift()?.is_some() {
            return Err("เครื่องนี้มีกะที่เปิดอยู่แล้ว กรุณาปิดกะเดิมก่อน".to_string());
        }
        let id = new_uuid();
        let sid = self.shop_id();
        let device_no = self.get_local("device_no", "1").parse::<i64>().unwrap_or(1);
        let opened_at = now_local();
        let updated_at = now_iso();
        let note = input.note.unwrap_or_default().trim().to_string();
        self.conn
            .execute(
                "INSERT INTO shifts (id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at)
                 VALUES (?1,?2,?3,?4,'OPEN',?5,NULL,?6,0,0,0,0,0,0,?6,NULL,NULL,?7,?8)",
                params![id, sid, device_no, staff, opened_at, opening_cash, note, updated_at],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("shifts", &id)?;
        self.get_active_shift()?
            .ok_or_else(|| "เปิดกะไม่สำเร็จ".to_string())
    }

    pub fn update_shift_opening_cash(&self, shift_id: &str, opening_cash: f64) -> Result<Shift, String> {
        self.tx(|| self.update_shift_opening_cash_in_tx(shift_id, opening_cash))
    }

    fn update_shift_opening_cash_in_tx(&self, shift_id: &str, opening_cash: f64) -> Result<Shift, String> {
        let cash = r2(opening_cash);
        if !cash.is_finite() || cash < 0.0 {
            return Err("เงินทอนตั้งต้นต้องไม่ติดลบ".to_string());
        }
        let sh = self
            .conn
            .query_row(
                "SELECT id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at,actual_transfer
                 FROM shifts WHERE id = ?1",
                [shift_id],
                Self::row_to_shift,
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "ไม่พบข้อมูลกะนี้".to_string())?;
        if sh.status != "OPEN" {
            return Err("แก้ไขเงินทอนตั้งต้นได้เฉพาะกะที่ยังเปิดอยู่เท่านั้น".to_string());
        }
        let (cash_sales, _, _, _, _, _) = self.compute_shift_totals(&sh.id)?;
        let expected_cash = r2(cash + cash_sales);
        let updated_at = now_iso();
        self.conn
            .execute(
                "UPDATE shifts SET opening_cash=?1, expected_cash=?2, updated_at=?3 WHERE id=?4",
                params![cash, expected_cash, updated_at, sh.id],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("shifts", &sh.id)?;
        let updated = self
            .conn
            .query_row(
                "SELECT id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at,actual_transfer
                 FROM shifts WHERE id = ?1",
                [&sh.id],
                Self::row_to_shift,
            )
            .map_err(|e| e.to_string())?;
        self.hydrate_open_shift(updated)
    }

    /// ปิดกะจากปุ่ม "สรุปยอด": พนักงานต้องกรอกเงินให้ครบ (การปิดอัตโนมัติใช้ `close_shift` ตรงๆ)
    pub fn close_shift_by_user(&self, input: CloseShiftInput) -> Result<Shift, String> {
        if self.is_staff() && (input.actual_cash.is_none() || input.actual_transfer.is_none()) {
            return Err("กรุณากรอกเงินสดและเงินโอนที่ตรวจได้ (ไม่มีให้ใส่ 0)".to_string());
        }
        self.close_shift(input)
    }

    pub fn close_shift(&self, input: CloseShiftInput) -> Result<Shift, String> {
        self.tx(|| self.close_shift_in_tx(input))
    }

    fn close_shift_in_tx(&self, input: CloseShiftInput) -> Result<Shift, String> {
        let counted = |v: Option<f64>, label: &str| match v.map(r2) {
            Some(c) if !c.is_finite() || c < 0.0 => Err(format!("{label}ต้องไม่ติดลบ")),
            c => Ok(c),
        };
        let actual_cash = counted(input.actual_cash, "ยอดเงินสดที่นับได้")?;
        let actual_transfer = counted(input.actual_transfer, "ยอดเงินโอนที่ตรวจได้")?;
        let sh = self
            .conn
            .query_row(
                "SELECT id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at,actual_transfer
                 FROM shifts WHERE id = ?1",
                [&input.shift_id],
                Self::row_to_shift,
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "ไม่พบข้อมูลรอบการทำงานนี้".to_string())?;
        if sh.status != "OPEN" {
            return Err("รอบการทำงานนี้ถูกปิดไปแล้ว".to_string());
        }
        let (cash, transfer, total, disc, bills, voids) = self.compute_shift_totals(&sh.id)?;
        let expected_cash = r2(sh.opening_cash + cash);
        let cash_diff = actual_cash.map(|c| r2(c - expected_cash));
        let closed_at = now_local();
        let updated_at = now_iso();
        let note_in = input.note.unwrap_or_default().trim().to_string();
        let final_note = if note_in.is_empty() {
            sh.note.clone()
        } else if sh.note.is_empty() || sh.note == "เปิดกะอัตโนมัติเมื่อเข้าสู่ระบบ" || sh.note == "บันทึกเข้างานอัตโนมัติ" {
            note_in
        } else {
            format!("{} | {}", sh.note, note_in)
        };
        self.conn
            .execute(
                "UPDATE shifts SET status='CLOSED', closed_at=?1, cash_sales=?2, transfer_sales=?3, total_sales=?4, discount_total=?5, bill_count=?6, void_count=?7, expected_cash=?8, actual_cash=?9, cash_diff=?10, note=?11, updated_at=?12, actual_transfer=?13 WHERE id=?14",
                params![
                    closed_at, cash, transfer, total, disc, bills, voids, expected_cash,
                    actual_cash, cash_diff, final_note, updated_at, actual_transfer, sh.id
                ],
            )
            .map_err(|e| e.to_string())?;
        self.enqueue("shifts", &sh.id)?;
        let closed = self
            .conn
            .query_row(
                "SELECT id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at,actual_transfer
                 FROM shifts WHERE id = ?1",
                [&sh.id],
                Self::row_to_shift,
            )
            .map_err(|e| e.to_string())?;
        self.hydrate_open_shift(closed)
    }

    pub fn list_shifts(&self, limit: i64) -> Result<Vec<Shift>, String> {
        let sid = self.shop_id();
        let lim = limit.clamp(1, 200);
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at,actual_transfer
                 FROM shifts WHERE shop_id = ?1 ORDER BY opened_at DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows: Vec<Shift> = stmt
            .query_map(params![sid, lim], Self::row_to_shift)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        let mut out = Vec::with_capacity(rows.len());
        for sh in rows {
            out.push(self.hydrate_open_shift(sh)?);
        }
        Ok(out)
    }

    // ---------- backup / restore ----------
    pub fn backup(&self, dest: &Path) -> Result<(), String> {
        let mut dst = Connection::open(dest).map_err(|e| format!("สร้างไฟล์สำรองไม่ได้: {e}"))?;
        let bk = Backup::new(&self.conn, &mut dst).map_err(|e| e.to_string())?;
        bk.run_to_completion(100, Duration::from_millis(10), None)
            .map_err(|e| format!("สำรองข้อมูลไม่สำเร็จ: {e}"))?;
        Ok(())
    }

    /// เปิดสำเนาของไฟล์สำรองและตรวจว่าใช้แทนฐานข้อมูลปัจจุบันได้จริง
    fn open_backup_copy(&self, copy: PathBuf) -> Result<Db, String> {
        let version: i64 = {
            let conn = Connection::open(&copy).map_err(|_| NOT_A_BACKUP.to_string())?;
            let check: String = conn
                .query_row("PRAGMA integrity_check", [], |r| r.get(0))
                .map_err(|_| NOT_A_BACKUP.to_string())?;
            let tables: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'
                     AND name IN ('products','sales','sale_items','movements','shop_settings','settings','outbox')",
                    [],
                    |r| r.get(0),
                )
                .map_err(|_| NOT_A_BACKUP.to_string())?;
            if check != "ok" || tables != 7 {
                return Err(NOT_A_BACKUP.to_string());
            }
            conn.pragma_query_value(None, "user_version", |r| r.get(0))
                .map_err(|_| NOT_A_BACKUP.to_string())?
        };
        if version > SCHEMA_VERSION {
            return Err("ไฟล์สำรองมาจากโปรแกรมเวอร์ชันใหม่กว่า กรุณาอัปเดตโปรแกรมก่อน".to_string());
        }
        let bak = Db::open(copy)?;
        if bak.shop_id() != self.shop_id() {
            return Err("ไฟล์สำรองเป็นของคนละสาขากับที่เข้าสู่ระบบอยู่".to_string());
        }
        Ok(bak)
    }

    /// กู้คืนจากไฟล์สำรอง: ตรวจในสำเนาให้ผ่านก่อน แล้วค่อยสลับ ถ้าสลับไม่สำเร็จจะคืนข้อมูลเดิม
    pub fn restore_from(&mut self, src: &Path) -> Result<(), String> {
        self.assert_owner("กู้คืนฐานข้อมูล")?;
        let pending = self.pending_count();
        if pending > 0 {
            return Err(format!(
                "ยังมีข้อมูลรอซิงค์อยู่ {pending} รายการ กรุณาซิงค์ให้เสร็จก่อนกู้คืน"
            ));
        }
        let real_src = src
            .canonicalize()
            .map_err(|e| format!("อ่านไฟล์สำรองไม่ได้: {e}"))?;
        if self.path.canonicalize().is_ok_and(|p| p == real_src) {
            return Err("ไฟล์นี้คือไฟล์ที่กำลังใช้งานอยู่".to_string());
        }

        let staged = with_suffix(&self.path, ".restoring");
        let result = self.stage_and_swap(&real_src, &staged);
        let _ = remove_db_files(&staged);
        result
    }

    fn stage_and_swap(&mut self, src: &Path, staged: &Path) -> Result<(), String> {
        remove_db_files(staged)?;
        std::fs::copy(src, staged).map_err(|e| format!("อ่านไฟล์สำรองไม่ได้: {e}"))?;
        let bak = self.open_backup_copy(staged.to_path_buf())?;
        bak.tx(|| {
            for key in DEVICE_KEYS {
                bak.conn
                    .execute("DELETE FROM settings WHERE key = ?1", [key])
                    .map_err(|e| e.to_string())?;
                let current = self.get_local(key, "");
                if !current.is_empty() {
                    bak.set_local(key, &current)?;
                }
            }
            Ok(())
        })?;
        // รวม -wal กลับเข้าไฟล์หลัก เพื่อให้ย้ายไฟล์เดียวแล้วข้อมูลครบ
        bak.conn
            .pragma_update(None, "journal_mode", "DELETE")
            .map_err(|e| format!("เตรียมไฟล์สำรองไม่สำเร็จ: {e}"))?;
        drop(bak);

        let previous = with_suffix(&self.path, ".before-restore");
        remove_db_files(&previous)?;
        self.backup(&previous)?;
        self.close_file()?;
        let swapped = remove_db_files(&self.path)
            .and_then(|_| std::fs::rename(staged, &self.path).map_err(|e| e.to_string()))
            .and_then(|_| self.reopen());
        if let Err(e) = swapped {
            let _ = self.close_file();
            let undo = std::fs::copy(&previous, &self.path)
                .map_err(|e| e.to_string())
                .and_then(|_| self.reopen())
                .or_else(|_| self.reopen());
            return Err(match undo {
                Ok(()) => format!("กู้คืนไม่สำเร็จ ข้อมูลเดิมยังอยู่ครบ: {e}"),
                Err(u) => format!(
                    "กู้คืนไม่สำเร็จ: {e} และเปิดข้อมูลเดิมไม่ได้: {u} (สำเนาอยู่ที่ {})",
                    previous.display()
                ),
            });
        }
        Ok(())
    }

    // ---------- sync ----------
    pub fn get_sync_config(&self) -> SyncConfig {
        SyncConfig {
            server_url: self.get_local("server_url", ""),
            token: self.get_local("token", ""),
            device_no: self.get_local("device_no", "1"),
            device_id: self.get_local("device_id", ""),
            shop_id: self.get_local("shop_id", ""),
            shop_code: self.get_local("shop_code", ""),
            shop_label: self.get_local("shop_label", ""),
            logged_in_user: self.get_local("logged_in_user", ""),
            account_role: self.get_local("account_role", ""),
            last_sync: self.get_local("last_sync", ""),
            last_error: self.get_local("last_error", ""),
        }
    }

    pub fn reset_for_branch_switch(&self) -> Result<(), String> {
        self.tx(|| self.reset_for_branch_switch_in_tx())
    }

    fn reset_for_branch_switch_in_tx(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "DELETE FROM products;
                 DELETE FROM sales;
                 DELETE FROM sale_items;
                 DELETE FROM movements;
                 DELETE FROM shifts;
                 DELETE FROM shop_settings;
                 DELETE FROM outbox;
                 DELETE FROM settings WHERE key LIKE 'cursor_%' OR key LIKE 'license_%' OR key IN ('shop_id','shop_code','shop_label','logged_in_user','account_role','display_names','token','last_sync','last_error','auth_required');",
            )
            .map_err(|e| format!("ล้างข้อมูลสาขาเดิมไม่สำเร็จ: {e}"))?;
        Ok(())
    }

    pub fn attach_shop(&self, shop: &ShopInfo) -> Result<(), String> {
        self.tx(|| self.attach_shop_in_tx(shop))
    }

    fn attach_shop_in_tx(&self, shop: &ShopInfo) -> Result<(), String> {
        self.set_local("shop_id", &shop.id)?;
        self.set_local("shop_code", &shop.code)?;
        self.set_local("shop_label", &shop.name)?;

        for t in ["sales", "sale_items", "movements", "shifts"] {
            let mut stmt = self
                .conn
                .prepare(&format!("SELECT id FROM {t} WHERE shop_id = ''"))
                .map_err(|e| e.to_string())?;
            let ids: Vec<String> = stmt
                .query_map([], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            self.conn
                .execute(
                    &format!("UPDATE {t} SET shop_id = ?1 WHERE shop_id = ''"),
                    [&shop.id],
                )
                .map_err(|e| e.to_string())?;
            for id in ids {
                self.enqueue(t, &id)?;
            }
        }

        let mut ss_stmt = self
            .conn
            .prepare("SELECT key, value, updated_at FROM shop_settings WHERE shop_id = ''")
            .map_err(|e| e.to_string())?;
        let orphan_settings: Vec<(String, String, String)> = ss_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        for (key, value, updated_at) in orphan_settings {
            let exists: bool = self
                .conn
                .query_row(
                    "SELECT 1 FROM shop_settings WHERE shop_id = ?1 AND key = ?2",
                    params![shop.id, key],
                    |_| Ok(true),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or(false);
            if !exists {
                self.conn
                    .execute(
                        "INSERT INTO shop_settings (shop_id,key,value,updated_at) VALUES (?1,?2,?3,?4)",
                        params![shop.id, key, value, updated_at],
                    )
                    .map_err(|e| e.to_string())?;
                self.enqueue("shop_settings", &format!("{}|{key}", shop.id))?;
            }
        }
        self.conn
            .execute("DELETE FROM shop_settings WHERE shop_id = ''", [])
            .map_err(|e| e.to_string())?;

        // staff แก้สินค้าไม่ได้ จึงไม่ต้องส่งสินค้าทั้งร้านขึ้นไปใหม่
        let products_sql = if self.is_staff() {
            "SELECT id FROM products WHERE 0"
        } else {
            "SELECT id FROM products"
        };
        let mut p_stmt = self
            .conn
            .prepare(products_sql)
            .map_err(|e| e.to_string())?;
        let pids: Vec<String> = p_stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        for id in pids {
            self.enqueue("products", &id)?;
        }
        self.conn
            .execute("DELETE FROM settings WHERE key LIKE 'cursor_%'", [])
            .map_err(|e| e.to_string())?;
        self.recompute_stock()?;
        Ok(())
    }

    pub fn pending_count(&self) -> i64 {
        self.conn
            .query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))
            .unwrap_or(0)
    }

    /// มีงานที่ทำได้เฉพาะเจ้าของรอส่งอยู่ไหม (ถ้าให้ staff ส่งแทน server จะไม่รับ)
    pub fn has_owner_only_pending(&self) -> Result<bool, String> {
        self.conn
            .query_row(
                "SELECT EXISTS (
                   SELECT 1 FROM outbox o
                   LEFT JOIN sales s ON o.tbl = 'sales' AND s.id = o.row_id
                   LEFT JOIN movements m ON o.tbl = 'movements' AND m.id = o.row_id
                   WHERE o.tbl IN ('products', 'shop_settings') OR s.status = 'VOID' OR m.type = 'ADJUST')",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
    }

    /// รายการที่รอส่ง ไม่เกิน `limit` แถวและไม่เกิน `MAX_PUSH_BYTES` (แต่อย่างน้อย 1 แถวเสมอ)
    pub fn take_pending(&self, limit: i64) -> Result<PendingBatch, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT seq, tbl, row_id FROM outbox ORDER BY seq LIMIT ?1")
            .map_err(|e| e.to_string())?;
        let rows: Vec<(i64, String, String)> = stmt
            .query_map([limit], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();

        let mut count = 0;
        let mut max_seq = 0;
        let mut bytes = 0;
        let mut changes: Map<String, Value> = Map::new();

        for (seq, tbl, row_id) in rows {
            let val_opt: Option<Value> = match tbl.as_str() {
                "products" => self
                    .conn
                    .query_row(
                        "SELECT id,name,size,unit,price,sort_order,min_qty,active,barcode,category,image,updated_at FROM products WHERE id=?1",
                        [&row_id],
                        |r| {
                            Ok(json!({
                                "id": r.get::<_, String>(0)?,
                                "name": r.get::<_, String>(1)?,
                                "size": r.get::<_, String>(2)?,
                                "unit": r.get::<_, String>(3)?,
                                "price": r.get::<_, f64>(4)?,
                                "sort_order": r.get::<_, i64>(5)?,
                                "min_qty": r.get::<_, i64>(6)?,
                                "active": r.get::<_, i64>(7)?,
                                "barcode": r.get::<_, String>(8)?,
                                "category": r.get::<_, String>(9)?,
                                "image": r.get::<_, String>(10)?,
                                "updated_at": r.get::<_, String>(11)?,
                            }))
                        },
                    )
                    .optional()
                    .map_err(|e| e.to_string())?,
                "shop_settings" => {
                    let mut parts = row_id.splitn(2, '|');
                    let sid = parts.next().unwrap_or("");
                    let key = parts.next().unwrap_or("");
                    if sid.is_empty() {
                        None
                    } else {
                        self.conn
                            .query_row(
                                "SELECT shop_id,key,value,updated_at FROM shop_settings WHERE shop_id=?1 AND key=?2",
                                params![sid, key],
                                |r| {
                                    Ok(json!({
                                        "shop_id": r.get::<_, String>(0)?,
                                        "key": r.get::<_, String>(1)?,
                                        "value": r.get::<_, String>(2)?,
                                        "updated_at": r.get::<_, String>(3)?,
                                    }))
                                },
                            )
                            .optional()
                            .map_err(|e| e.to_string())?
                    }
                }
                "sales" => self
                    .conn
                    .query_row(
                        "SELECT id,shop_id,receipt_no,total,discount,note,paid,change,payment,cash_amount,transfer_amount,status,void_reason,voided_at,staff,shift_id,created_at,updated_at,void_shift_id FROM sales WHERE id=?1",
                        [&row_id],
                        |r| {
                            let sid = r.get::<_, String>(1)?;
                            if sid.is_empty() {
                                return Ok(Value::Null);
                            }
                            Ok(json!({
                                "id": r.get::<_, String>(0)?,
                                "shop_id": sid,
                                "receipt_no": r.get::<_, String>(2)?,
                                "total": r.get::<_, f64>(3)?,
                                "discount": r.get::<_, f64>(4)?,
                                "note": r.get::<_, String>(5)?,
                                "paid": r.get::<_, f64>(6)?,
                                "change": r.get::<_, f64>(7)?,
                                "payment": r.get::<_, String>(8)?,
                                "cash_amount": r.get::<_, f64>(9)?,
                                "transfer_amount": r.get::<_, f64>(10)?,
                                "status": r.get::<_, String>(11)?,
                                "void_reason": r.get::<_, String>(12)?,
                                "voided_at": r.get::<_, Option<String>>(13)?,
                                "staff": r.get::<_, String>(14)?,
                                "shift_id": r.get::<_, String>(15)?,
                                "void_shift_id": r.get::<_, String>(18)?,
                                "created_at": r.get::<_, String>(16)?,
                                "updated_at": r.get::<_, String>(17)?,
                            }))
                        },
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .filter(|v| !v.is_null()),
                "shifts" => self
                    .conn
                    .query_row(
                        "SELECT id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at,actual_transfer FROM shifts WHERE id=?1",
                        [&row_id],
                        |r| {
                            let sid = r.get::<_, String>(1)?;
                            if sid.is_empty() {
                                return Ok(Value::Null);
                            }
                            Ok(json!({
                                "id": r.get::<_, String>(0)?,
                                "shop_id": sid,
                                "device_no": r.get::<_, i64>(2)?,
                                "staff": r.get::<_, String>(3)?,
                                "status": r.get::<_, String>(4)?,
                                "opened_at": r.get::<_, String>(5)?,
                                "closed_at": r.get::<_, Option<String>>(6)?,
                                "opening_cash": r.get::<_, f64>(7)?,
                                "cash_sales": r.get::<_, f64>(8)?,
                                "transfer_sales": r.get::<_, f64>(9)?,
                                "total_sales": r.get::<_, f64>(10)?,
                                "discount_total": r.get::<_, f64>(11)?,
                                "bill_count": r.get::<_, i64>(12)?,
                                "void_count": r.get::<_, i64>(13)?,
                                "expected_cash": r.get::<_, f64>(14)?,
                                "actual_cash": r.get::<_, Option<f64>>(15)?,
                                "cash_diff": r.get::<_, Option<f64>>(16)?,
                                "note": r.get::<_, String>(17)?,
                                "updated_at": r.get::<_, String>(18)?,
                                "actual_transfer": r.get::<_, Option<f64>>(19)?,
                            }))
                        },
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .filter(|v| !v.is_null()),
                "sale_items" => self
                    .conn
                    .query_row(
                        "SELECT id,shop_id,sale_id,product_id,name,size,unit,price,qty,subtotal,created_at FROM sale_items WHERE id=?1",
                        [&row_id],
                        |r| {
                            let sid = r.get::<_, String>(1)?;
                            if sid.is_empty() {
                                return Ok(Value::Null);
                            }
                            Ok(json!({
                                "id": r.get::<_, String>(0)?,
                                "shop_id": sid,
                                "sale_id": r.get::<_, String>(2)?,
                                "product_id": r.get::<_, String>(3)?,
                                "name": r.get::<_, String>(4)?,
                                "size": r.get::<_, String>(5)?,
                                "unit": r.get::<_, String>(6)?,
                                "price": r.get::<_, f64>(7)?,
                                "qty": r.get::<_, i64>(8)?,
                                "subtotal": r.get::<_, f64>(9)?,
                                "created_at": r.get::<_, String>(10)?,
                            }))
                        },
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .filter(|v| !v.is_null()),
                "movements" => self
                    .conn
                    .query_row(
                        "SELECT id,shop_id,doc_no,type,product_id,qty,balance_after,person,note,sale_id,created_at FROM movements WHERE id=?1",
                        [&row_id],
                        |r| {
                            let sid = r.get::<_, String>(1)?;
                            if sid.is_empty() {
                                return Ok(Value::Null);
                            }
                            Ok(json!({
                                "id": r.get::<_, String>(0)?,
                                "shop_id": sid,
                                "doc_no": r.get::<_, String>(2)?,
                                "type": r.get::<_, String>(3)?,
                                "product_id": r.get::<_, String>(4)?,
                                "qty": r.get::<_, i64>(5)?,
                                "balance_after": r.get::<_, i64>(6)?,
                                "person": r.get::<_, String>(7)?,
                                "note": r.get::<_, String>(8)?,
                                "sale_id": r.get::<_, Option<String>>(9)?,
                                "created_at": r.get::<_, String>(10)?,
                            }))
                        },
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .filter(|v| !v.is_null()),
                _ => None,
            };

            let size = val_opt.as_ref().map_or(0, |v| v.to_string().len());
            if count > 0 && bytes + size > MAX_PUSH_BYTES {
                break;
            }
            bytes += size;
            count += 1;
            max_seq = seq;
            if let Some(val) = val_opt {
                let entry = changes.entry(tbl).or_insert_with(|| Value::Array(Vec::new()));
                if let Some(arr) = entry.as_array_mut() {
                    arr.push(val);
                }
            }
        }

        Ok(PendingBatch {
            changes,
            max_seq,
            count,
        })
    }

    pub fn ack_pending(&self, max_seq: i64) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM outbox WHERE seq <= ?1", [max_seq])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn apply_pulled(&self, changes: &Map<String, Value>) -> Result<bool, String> {
        self.tx(|| self.apply_pulled_in_tx(changes))
    }

    fn apply_pulled_in_tx(&self, changes: &Map<String, Value>) -> Result<bool, String> {
        let mut any = false;
        // แถวที่เครื่องนี้ส่งขึ้นไปเองจะถูกดึงกลับมาด้วย นับเฉพาะแถวที่ทำให้ข้อมูลเปลี่ยนจริง
        let mut changed = false;
        if let Some(arr) = changes.get("products").and_then(|v| v.as_array()) {
            for r in arr {
                any = true;
                changed |= self.conn
                    .execute(
                        "INSERT INTO products (id,name,size,unit,price,sort_order,min_qty,active,barcode,category,image,updated_at)
                         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
                         ON CONFLICT(id) DO UPDATE SET name=excluded.name,size=excluded.size,unit=excluded.unit,price=excluded.price,sort_order=excluded.sort_order,min_qty=excluded.min_qty,active=excluded.active,barcode=excluded.barcode,category=excluded.category,image=excluded.image,updated_at=excluded.updated_at
                         WHERE excluded.updated_at >= products.updated_at
                           AND (excluded.name,excluded.size,excluded.unit,excluded.price,excluded.sort_order,excluded.min_qty,excluded.active,excluded.barcode,excluded.category,excluded.image,excluded.updated_at)
                            IS NOT (products.name,products.size,products.unit,products.price,products.sort_order,products.min_qty,products.active,products.barcode,products.category,products.image,products.updated_at)",
                        params![
                            r["id"].as_str().unwrap_or(""),
                            r["name"].as_str().unwrap_or(""),
                            r["size"].as_str().unwrap_or(""),
                            r["unit"].as_str().unwrap_or("ชิ้น"),
                            r["price"].as_f64().unwrap_or(0.0),
                            r["sort_order"].as_i64().unwrap_or(0),
                            r["min_qty"].as_i64().unwrap_or(0),
                            r["active"].as_i64().unwrap_or(1),
                            r["barcode"].as_str().unwrap_or(""),
                            r["category"].as_str().unwrap_or(""),
                            r["image"].as_str().unwrap_or(""),
                            r["updated_at"].as_str().unwrap_or(""),
                        ],
                    )
                    .map_err(|e| e.to_string())? > 0;
            }
        }
        if let Some(arr) = changes.get("shop_settings").and_then(|v| v.as_array()) {
            for r in arr {
                any = true;
                changed |= self.conn
                    .execute(
                        "INSERT INTO shop_settings (shop_id,key,value,updated_at) VALUES (?1,?2,?3,?4)
                         ON CONFLICT(shop_id,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
                         WHERE excluded.updated_at > shop_settings.updated_at",
                        params![
                            r["shop_id"].as_str().unwrap_or(""),
                            r["key"].as_str().unwrap_or(""),
                            r["value"].as_str().unwrap_or(""),
                            r["updated_at"].as_str().unwrap_or(""),
                        ],
                    )
                    .map_err(|e| e.to_string())? > 0;
            }
        }
        if let Some(arr) = changes.get("sales").and_then(|v| v.as_array()) {
            for r in arr {
                any = true;
                changed |= self.conn
                    .execute(
                        "INSERT INTO sales (id,shop_id,receipt_no,total,discount,note,paid,change,payment,cash_amount,transfer_amount,status,void_reason,voided_at,staff,shift_id,created_at,updated_at,void_shift_id)
                         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)
                         ON CONFLICT(id) DO UPDATE SET shop_id=excluded.shop_id,receipt_no=excluded.receipt_no,total=excluded.total,discount=excluded.discount,note=excluded.note,paid=excluded.paid,change=excluded.change,payment=excluded.payment,cash_amount=excluded.cash_amount,transfer_amount=excluded.transfer_amount,status=excluded.status,void_reason=excluded.void_reason,voided_at=excluded.voided_at,staff=excluded.staff,shift_id=excluded.shift_id,void_shift_id=excluded.void_shift_id,created_at=excluded.created_at,updated_at=excluded.updated_at
                         WHERE excluded.updated_at > sales.updated_at",
                        params![
                            r["id"].as_str().unwrap_or(""),
                            r["shop_id"].as_str().unwrap_or(""),
                            r["receipt_no"].as_str().unwrap_or(""),
                            r["total"].as_f64().unwrap_or(0.0),
                            r["discount"].as_f64().unwrap_or(0.0),
                            r["note"].as_str().unwrap_or(""),
                            r["paid"].as_f64().unwrap_or(0.0),
                            r["change"].as_f64().unwrap_or(0.0),
                            r["payment"].as_str().unwrap_or("CASH"),
                            r["cash_amount"].as_f64().unwrap_or(0.0),
                            r["transfer_amount"].as_f64().unwrap_or(0.0),
                            r["status"].as_str().unwrap_or("PAID"),
                            r["void_reason"].as_str().unwrap_or(""),
                            r["voided_at"].as_str(),
                            r["staff"].as_str().unwrap_or(""),
                            r["shift_id"].as_str().unwrap_or(""),
                            r["created_at"].as_str().unwrap_or(""),
                            r["updated_at"].as_str().unwrap_or(""),
                            r["void_shift_id"].as_str().unwrap_or(""),
                        ],
                    )
                    .map_err(|e| e.to_string())? > 0;
            }
        }
        if let Some(arr) = changes.get("shifts").and_then(|v| v.as_array()) {
            for r in arr {
                any = true;
                changed |= self.conn
                    .execute(
                        "INSERT INTO shifts (id,shop_id,device_no,staff,status,opened_at,closed_at,opening_cash,cash_sales,transfer_sales,total_sales,discount_total,bill_count,void_count,expected_cash,actual_cash,cash_diff,note,updated_at,actual_transfer)
                         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)
                         ON CONFLICT(id) DO UPDATE SET shop_id=excluded.shop_id,device_no=excluded.device_no,staff=excluded.staff,status=excluded.status,opened_at=excluded.opened_at,closed_at=excluded.closed_at,opening_cash=excluded.opening_cash,cash_sales=excluded.cash_sales,transfer_sales=excluded.transfer_sales,total_sales=excluded.total_sales,discount_total=excluded.discount_total,bill_count=excluded.bill_count,void_count=excluded.void_count,expected_cash=excluded.expected_cash,actual_cash=excluded.actual_cash,cash_diff=excluded.cash_diff,note=excluded.note,updated_at=excluded.updated_at,actual_transfer=excluded.actual_transfer
                         WHERE excluded.updated_at > shifts.updated_at",
                        params![
                            r["id"].as_str().unwrap_or(""),
                            r["shop_id"].as_str().unwrap_or(""),
                            r["device_no"].as_i64().unwrap_or(1),
                            r["staff"].as_str().unwrap_or(""),
                            r["status"].as_str().unwrap_or("OPEN"),
                            r["opened_at"].as_str().unwrap_or(""),
                            r["closed_at"].as_str(),
                            r["opening_cash"].as_f64().unwrap_or(0.0),
                            r["cash_sales"].as_f64().unwrap_or(0.0),
                            r["transfer_sales"].as_f64().unwrap_or(0.0),
                            r["total_sales"].as_f64().unwrap_or(0.0),
                            r["discount_total"].as_f64().unwrap_or(0.0),
                            r["bill_count"].as_i64().unwrap_or(0),
                            r["void_count"].as_i64().unwrap_or(0),
                            r["expected_cash"].as_f64().unwrap_or(0.0),
                            r["actual_cash"].as_f64(),
                            r["cash_diff"].as_f64(),
                            r["note"].as_str().unwrap_or(""),
                            r["updated_at"].as_str().unwrap_or(""),
                            r["actual_transfer"].as_f64(),
                        ],
                    )
                    .map_err(|e| e.to_string())? > 0;
            }
        }
        if let Some(arr) = changes.get("sale_items").and_then(|v| v.as_array()) {
            for r in arr {
                any = true;
                changed |= self.conn
                    .execute(
                        "INSERT OR IGNORE INTO sale_items (id,shop_id,sale_id,product_id,name,size,unit,price,qty,subtotal,created_at)
                         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                        params![
                            r["id"].as_str().unwrap_or(""),
                            r["shop_id"].as_str().unwrap_or(""),
                            r["sale_id"].as_str().unwrap_or(""),
                            r["product_id"].as_str().unwrap_or(""),
                            r["name"].as_str().unwrap_or(""),
                            r["size"].as_str().unwrap_or(""),
                            r["unit"].as_str().unwrap_or("ใบ"),
                            r["price"].as_f64().unwrap_or(0.0),
                            r["qty"].as_i64().unwrap_or(0),
                            r["subtotal"].as_f64().unwrap_or(0.0),
                            r["created_at"].as_str().unwrap_or(""),
                        ],
                    )
                    .map_err(|e| e.to_string())? > 0;
            }
        }
        if let Some(arr) = changes.get("movements").and_then(|v| v.as_array()) {
            for r in arr {
                any = true;
                changed |= self.conn
                    .execute(
                        "INSERT OR IGNORE INTO movements (id,shop_id,doc_no,type,product_id,qty,balance_after,person,note,sale_id,created_at)
                         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                        params![
                            r["id"].as_str().unwrap_or(""),
                            r["shop_id"].as_str().unwrap_or(""),
                            r["doc_no"].as_str().unwrap_or(""),
                            r["type"].as_str().unwrap_or("IN"),
                            r["product_id"].as_str().unwrap_or(""),
                            r["qty"].as_i64().unwrap_or(0),
                            r["balance_after"].as_i64().unwrap_or(0),
                            r["person"].as_str().unwrap_or(""),
                            r["note"].as_str().unwrap_or(""),
                            r["sale_id"].as_str(),
                            r["created_at"].as_str().unwrap_or(""),
                        ],
                    )
                    .map_err(|e| e.to_string())? > 0;
            }
        }
        if any {
            self.recompute_stock()?;
        }
        Ok(changed)
    }

    pub fn get_cursor(&self, tbl: &str) -> i64 {
        self.get_local(&format!("cursor_{tbl}"), "0")
            .parse::<i64>()
            .unwrap_or(0)
    }

    pub fn set_cursor(&self, tbl: &str, v: i64) -> Result<(), String> {
        self.set_local(&format!("cursor_{tbl}"), &v.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db() -> (Db, PathBuf) {
        let path = std::env::temp_dir().join(format!("packpos-test-{}.db", new_uuid()));
        let db = Db::open(path.clone()).expect("open temp db");
        db.set_local("shop_id", "shop-test-1").unwrap();
        db.set_local("shop_code", "BP").unwrap();
        db.set_local("device_no", "1").unwrap();
        (db, path)
    }

    fn cleanup(path: &Path) {
        for ext in ["", "-wal", "-shm"] {
            let p = PathBuf::from(format!("{}{ext}", path.display()));
            let _ = std::fs::remove_file(p);
        }
    }

    fn add_test_product(db: &Db, name: &str, price: f64, category: &str, stock: i64) -> String {
        let id = db
            .save_product(SaveProductInput {
                id: None,
                name: name.to_string(),
                size: Some("M".to_string()),
                unit: Some("ขวด".to_string()),
                price: Some(price),
                min_qty: Some(2),
                sort_order: Some(0),
                barcode: Some(format!("BC-{name}")),
                category: Some(category.to_string()),
                image: Some("data:image/jpeg;base64,/9j/test".to_string()),
            })
            .expect("save product");
        if stock > 0 {
            db.add_movement(AddMovementInput {
                kind: "IN".to_string(),
                product_id: id.clone(),
                qty: stock,
                person: Some("tester".to_string()),
                note: Some("init".to_string()),
            })
            .expect("add stock");
        }
        id
    }

    #[test]
    fn test_product_crud_category_and_image() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Coke", 20.0, "เครื่องดื่ม", 10);

        let list = db.list_products(true).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "Coke");
        assert_eq!(list[0].category, "เครื่องดื่ม");
        assert_eq!(db.product_images(&[pid.clone()]).unwrap()[&pid], "data:image/jpeg;base64,/9j/test");
        assert_eq!(list[0].stock_qty, 10);

        db.set_product_active(&pid, false).unwrap();
        assert_eq!(db.list_products(false).unwrap().len(), 0);
        assert_eq!(db.list_products(true).unwrap().len(), 1);

        db.delete_product(&pid).unwrap();
        assert_eq!(db.list_products(true).unwrap().len(), 0);
        cleanup(&path);
    }

    #[test]
    fn test_category_crud_rename_delete_and_batch_assign() {
        let (db, path) = temp_db();
        let p1 = add_test_product(&db, "Coke", 20.0, "เครื่องดื่ม", 5);
        let p2 = add_test_product(&db, "Mama", 7.0, "", 5);

        db.save_categories(vec!["เครื่องดื่ม".into(), "ขนม".into()])
            .unwrap();
        assert_eq!(db.list_categories(), vec!["เครื่องดื่ม", "ขนม"]);

        // Rename updates all products in category
        db.rename_category("เครื่องดื่ม", "น้ำดื่ม").unwrap();
        let prods = db.list_products(true).unwrap();
        assert_eq!(
            prods.iter().find(|p| p.id == p1).unwrap().category,
            "น้ำดื่ม"
        );

        // Batch assign p1 and p2 into ขนม
        db.set_category_products("ขนม", vec![p1.clone(), p2.clone()])
            .unwrap();
        let prods = db.list_products(true).unwrap();
        assert_eq!(prods.iter().find(|p| p.id == p1).unwrap().category, "ขนม");
        assert_eq!(prods.iter().find(|p| p.id == p2).unwrap().category, "ขนม");

        // Delete category clears product category but keeps products
        db.delete_category("ขนม").unwrap();
        let prods = db.list_products(true).unwrap();
        assert_eq!(prods.len(), 2);
        assert!(prods.iter().all(|p| p.category.is_empty()));
        cleanup(&path);
    }

    #[test]
    fn test_stock_movements_and_recompute() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Water", 10.0, "เครื่องดื่ม", 10);

        let m_out = db
            .add_movement(AddMovementInput {
                kind: "OUT".into(),
                product_id: pid.clone(),
                qty: 3,
                person: None,
                note: None,
            })
            .unwrap();
        assert_eq!(m_out.balance_after, 7);

        let m_adj = db
            .add_movement(AddMovementInput {
                kind: "ADJUST".into(),
                product_id: pid.clone(),
                qty: 20,
                person: None,
                note: None,
            })
            .unwrap();
        assert_eq!(m_adj.balance_after, 20);

        // Delete ADJUST movement -> stock should recompute back to 7
        db.delete_movement(&m_adj.id).unwrap();
        let p = db.list_products(true).unwrap().pop().unwrap();
        assert_eq!(p.stock_qty, 7);
        cleanup(&path);
    }

    #[test]
    fn test_sales_cash_transfer_mixed_and_void() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Drink", 20.0, "เครื่องดื่ม", 10);

        // Out of stock guard
        let err = db.create_sale(CreateSaleInput {
            items: vec![CreateSaleItemInput {
                product_id: pid.clone(),
                qty: 11,
            }],
            payment: Some("CASH".into()),
            paid: Some(220.0),
            cash_amount: None,
            transfer_amount: None,
            discount: None,
            note: None,
            staff: None,
        });
        assert!(err.is_err());

        // CASH sale (40 THB, paid 50 -> change 10)
        let s_cash = db
            .create_sale(CreateSaleInput {
                items: vec![CreateSaleItemInput {
                    product_id: pid.clone(),
                    qty: 2,
                }],
                payment: Some("CASH".into()),
                paid: Some(50.0),
                cash_amount: None,
                transfer_amount: None,
                discount: None,
                note: None,
                staff: Some("ep01".into()),
            })
            .unwrap();
        assert_eq!(s_cash.total, 40.0);
        assert_eq!(s_cash.change, 10.0);
        assert_eq!(s_cash.cash_amount, 40.0);
        assert_eq!(s_cash.transfer_amount, 0.0);

        // TRANSFER sale (20 THB)
        let s_tr = db
            .create_sale(CreateSaleInput {
                items: vec![CreateSaleItemInput {
                    product_id: pid.clone(),
                    qty: 1,
                }],
                payment: Some("TRANSFER".into()),
                paid: Some(20.0),
                cash_amount: None,
                transfer_amount: None,
                discount: None,
                note: None,
                staff: Some("ep01".into()),
            })
            .unwrap();
        assert_eq!(s_tr.cash_amount, 0.0);
        assert_eq!(s_tr.transfer_amount, 20.0);

        // MIXED sale (40 THB = 20 cash + 20 transfer)
        let s_mix = db
            .create_sale(CreateSaleInput {
                items: vec![CreateSaleItemInput {
                    product_id: pid.clone(),
                    qty: 2,
                }],
                payment: Some("MIXED".into()),
                paid: Some(40.0),
                cash_amount: Some(20.0),
                transfer_amount: Some(20.0),
                discount: None,
                note: None,
                staff: Some("ep01".into()),
            })
            .unwrap();
        assert_eq!(s_mix.payment, "MIXED");
        assert_eq!(s_mix.cash_amount, 20.0);
        assert_eq!(s_mix.transfer_amount, 20.0);
        assert_eq!(s_mix.change, 0.0);

        // MIXED invalid transfer >= total rejected
        assert!(db
            .create_sale(CreateSaleInput {
                items: vec![CreateSaleItemInput {
                    product_id: pid.clone(),
                    qty: 1,
                }],
                payment: Some("MIXED".into()),
                paid: Some(20.0),
                cash_amount: Some(0.0),
                transfer_amount: Some(20.0),
                discount: None,
                note: None,
                staff: None,
            })
            .is_err());

        // Summary before void: cash = 40 + 20 = 60, transfer = 20 + 20 = 40, total = 100
        let sum = db.sales_summary(&SalesFilter::default()).unwrap();
        assert_eq!(sum.bills, 3);
        assert_eq!(sum.cash, 60.0);
        assert_eq!(sum.transfer, 40.0);
        assert_eq!(sum.total, 100.0);

        // Stock should be 10 - 5 = 5
        assert_eq!(db.list_products(true).unwrap()[0].stock_qty, 5);

        // Void MIXED sale -> stock restores to 7, summary drops 20 cash & 20 transfer
        db.void_sale(&s_mix.id, "ลูกค้ายกเลิก").unwrap();
        assert_eq!(db.list_products(true).unwrap()[0].stock_qty, 7);
        let sum2 = db.sales_summary(&SalesFilter::default()).unwrap();
        assert_eq!(sum2.bills, 2);
        assert_eq!(sum2.voided, 1);
        assert_eq!(sum2.cash, 40.0);
        assert_eq!(sum2.transfer, 20.0);
        cleanup(&path);
    }

    #[test]
    fn test_shift_totals_with_mixed_payment() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Snack", 40.0, "ขนม", 10);

        let sh = db
            .open_shift(OpenShiftInput {
                staff: "ep01".into(),
                opening_cash: Some(500.0),
                note: None,
            })
            .unwrap();

        // 1 MIXED bill: 20 cash + 20 transfer
        db.create_sale(CreateSaleInput {
            items: vec![CreateSaleItemInput {
                product_id: pid,
                qty: 1,
            }],
            payment: Some("MIXED".into()),
            paid: Some(40.0),
            cash_amount: Some(20.0),
            transfer_amount: Some(20.0),
            discount: None,
            note: None,
            staff: Some("ep01".into()),
        })
        .unwrap();

        let closed = db
            .close_shift(CloseShiftInput {
                shift_id: sh.id,
                actual_cash: Some(520.0),
                actual_transfer: None,
                note: None,
            })
            .unwrap();
        assert_eq!(closed.cash_sales, 20.0);
        assert_eq!(closed.transfer_sales, 20.0);
        assert_eq!(closed.expected_cash, 520.0);
        assert_eq!(closed.cash_diff, Some(0.0));
        cleanup(&path);
    }

    #[test]
    fn test_close_file_and_reopen_resets_cleanly() {
        let (mut db, path) = temp_db();
        add_test_product(&db, "TempItem", 10.0, "", 5);
        assert_eq!(db.list_products(true).unwrap().len(), 1);

        // Close handle before deleting file (Windows file-lock regression test)
        db.close_file().unwrap();
        for ext in ["", "-wal", "-shm"] {
            let p = PathBuf::from(format!("{}{ext}", path.display()));
            if let Err(e) = std::fs::remove_file(&p) {
                assert_eq!(e.kind(), std::io::ErrorKind::NotFound);
            }
        }
        db.reopen().unwrap();
        assert_eq!(db.list_products(true).unwrap().len(), 0);
        cleanup(&path);
    }

    #[test]
    fn test_vat_excluded_included_and_discount() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Box", 100.0, "กล่อง", 10);

        // Discount > subtotal rejected
        assert!(db
            .create_sale(CreateSaleInput {
                items: vec![CreateSaleItemInput {
                    product_id: pid.clone(),
                    qty: 1,
                }],
                payment: Some("CASH".into()),
                paid: Some(100.0),
                cash_amount: None,
                transfer_amount: None,
                discount: Some(150.0),
                note: None,
                staff: None,
            })
            .is_err());

        // VAT EXCLUDED: 200 - 20 discount = 180 -> +7% = 192.60
        let mut s_map = HashMap::new();
        s_map.insert("vat_mode".to_string(), "EXCLUDED".to_string());
        db.save_settings(&s_map).unwrap();

        let sale_ex = db
            .create_sale(CreateSaleInput {
                items: vec![CreateSaleItemInput {
                    product_id: pid.clone(),
                    qty: 2,
                }],
                payment: Some("CASH".into()),
                paid: Some(200.0),
                cash_amount: None,
                transfer_amount: None,
                discount: Some(20.0),
                note: Some("VIP".into()),
                staff: None,
            })
            .unwrap();
        assert_eq!(sale_ex.total, 192.60);
        assert_eq!(sale_ex.change, 7.40);

        // VAT INCLUDED: 100 - 10 discount = 90.00 (no extra VAT added)
        s_map.insert("vat_mode".to_string(), "INCLUDED".to_string());
        db.save_settings(&s_map).unwrap();

        let sale_in = db
            .create_sale(CreateSaleInput {
                items: vec![CreateSaleItemInput {
                    product_id: pid,
                    qty: 1,
                }],
                payment: Some("TRANSFER".into()),
                paid: Some(90.0),
                cash_amount: None,
                transfer_amount: None,
                discount: Some(10.0),
                note: None,
                staff: None,
            })
            .unwrap();
        assert_eq!(sale_in.total, 90.0);
        cleanup(&path);
    }

    #[test]
    fn test_sync_take_pending_and_apply_pulled_lww() {
        let (db1, path1) = temp_db();
        let (db2, path2) = temp_db();

        let pid = add_test_product(&db1, "Coke", 20.0, "เครื่องดื่ม", 5);
        db1.create_sale(CreateSaleInput {
            items: vec![CreateSaleItemInput {
                product_id: pid.clone(),
                qty: 2,
            }],
            payment: Some("MIXED".into()),
            paid: Some(40.0),
            cash_amount: Some(15.0),
            transfer_amount: Some(25.0),
            discount: None,
            note: None,
            staff: Some("ep01".into()),
        })
        .unwrap();

        let batch = db1.take_pending(100).unwrap();
        assert!(batch.max_seq > 0);
        assert!(batch.changes.contains_key("products"));
        assert!(batch.changes.contains_key("sales"));

        // Pull into db2 -> should replicate product (with category & image), stock, and MIXED sale
        let changed = db2.apply_pulled(&batch.changes).unwrap();
        assert!(changed);

        let prods2 = db2.list_products(true).unwrap();
        assert_eq!(prods2.len(), 1);
        assert_eq!(prods2[0].category, "เครื่องดื่ม");
        assert_eq!(db2.product_images(&[prods2[0].id.clone()]).unwrap()[&prods2[0].id], "data:image/jpeg;base64,/9j/test");
        assert_eq!(prods2[0].stock_qty, 3);

        let sales2 = db2.list_sales(&SalesFilter::default()).unwrap();
        assert_eq!(sales2.len(), 1);
        assert_eq!(sales2[0].payment, "MIXED");
        assert_eq!(sales2[0].cash_amount, 15.0);
        assert_eq!(sales2[0].transfer_amount, 25.0);

        // LWW check: older updated_at must NOT overwrite newer product
        let mut stale = Map::new();
        stale.insert(
            "products".to_string(),
            json!([{
                "id": pid,
                "name": "OLD NAME",
                "size": "M",
                "unit": "ขวด",
                "price": 1.0,
                "sort_order": 0,
                "min_qty": 0,
                "active": 1,
                "barcode": "",
                "category": "เก่า",
                "image": "",
                "updated_at": "2000-01-01T00:00:00.000Z"
            }]),
        );
        db2.apply_pulled(&stale).unwrap();
        let after = db2.list_products(true).unwrap();
        assert_eq!(after[0].name, "Coke");
        assert_eq!(after[0].category, "เครื่องดื่ม");

        db1.ack_pending(batch.max_seq).unwrap();
        assert_eq!(db1.pending_count(), 0);
        cleanup(&path1);
        cleanup(&path2);
    }

    #[test]
    fn test_settings_shop_vs_local_and_backup() {
        let (db, path) = temp_db();
        let mut m = HashMap::new();
        m.insert("show_qr".to_string(), "0".to_string());
        m.insert("auto_print".to_string(), "0".to_string());
        m.insert("printer".to_string(), "XP-58".to_string());
        db.save_settings(&m).unwrap();

        let got = db.get_settings();
        assert_eq!(got.get("show_qr").map(String::as_str), Some("0"));
        assert_eq!(got.get("auto_print").map(String::as_str), Some("0"));
        assert_eq!(got.get("printer").map(String::as_str), Some("XP-58"));

        // Backup creates a valid readable SQLite copy
        let backup_path = std::env::temp_dir().join(format!("packpos-bak-{}.db", new_uuid()));
        db.backup(&backup_path).unwrap();
        assert!(backup_path.exists());
        let restored = Db::open(backup_path.clone()).unwrap();
        assert_eq!(
            restored.get_settings().get("printer").map(String::as_str),
            Some("XP-58")
        );
        cleanup(&path);
        cleanup(&backup_path);
    }

    #[test]
    fn test_migrate_from_old_v3_schema_to_latest() {
        let path = std::env::temp_dir().join(format!("packpos-mig-{}.db", new_uuid()));
        {
            // Simulate an older v3 database missing barcode, category, image, shift_id, cash_amount, transfer_amount, shifts
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE products (
                   id TEXT PRIMARY KEY, name TEXT NOT NULL, size TEXT NOT NULL DEFAULT '',
                   unit TEXT NOT NULL DEFAULT 'ใบ', price REAL NOT NULL DEFAULT 0,
                   sort_order INTEGER NOT NULL DEFAULT 0, min_qty INTEGER NOT NULL DEFAULT 0,
                   active INTEGER NOT NULL DEFAULT 1, stock_qty INTEGER NOT NULL DEFAULT 0,
                   updated_at TEXT NOT NULL
                 );
                 CREATE TABLE sales (
                   id TEXT PRIMARY KEY, shop_id TEXT NOT NULL DEFAULT '', receipt_no TEXT NOT NULL,
                   total REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
                   paid REAL NOT NULL, change REAL NOT NULL, payment TEXT NOT NULL,
                   status TEXT NOT NULL DEFAULT 'PAID', void_reason TEXT NOT NULL DEFAULT '',
                   voided_at TEXT, staff TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                 );
                 CREATE TABLE sale_items (
                   id TEXT PRIMARY KEY, shop_id TEXT NOT NULL DEFAULT '', sale_id TEXT NOT NULL,
                   product_id TEXT NOT NULL, name TEXT NOT NULL, size TEXT NOT NULL DEFAULT '',
                   unit TEXT NOT NULL, price REAL NOT NULL, qty INTEGER NOT NULL,
                   subtotal REAL NOT NULL, created_at TEXT NOT NULL
                 );
                 CREATE TABLE movements (
                   id TEXT PRIMARY KEY, shop_id TEXT NOT NULL DEFAULT '', doc_no TEXT NOT NULL,
                   type TEXT NOT NULL, product_id TEXT NOT NULL, qty INTEGER NOT NULL,
                   balance_after INTEGER NOT NULL, person TEXT NOT NULL DEFAULT '',
                   note TEXT NOT NULL DEFAULT '', sale_id TEXT, created_at TEXT NOT NULL
                 );
                 CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE shop_settings (shop_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (shop_id, key));
                 CREATE TABLE sync_queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, row_id TEXT NOT NULL, UNIQUE (tbl, row_id));
                 INSERT INTO products (id,name,size,unit,price,updated_at) VALUES ('p-old','กล่อง','2B','ใบ',15,'2025-01-01T00:00:00Z');
                 INSERT INTO sales (id,shop_id,receipt_no,total,paid,change,payment,created_at,updated_at) VALUES ('s-old','sh1','R-000001',15,20,5,'CASH','2025-01-01 10:00:00','2025-01-01T03:00:00Z');
                 PRAGMA user_version = 4;",
            )
            .unwrap();
        }

        let db = Db::open(path.clone()).expect("migrate old db cleanly");
        db.set_local("shop_id", "sh1").unwrap();
        let prods = db.list_products(true).unwrap();
        assert_eq!(prods.len(), 1);
        assert_eq!(prods[0].name, "กล่อง");
        assert_eq!(prods[0].category, "");
        assert!(!prods[0].has_image);

        let sales = db.list_sales(&SalesFilter::default()).unwrap();
        assert_eq!(sales.len(), 1);
        assert_eq!(sales[0].payment, "CASH");
        assert_eq!(sales[0].cash_amount, 0.0);
        // Old CASH bill with cash_amount = 0 still counts properly in sales_summary
        let sum = db.sales_summary(&SalesFilter::default()).unwrap();
        assert_eq!(sum.cash, 15.0);
        cleanup(&path);
    }

    // ---------- v2.0.9: ข้อมูลเงินและสต๊อก ----------
    fn cash_sale(db: &Db, pid: &str, qty: i64) -> Result<Sale, String> {
        db.create_sale(CreateSaleInput {
            items: vec![CreateSaleItemInput {
                product_id: pid.to_string(),
                qty,
            }],
            payment: Some("CASH".into()),
            paid: Some(10_000.0),
            cash_amount: None,
            transfer_amount: None,
            discount: None,
            note: None,
            staff: None,
        })
    }

    fn stock_of(db: &Db, pid: &str) -> i64 {
        let list = db.list_products(true).unwrap();
        list.iter().find(|p| p.id == pid).unwrap().stock_qty
    }

    fn count(db: &Db, sql: &str) -> i64 {
        db.conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    fn shift_id_of(db: &Db, sale_id: &str) -> String {
        db.conn
            .query_row("SELECT shift_id FROM sales WHERE id = ?1", [sale_id], |r| r.get(0))
            .unwrap()
    }

    /// ส่งทุกอย่างที่ค้างใน `from` เข้า `to` เหมือนผ่าน server
    fn transfer(from: &Db, to: &Db) {
        let batch = from.take_pending(200).unwrap();
        to.apply_pulled(&batch.changes).unwrap();
        from.ack_pending(batch.max_seq).unwrap();
    }

    fn fail_on_movement(db: &Db) {
        db.conn
            .execute_batch(
                "CREATE TRIGGER boom BEFORE INSERT ON movements BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )
            .unwrap();
    }

    #[test]
    fn failed_sale_leaves_nothing_behind() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        let pending = db.pending_count();
        fail_on_movement(&db);
        assert!(cash_sale(&db, &pid, 3).is_err());
        assert_eq!(count(&db, "SELECT COUNT(*) FROM sales"), 0);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM sale_items"), 0);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM shifts"), 0);
        assert_eq!(stock_of(&db, &pid), 10);
        assert_eq!(db.pending_count(), pending);
        cleanup(&path);
    }

    #[test]
    fn failed_void_keeps_the_bill_paid() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        let sale = cash_sale(&db, &pid, 3).unwrap();
        fail_on_movement(&db);
        assert!(db.void_sale(&sale.id, "").is_err());
        assert_eq!(db.get_sale(&sale.id).unwrap().unwrap().status, "PAID");
        assert_eq!(stock_of(&db, &pid), 7);
        cleanup(&path);
    }

    #[test]
    fn failed_pull_applies_nothing() {
        let (a, pa) = temp_db();
        let (b, pb) = temp_db();
        add_test_product(&a, "Box", 10.0, "", 10);
        fail_on_movement(&b);
        assert!(b.apply_pulled(&a.take_pending(200).unwrap().changes).is_err());
        assert_eq!(b.list_products(true).unwrap().len(), 0);
        cleanup(&pa);
        cleanup(&pb);
    }

    #[test]
    fn voiding_same_bill_on_two_devices_returns_stock_once() {
        let (a, pa) = temp_db();
        let (b, pb) = temp_db();
        let pid = add_test_product(&a, "Box", 10.0, "", 10);
        let sale = cash_sale(&a, &pid, 4).unwrap();
        transfer(&a, &b);
        a.void_sale(&sale.id, "").unwrap();
        b.void_sale(&sale.id, "").unwrap();
        let (from_a, from_b) = (a.take_pending(200).unwrap(), b.take_pending(200).unwrap());
        a.apply_pulled(&from_b.changes).unwrap();
        b.apply_pulled(&from_a.changes).unwrap();
        assert_eq!((stock_of(&a, &pid), stock_of(&b, &pid)), (10, 10));
        cleanup(&pa);
        cleanup(&pb);
    }

    #[test]
    fn void_works_when_return_rows_already_exist() {
        // server ไม่รับการยกเลิกจาก staff → บิลกลับเป็น PAID แต่รายการคืนสต๊อกยังค้างในเครื่อง
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        let sale = cash_sale(&db, &pid, 4).unwrap();
        db.void_sale(&sale.id, "").unwrap();
        db.conn.execute("UPDATE sales SET status = 'PAID'", []).unwrap();
        db.void_sale(&sale.id, "").unwrap();
        assert_eq!(stock_of(&db, &pid), 10);
        cleanup(&path);
    }

    #[test]
    fn deleting_a_movement_reaches_other_devices() {
        let (a, pa) = temp_db();
        let (b, pb) = temp_db();
        let pid = add_test_product(&a, "Box", 10.0, "", 10);
        transfer(&a, &b);
        let mv = a.list_movements(MovementFilter::default()).unwrap().pop().unwrap();
        a.delete_movement(&mv.id).unwrap();
        assert_eq!(a.pending_count(), 1);
        transfer(&a, &b);
        assert_eq!((stock_of(&a, &pid), stock_of(&b, &pid)), (0, 0));

        // กลับยอดซ้ำ หรือกลับยอดของรายการกลับยอด ไม่ได้ทั้งสองเครื่อง
        let rev = format!("rev-{}", mv.id);
        for db in [&a, &b] {
            assert!(db.delete_movement(&mv.id).is_err());
            assert!(db.delete_movement(&rev).is_err());
            assert_eq!(stock_of(db, &pid), 0);
        }
        cleanup(&pa);
        cleanup(&pb);
    }

    #[test]
    fn reversed_movement_is_not_counted_in_shift_summary() {
        let (db, path) = temp_db();
        db.open_shift(OpenShiftInput { staff: "u1".into(), opening_cash: None, note: None })
            .unwrap();
        add_test_product(&db, "Box", 10.0, "", 10);
        assert_eq!(db.get_active_shift().unwrap().unwrap().stock_in_qty, 10);
        let mv = db.list_movements(MovementFilter::default()).unwrap().pop().unwrap();
        db.delete_movement(&mv.id).unwrap();
        let sh = db.get_active_shift().unwrap().unwrap();
        assert_eq!((sh.stock_in_count, sh.stock_in_qty), (0, 0));
        cleanup(&path);
    }

    #[test]
    fn sale_after_shift_close_opens_a_new_shift() {
        let (db, path) = temp_db();
        db.set_local("logged_in_user", "staff1").unwrap();
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        let first = cash_sale(&db, &pid, 1).unwrap();
        let sh1 = db.get_active_shift().unwrap().unwrap();
        assert_eq!(shift_id_of(&db, &first.id), sh1.id);
        db.close_shift(CloseShiftInput { shift_id: sh1.id.clone(), actual_cash: None, actual_transfer: None, note: None })
            .unwrap();
        let second = cash_sale(&db, &pid, 2).unwrap();
        let sh2 = db.get_active_shift().unwrap().expect("new shift");
        assert_ne!(sh1.id, sh2.id);
        assert_eq!(shift_id_of(&db, &second.id), sh2.id);
        assert_eq!((sh2.staff.as_str(), sh2.total_sales), ("staff1", 20.0));
        cleanup(&path);
    }

    #[test]
    fn sale_does_not_land_in_another_users_shift() {
        let (db, path) = temp_db();
        db.set_local("logged_in_user", "owner1").unwrap();
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        cash_sale(&db, &pid, 1).unwrap();
        let old = db.get_active_shift().unwrap().unwrap();

        db.set_local("logged_in_user", "staff1").unwrap();
        cash_sale(&db, &pid, 2).unwrap();
        let cur = db.get_active_shift().unwrap().unwrap();
        assert_eq!((cur.staff.as_str(), cur.total_sales), ("staff1", 20.0));
        let old = db.list_shifts(10).unwrap().into_iter().find(|s| s.id == old.id).unwrap();
        assert_eq!((old.status.as_str(), old.total_sales), ("CLOSED", 10.0));
        assert!(old.note.contains("staff1"));
        cleanup(&path);
    }

    // ---------- v2.0.9: กู้คืน สิทธิ์ และ sync ----------
    fn login(db: &Db, user: &str, role: &str) {
        db.set_local("token", &format!("token-{user}")).unwrap();
        db.set_local("logged_in_user", user).unwrap();
        db.set_local("account_role", role).unwrap();
    }

    fn sync_all(db: &Db) {
        db.ack_pending(i64::MAX).unwrap();
    }

    fn temp_file(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("packpos-{label}-{}.db", new_uuid()))
    }

    /// กู้คืนต้องล้มเหลว โดยข้อมูลเดิมยังอยู่ครบและเปิดฐานข้อมูลครั้งถัดไปได้
    fn assert_restore_rejected(db: &mut Db, src: &Path, reason: &str) {
        let err = db.restore_from(src).unwrap_err();
        assert!(err.contains(reason), "{err}");
        assert_eq!(db.list_products(true).unwrap()[0].name, "Current");
        assert_eq!(Db::open(db.path.clone()).unwrap().list_products(true).unwrap().len(), 1);
    }

    #[test]
    fn restore_rejects_bad_files_and_keeps_current_data() {
        let (mut db, path) = temp_db();
        add_test_product(&db, "Current", 10.0, "", 5);
        sync_all(&db);

        let garbage = temp_file("garbage");
        std::fs::write(&garbage, b"not a database at all, just some text").unwrap();
        assert_restore_rejected(&mut db, &garbage, "ไม่ใช่ไฟล์สำรอง");

        let foreign = temp_file("foreign");
        Connection::open(&foreign).unwrap().execute_batch("CREATE TABLE x (id); PRAGMA user_version = 9;").unwrap();
        assert_restore_rejected(&mut db, &foreign, "ไม่ใช่ไฟล์สำรอง");

        assert_restore_rejected(&mut db, &temp_file("missing"), "อ่านไฟล์สำรองไม่ได้");

        let (other, live) = temp_db();
        other.set_local("shop_id", "another-shop").unwrap();
        let other_path = temp_file("other");
        other.backup(&other_path).unwrap();
        cleanup(&live);
        assert_restore_rejected(&mut db, &other_path, "คนละสาขา");

        let (newer, live) = temp_db();
        newer.conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1).unwrap();
        let newer_path = temp_file("newer");
        newer.backup(&newer_path).unwrap();
        cleanup(&live);
        assert_restore_rejected(&mut db, &newer_path, "เวอร์ชันใหม่กว่า");

        let same = db.path.clone();
        assert_restore_rejected(&mut db, &same, "ไฟล์ที่กำลังใช้งาน");

        for p in [&path, &garbage, &foreign, &other_path, &newer_path] {
            cleanup(p);
        }
    }

    #[test]
    fn restore_waits_until_everything_is_synced() {
        let (mut db, path) = temp_db();
        add_test_product(&db, "Current", 10.0, "", 5);
        let bak = temp_file("bak");
        db.backup(&bak).unwrap();
        assert_restore_rejected(&mut db, &bak, "รอซิงค์");
        cleanup(&path);
        cleanup(&bak);
    }

    #[test]
    fn restore_brings_data_back_but_keeps_current_login() {
        let (mut db, path) = temp_db();
        login(&db, "old-owner", "owner");
        db.set_local("printer", "OLD").unwrap();
        db.set_local("license_json", "OLD").unwrap();
        let pid = add_test_product(&db, "Before", 10.0, "", 5);
        let bak = temp_file("bak");
        db.backup(&bak).unwrap();
        let original = std::fs::read(&bak).unwrap();

        db.delete_product(&pid).unwrap();
        login(&db, "new-owner", "owner");
        db.set_local("printer", "NEW").unwrap();
        db.conn.execute("DELETE FROM settings WHERE key = 'license_json'", []).unwrap();
        sync_all(&db);

        db.restore_from(&bak).unwrap();
        assert_eq!(db.list_products(true).unwrap()[0].name, "Before");
        let cfg = db.get_sync_config();
        assert_eq!((cfg.token.as_str(), cfg.logged_in_user.as_str()), ("token-new-owner", "new-owner"));
        assert_eq!(db.get_local("printer", ""), "NEW");
        assert_eq!(db.get_local("license_json", "none"), "none");
        assert_eq!(std::fs::read(&bak).unwrap(), original, "ไฟล์สำรองต้องไม่ถูกแก้");
        cleanup(&path);
        cleanup(&bak);
        cleanup(&PathBuf::from(format!("{}.before-restore", path.display())));
    }

    #[test]
    fn staff_cannot_restore() {
        let (mut db, path) = temp_db();
        add_test_product(&db, "Current", 10.0, "", 5);
        sync_all(&db);
        let bak = temp_file("bak");
        db.backup(&bak).unwrap();
        login(&db, "staff1", "staff");
        assert_restore_rejected(&mut db, &bak, "เฉพาะเจ้าของร้าน");
        cleanup(&path);
        cleanup(&bak);
    }

    #[test]
    fn staff_cannot_change_shop_data_but_can_set_printer() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Box", 10.0, "A", 5);
        let mv = db.list_movements(MovementFilter::default()).unwrap().pop().unwrap();
        let sale = cash_sale(&db, &pid, 1).unwrap();
        sync_all(&db);
        login(&db, "staff1", "staff");

        let product = SaveProductInput {
            id: Some(pid.clone()), name: "X".into(), size: None, unit: None, price: Some(1.0), min_qty: None,
            sort_order: None, barcode: None, category: None, image: None,
        };
        let adjust = AddMovementInput {
            kind: "ADJUST".into(), product_id: pid.clone(), qty: 99, person: None, note: None,
        };
        let promptpay = HashMap::from([("promptpay_id".to_string(), "0800000000".to_string())]);
        assert!(db.save_product(product).is_err());
        assert!(db.set_product_active(&pid, false).is_err());
        assert!(db.update_products(vec![ProductPatch { id: pid.clone(), price: Some(1.0), ..Default::default() }]).is_err());
        assert!(db.delete_product(&pid).is_err());
        assert!(db.add_movement(adjust).is_err());
        assert!(db.delete_movement(&mv.id).is_err());
        assert!(db.void_sale(&sale.id, "").is_err());
        assert!(db.save_settings(&promptpay).is_err());
        assert!(db.save_staff(vec!["x".into()]).is_err());
        assert!(db.save_categories(vec!["x".into()]).is_err());
        assert!(db.rename_category("A", "B").is_err());
        assert!(db.delete_category("A").is_err());
        assert!(db.set_category_products("B", vec![pid.clone()]).is_err());
        assert_eq!(db.pending_count(), 0);

        // ฟอร์มที่ส่งค่าร้านเดิมมาด้วยต้องบันทึกค่าเครื่องพิมพ์ได้
        let mut form = db.get_settings();
        form.insert("printer".into(), "XP-58".into());
        db.save_settings(&form).unwrap();
        assert_eq!(db.get_local("printer", ""), "XP-58");
        cash_sale(&db, &pid, 1).unwrap();
        cleanup(&path);
    }

    #[test]
    fn push_batches_are_limited_by_size_and_send_everything() {
        let (db, path) = temp_db();
        for i in 0..100 {
            let id = add_test_product(&db, &format!("P{i}"), 1.0, "", 0);
            db.conn
                .execute("UPDATE products SET image = ?1 WHERE id = ?2", params!["a".repeat(30_000), id])
                .unwrap();
        }
        let (mut sent, mut batches) = (0, 0);
        loop {
            let b = db.take_pending(200).unwrap();
            if b.count == 0 {
                break;
            }
            assert!(serde_json::to_string(&b.changes).unwrap().len() < MAX_PUSH_BYTES + 1_000);
            sent += b.changes["products"].as_array().unwrap().len();
            batches += 1;
            db.ack_pending(b.max_seq).unwrap();
        }
        assert_eq!(sent, 100);
        assert!(batches > 1);

        // แถวเดียวที่ใหญ่กว่าเพดานต้องยังส่งได้ ไม่วนค้าง
        db.set_shop_setting("logo", &"a".repeat(MAX_PUSH_BYTES + 1)).unwrap();
        assert_eq!(db.take_pending(200).unwrap().count, 1);
        cleanup(&path);
    }

    #[test]
    fn owner_work_waiting_to_sync_is_detected() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        assert!(db.has_owner_only_pending().unwrap());
        sync_all(&db);
        let sale = cash_sale(&db, &pid, 1).unwrap();
        assert!(!db.has_owner_only_pending().unwrap());
        db.void_sale(&sale.id, "").unwrap();
        assert!(db.has_owner_only_pending().unwrap());
        sync_all(&db);
        db.set_shop_setting("phone", "1").unwrap();
        assert!(db.has_owner_only_pending().unwrap());
        cleanup(&path);
    }

    #[test]
    fn staff_login_does_not_push_the_whole_catalogue() {
        let (db, path) = temp_db();
        add_test_product(&db, "Box", 10.0, "", 0);
        sync_all(&db);
        let shop = ShopInfo { id: "shop-test-1".into(), code: "BP".into(), name: "x".into() };
        login(&db, "staff1", "staff");
        db.attach_shop(&shop).unwrap();
        assert_eq!(db.pending_count(), 0);
        login(&db, "owner1", "owner");
        db.attach_shop(&shop).unwrap();
        assert_eq!(db.pending_count(), 1);
        cleanup(&path);
    }

    #[test]
    fn staff_still_receives_owner_changes() {
        let (owner, po) = temp_db();
        let (staff, ps) = temp_db();
        add_test_product(&owner, "Box", 10.0, "A", 5);
        owner.save_categories(vec!["A".into()]).unwrap();
        owner.set_shop_setting("shop_name", "New name").unwrap();
        login(&staff, "staff1", "staff");
        transfer(&owner, &staff);
        assert_eq!(staff.list_products(true).unwrap()[0].stock_qty, 5);
        assert_eq!(staff.get_settings()["shop_name"], "New name");
        assert_eq!(staff.list_categories(), vec!["A".to_string()]);
        cleanup(&po);
        cleanup(&ps);
    }

    // ---------- ก่อนปล่อย 2.0.9: PP-11, PP-12, PP-23 ----------
    fn close_active(db: &Db) -> Shift {
        let id = db.get_active_shift().unwrap().unwrap().id;
        db.close_shift(CloseShiftInput { shift_id: id, actual_cash: None, actual_transfer: None, note: None }).unwrap()
    }

    #[test]
    fn void_after_shift_close_is_refunded_in_current_shift() {
        let (db, path) = temp_db();
        login(&db, "owner1", "owner");
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        let sale = cash_sale(&db, &pid, 2).unwrap();
        let old = close_active(&db);
        cash_sale(&db, &pid, 5).unwrap();
        db.void_sale(&sale.id, "").unwrap();

        let cur = db.get_active_shift().unwrap().unwrap();
        assert_eq!((cur.cash_sales, cur.total_sales, cur.expected_cash), (30.0, 30.0, 30.0));
        assert_eq!((cur.bill_count, cur.void_count), (1, 1));
        assert!(cur.note.contains(&sale.receipt_no), "{}", cur.note);
        let closed = close_active(&db);
        assert_eq!((closed.cash_sales, closed.expected_cash), (30.0, 30.0));
        let after = db.list_shifts(10).unwrap().into_iter().find(|s| s.id == old.id).unwrap();
        assert_eq!((after.total_sales, after.void_count), (20.0, 0));
        cleanup(&path);
    }

    #[test]
    fn void_with_no_open_shift_opens_one_for_the_refund() {
        let (db, path) = temp_db();
        login(&db, "owner1", "owner");
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        let sale = cash_sale(&db, &pid, 2).unwrap();
        close_active(&db);
        db.void_sale(&sale.id, "").unwrap();
        assert_eq!(db.get_active_shift().unwrap().expect("refund shift").cash_sales, -20.0);
        cleanup(&path);
    }

    #[test]
    fn void_inside_its_own_open_shift_is_not_refunded_twice() {
        let (db, path) = temp_db();
        login(&db, "owner1", "owner");
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        let sale = cash_sale(&db, &pid, 2).unwrap();
        db.void_sale(&sale.id, "").unwrap();
        let sh = db.get_active_shift().unwrap().unwrap();
        assert_eq!((sh.cash_sales, sh.bill_count, sh.void_count), (0.0, 0, 1));
        assert_eq!(sh.note, "");
        cleanup(&path);
    }

    #[test]
    fn refund_shift_reaches_other_devices() {
        let (a, pa) = temp_db();
        let (b, pb) = temp_db();
        login(&a, "owner1", "owner");
        let pid = add_test_product(&a, "Box", 10.0, "", 10);
        let sale = cash_sale(&a, &pid, 2).unwrap();
        close_active(&a);
        transfer(&a, &b);
        a.void_sale(&sale.id, "").unwrap();
        transfer(&a, &b);
        let id = a.get_active_shift().unwrap().unwrap().id;
        let seen = b.list_shifts(10).unwrap().into_iter().find(|s| s.id == id).unwrap();
        assert_eq!(seen.cash_sales, -20.0);
        cleanup(&pa);
        cleanup(&pb);
    }

    #[test]
    fn deleted_product_cannot_be_sold() {
        let (db, path) = temp_db();
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        db.delete_product(&pid).unwrap();
        assert!(cash_sale(&db, &pid, 1).is_err());
        cleanup(&path);
    }

    #[test]
    fn upgrade_from_old_app_fetches_category_and_image_again() {
        let (mut db, path) = temp_db();
        let pid = add_test_product(&db, "Box", 10.0, "", 10);
        db.set_cursor("products", 500).unwrap();
        db.set_cursor("sales", 700).unwrap();
        db.conn.pragma_update(None, "user_version", 6).unwrap();
        db.migrate().unwrap();
        assert_eq!((db.get_cursor("products"), db.get_cursor("sales")), (0, 700));

        let mut row = db.take_pending(200).unwrap().changes["products"][0].clone();
        row["category"] = json!("A");
        row["image"] = json!("IMG");
        let changes = json!({ "products": [row] });
        db.apply_pulled(changes.as_object().unwrap()).unwrap();
        let p = db.list_products(true).unwrap().into_iter().find(|p| p.id == pid).unwrap();
        assert_eq!((p.category.as_str(), db.product_images(&[pid.clone()]).unwrap()[&pid].as_str()), ("A", "IMG"));
        cleanup(&path);
    }

    #[test]
    fn product_list_leaves_images_out_and_they_load_by_id() {
        let (db, path) = temp_db();
        let with = add_test_product(&db, "A", 10.0, "", 0);
        let without = add_test_product(&db, "B", 10.0, "", 0);
        db.conn.execute("UPDATE products SET image = '' WHERE id = ?1", [&without]).unwrap();

        let list = db.list_products(true).unwrap();
        assert!(!serde_json::to_string(&list).unwrap().contains("base64"));
        assert!(list.iter().find(|p| p.id == with).unwrap().has_image);
        assert!(!list.iter().find(|p| p.id == without).unwrap().has_image);

        let images = db.product_images(&[with.clone(), without, "missing".into()]).unwrap();
        assert_eq!(images.len(), 1);
        assert_eq!(images[&with], "data:image/jpeg;base64,/9j/test");
        cleanup(&path);
    }

    #[test]
    fn pulling_back_own_rows_is_not_a_change() {
        let (a, pa) = temp_db();
        let (b, pb) = temp_db();
        let pid = add_test_product(&a, "A", 10.0, "", 5);
        cash_sale(&a, &pid, 1).unwrap();
        let changes = a.take_pending(500).unwrap().changes;

        assert!(!a.apply_pulled(&changes).unwrap(), "แถวของเครื่องตัวเองไม่ควรทำให้หน้าจอโหลดใหม่");
        assert!(b.apply_pulled(&changes).unwrap());
        assert_eq!(stock_of(&b, &pid), 4);
        assert!(!b.apply_pulled(&changes).unwrap());
        cleanup(&pa);
        cleanup(&pb);
    }

    // ---------- รอบทำงานและเงินโอนที่ตรวจได้ ----------
    fn close_input(id: &str, cash: Option<f64>, transfer: Option<f64>) -> CloseShiftInput {
        CloseShiftInput { shift_id: id.into(), actual_cash: cash, actual_transfer: transfer, note: None }
    }

    #[test]
    fn close_shift_keeps_counted_transfer_and_syncs_it() {
        let (a, pa) = temp_db();
        let (b, pb) = temp_db();
        login(&a, "staffa", "staff");
        let id = a.ensure_shift("").unwrap().id;
        let closed = a.close_shift_by_user(close_input(&id, Some(325.0), Some(200.0))).unwrap();
        assert_eq!((closed.actual_cash, closed.actual_transfer, closed.cash_diff), (Some(325.0), Some(200.0), Some(325.0)));
        transfer(&a, &b);
        let seen = b.list_shifts(10).unwrap().into_iter().find(|s| s.id == id).unwrap();
        assert_eq!((seen.actual_cash, seen.actual_transfer), (Some(325.0), Some(200.0)));
        cleanup(&pa);
        cleanup(&pb);
    }

    #[test]
    fn staff_must_count_both_but_owner_may_skip() {
        let (db, path) = temp_db();
        login(&db, "staffa", "staff");
        let id = db.ensure_shift("").unwrap().id;
        for (c, t) in [(None, Some(0.0)), (Some(0.0), None), (None, None)] {
            let err = db.close_shift_by_user(close_input(&id, c, t)).unwrap_err();
            assert_eq!(err, "กรุณากรอกเงินสดและเงินโอนที่ตรวจได้ (ไม่มีให้ใส่ 0)");
        }
        let err = db.close_shift_by_user(close_input(&id, Some(0.0), Some(-1.0))).unwrap_err();
        assert_eq!(err, "ยอดเงินโอนที่ตรวจได้ต้องไม่ติดลบ");
        db.close_shift_by_user(close_input(&id, Some(0.0), Some(0.0))).unwrap();

        login(&db, "owner1", "owner");
        let id = db.ensure_shift("").unwrap().id;
        assert_eq!(db.close_shift_by_user(close_input(&id, None, None)).unwrap().actual_transfer, None);
        cleanup(&path);
    }

    #[test]
    fn staff_login_still_closes_the_previous_users_shift() {
        let (db, path) = temp_db();
        login(&db, "staffa", "staff");
        let old = db.ensure_shift("").unwrap().id;
        login(&db, "staffb", "staff");
        assert_ne!(db.ensure_shift("").unwrap().id, old);
        let closed = db.list_shifts(10).unwrap().into_iter().find(|s| s.id == old).unwrap();
        assert_eq!((closed.status.as_str(), closed.actual_transfer), ("CLOSED", None));
        cleanup(&path);
    }

    #[test]
    fn v10_database_gains_counted_transfer_and_keeps_shifts() {
        let (mut db, path) = temp_db();
        login(&db, "owner1", "owner");
        let id = db.ensure_shift("").unwrap().id;
        db.conn.execute_batch("ALTER TABLE shifts DROP COLUMN actual_transfer; PRAGMA user_version = 10;").unwrap();
        db.close_file().unwrap();
        db.reopen().unwrap();
        let sh = db.list_shifts(10).unwrap().remove(0);
        assert_eq!((sh.id, sh.actual_transfer), (id, None));
        cleanup(&path);
    }

    fn put_shift(db: &Db, id: &str, staff: &str, device_no: i64, opened: &str, closed: Option<&str>) {
        db.conn
            .execute(
                "INSERT INTO shifts (id,shop_id,device_no,staff,status,opened_at,closed_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,'')",
                params![id, db.shop_id(), device_no, staff, if closed.is_some() { "CLOSED" } else { "OPEN" }, opened, closed],
            )
            .unwrap();
    }

    fn put_sale(db: &Db, id: &str, total: f64, created: &str, shift_id: &str) {
        db.conn
            .execute(
                "INSERT INTO sales (id,shop_id,receipt_no,total,paid,change,payment,shift_id,created_at,updated_at)
                 VALUES (?1,?2,?1,?3,?3,0,'CASH',?4,?5,'')",
                params![id, db.shop_id(), total, shift_id, created],
            )
            .unwrap();
        db.conn
            .execute(
                "INSERT INTO sale_items (id,shop_id,sale_id,product_id,name,unit,price,qty,subtotal,created_at)
                 VALUES (?1,?2,?1,'p1','กล่อง','ใบ',?3,1,?3,?4)",
                params![id, db.shop_id(), total, created],
            )
            .unwrap();
    }

    fn bai_ploen_dee(db: &Db) {
        put_shift(db, "sh1", "staffa", 3, "2026-12-25 22:55:53", Some("2026-12-26 01:44:35"));
        put_shift(db, "sh2", "staffa", 3, "2026-12-26 01:49:25", Some("2026-12-26 08:18:29"));
        put_shift(db, "sh3", "staffb", 3, "2026-12-26 08:19:14", None);
        put_sale(db, "b1", 3220.0, "2026-12-25 23:30:00", "sh1");
        put_sale(db, "b2", 352.0, "2026-12-26 00:30:00", "sh1");
        put_sale(db, "b3", 525.0, "2026-12-26 03:00:00", "sh2");
        put_sale(db, "b4", 160.0, "2026-12-26 09:12:00", "sh3");
    }

    /// ยอดของช่วงวันที่ พร้อมตรวจว่ารายงานทุกตัวให้ยอดเดียวกัน
    fn total_of(db: &Db, from: &str, to: &str) -> f64 {
        let opt = |s: &str| (!s.is_empty()).then(|| s.to_string());
        let f = SalesFilter { from: opt(from), to: opt(to), ..Default::default() };
        let total = db.sales_summary(&f).unwrap().total;
        let list: f64 = db.list_sales(&f).unwrap().iter().map(|s| s.total).sum();
        let items: f64 = db
            .sales_item_summary(&f)
            .unwrap()
            .iter()
            .map(|i| i.subtotal)
            .sum();
        assert_eq!((list, items), (total, total), "{from}..{to}");
        total
    }

    #[test]
    fn sales_after_midnight_count_on_the_day_the_round_started() {
        let (db, path) = temp_db();
        bai_ploen_dee(&db);
        assert_eq!(total_of(&db, "2026-12-24", "2026-12-24"), 0.0);
        assert_eq!(total_of(&db, "2026-12-25", "2026-12-25"), 4097.0);
        assert_eq!(total_of(&db, "2026-12-26", "2026-12-26"), 160.0);
        assert_eq!(total_of(&db, "2026-12-25", "2026-12-26"), 4257.0);
        assert_eq!(total_of(&db, "", ""), 4257.0);
        assert_eq!(total_of(&db, "2026-12-26", ""), 160.0);
        assert_eq!(total_of(&db, "", "2026-12-25"), 4097.0);
        cleanup(&path);
    }

    #[test]
    fn forgotten_open_shift_does_not_pull_todays_sales_back() {
        let (db, path) = temp_db();
        put_shift(&db, "old", "staffc", 4, "2026-12-24 23:20:31", None);
        put_sale(&db, "c1", 1.0, "2026-12-25 23:20:30", "old");
        put_sale(&db, "c2", 2.0, "2026-12-26 10:00:00", "old");
        put_sale(&db, "c3", 4.0, "2026-12-26 00:01:00", "");
        assert_eq!(total_of(&db, "2026-12-24", "2026-12-24"), 1.0);
        assert_eq!(total_of(&db, "2026-12-25", "2026-12-25"), 0.0);
        assert_eq!(total_of(&db, "2026-12-26", "2026-12-26"), 6.0);
        cleanup(&path);
    }

    #[test]
    fn long_chain_of_one_account_never_counts_a_bill_twice() {
        let (db, path) = temp_db();
        let start = chrono::NaiveDate::from_ymd_opt(2026, 10, 1).unwrap().and_hms_opt(0, 0, 0).unwrap();
        let at = |min: i64| (start + chrono::Duration::minutes(min)).format("%Y-%m-%d %H:%M:%S").to_string();
        let opens: Vec<i64> = (0..90).map(|i| 360 + i * 480 + i * i * 11 % 101 % 21 - 10).collect();
        for (i, m) in opens.iter().enumerate() {
            let id = format!("c{i}");
            let end = opens.get(i + 1).copied().unwrap_or(m + 480) - 1;
            put_shift(&db, &id, "shared", 9, &at(*m), Some(&at(end)));
            put_sale(&db, &format!("x{i}"), 1.0, &at(m + 5), &id);
            put_sale(&db, &format!("y{i}"), 1.0, &at(m + 400), &id);
        }
        let mut seen: HashMap<String, i32> = HashMap::new();
        for d in 0..32 {
            let day = Some(at(d * 1440)[..10].to_string());
            let f = SalesFilter { from: day.clone(), to: day, ..Default::default() };
            for s in db.list_sales(&f).unwrap() {
                *seen.entry(s.id).or_default() += 1;
            }
        }
        assert_eq!(seen.len(), 180);
        assert!(seen.values().all(|n| *n == 1), "{seen:?}");
        cleanup(&path);
    }

    fn ids(db: &Db, f: SalesFilter) -> Vec<String> {
        let f = db.visible_sales_filter(f).unwrap();
        let list = db.list_sales(&f).unwrap();
        let paid: f64 = list.iter().filter(|s| s.status == "PAID").map(|s| s.total).sum();
        let items: f64 = db.sales_item_summary(&f).unwrap().iter().map(|i| i.subtotal).sum();
        assert_eq!((db.sales_summary(&f).unwrap().total, items), (paid, paid));
        list.into_iter().map(|s| s.id).collect()
    }

    fn of_shift(id: &str, day: &str) -> SalesFilter {
        SalesFilter { shift_id: Some(id.into()), from: Some(day.into()), to: Some(day.into()), ..Default::default() }
    }

    fn shift_ids(h: &HistoryDay) -> Vec<(&str, i64)> {
        h.shifts.iter().map(|s| (s.id.as_str(), s.bills)).collect()
    }

    #[test]
    fn owner_sees_bills_of_one_shift_at_a_time() {
        let (db, path) = temp_db();
        bai_ploen_dee(&db);
        db.set_local("account_role", "owner").unwrap();
        db.set_local("device_no", "5").unwrap();
        put_shift(&db, "mine", "boss", 5, "2026-12-26 10:00:00", None);
        put_shift(&db, "idle", "boss", 6, "2026-12-26 10:30:00", None);
        put_sale(&db, "old", 7.0, "2026-12-25 08:00:00", "");

        // กะของเจ้าของยังไม่มีบิล จึงเปิดมาเจอกะล่าสุดของร้าน
        let h = db.history_shifts(None).unwrap();
        assert_eq!((h.day.as_str(), shift_ids(&h)), ("2026-12-26", vec![("sh3", 1), ("mine", 0), ("sh2", 1)]));
        let h = db.history_shifts(Some("2026-12-25")).unwrap();
        assert_eq!(shift_ids(&h), vec![("sh1", 2), ("", 1)]);
        assert!(db.history_shifts(Some("2026-12-20")).unwrap().shifts.is_empty());

        // กะข้ามเที่ยงคืนได้บิลครบทั้งกะ และแต่ละกะไม่ปนกัน
        assert_eq!(ids(&db, of_shift("sh1", "2026-12-25")), vec!["b2", "b1"]);
        assert_eq!(ids(&db, of_shift("sh2", "2026-12-26")), vec!["b3"]);
        assert_eq!(ids(&db, of_shift("", "2026-12-25")), vec!["old"]);

        put_sale(&db, "b5", 9.0, "2026-12-26 10:05:00", "mine");
        assert_eq!(db.history_shifts(None).unwrap().shifts[0].id, "mine");
        cleanup(&path);
    }

    #[test]
    fn staff_sees_only_the_shift_open_on_this_device() {
        let (db, path) = temp_db();
        bai_ploen_dee(&db);
        db.set_local("account_role", "staff").unwrap();
        db.set_local("device_no", "3").unwrap();
        for f in [SalesFilter::default(), of_shift("sh1", "2026-12-25"), of_shift("", "2026-12-25")] {
            assert_eq!(ids(&db, f), vec!["b4"]);
        }
        for day in [None, Some("2026-12-25")] {
            assert_eq!(shift_ids(&db.history_shifts(day).unwrap()), vec![("sh3", 1)]);
        }
        db.conn.execute("UPDATE shifts SET status='CLOSED', closed_at='2026-12-26 12:00:00'", []).unwrap();
        assert!(ids(&db, of_shift("sh3", "2026-12-26")).is_empty());
        assert!(db.history_shifts(None).unwrap().shifts.is_empty());
        cleanup(&path);
    }

    #[test]
    fn round_join_uses_an_index() {
        let (db, path) = temp_db();
        let (w_sql, binds) = db.sales_where(&SalesFilter::default()).unwrap();
        let mut stmt = db.conn.prepare(&format!("EXPLAIN QUERY PLAN SELECT s.id, rm.s FROM sales s {w_sql}")).unwrap();
        let plan: Vec<String> = stmt
            .query_map(rusqlite::params_from_iter(binds.iter()), |r| r.get(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(plan.iter().any(|p| p.contains("SEARCH rm USING AUTOMATIC")), "{plan:?}");
        cleanup(&path);
    }

    #[test]
    fn bills_can_be_found_by_display_name() {
        let (db, path) = temp_db();
        let p = add_test_product(&db, "กล่อง", 10.0, "", 5);
        db.set_local("logged_in_user", "staffa").unwrap();
        db.create_sale(CreateSaleInput {
            items: vec![CreateSaleItemInput { product_id: p, qty: 1 }],
            payment: Some("CASH".into()),
            paid: Some(10.0),
            cash_amount: None,
            transfer_amount: None,
            discount: None,
            note: None,
            staff: Some("StaffA".into()),
        })
        .unwrap();
        db.set_local("display_names", r#"{"staffa":"ตาล"}"#).unwrap();
        let find = |q: &str| db.list_sales(&SalesFilter { q: Some(q.into()), ..Default::default() }).unwrap().len();
        assert_eq!((find("ตาล"), find("staffa"), find("ไม่มี")), (1, 1, 0));
        cleanup(&path);
    }

    #[test]
    fn bulk_update_changes_only_given_fields_and_is_all_or_nothing() {
        let (db, path) = temp_db();
        let a = add_test_product(&db, "A", 10.0, "น้ำ", 5);
        let b = add_test_product(&db, "B", 20.0, "น้ำ", 5);
        sync_all(&db);
        let patch = |id: &str| ProductPatch { id: id.into(), ..Default::default() };
        let get = |id: &str| db.list_products(true).unwrap().into_iter().find(|p| p.id == id).unwrap();

        for bad in [
            ProductPatch { price: Some(-1.0), ..patch(&b) },
            ProductPatch { min_qty: Some(-1), ..patch(&b) },
            ProductPatch { unit: Some(" ".into()), ..patch(&b) },
            ProductPatch { price: Some(1.0), ..patch("missing") },
        ] {
            assert!(db.update_products(vec![ProductPatch { price: Some(99.0), ..patch(&a) }, bad]).is_err());
        }
        assert_eq!((get(&a).price, db.pending_count()), (10.0, 0));

        db.update_products(vec![
            ProductPatch { price: Some(15.5), ..patch(&a) },
            ProductPatch { active: Some(false), category: Some("".into()), min_qty: Some(0), ..patch(&b) },
        ])
        .unwrap();
        let (pa, pb) = (get(&a), get(&b));
        assert_eq!((pa.price, pa.unit.as_str(), pa.category.as_str(), pa.min_qty, pa.active), (15.5, "ขวด", "น้ำ", 2, 1));
        assert_eq!((pb.price, pb.category.as_str(), pb.min_qty, pb.active, pb.stock_qty), (20.0, "", 0, 0, 5));
        assert_eq!(db.pending_count(), 2);
        cleanup(&path);
    }
}
