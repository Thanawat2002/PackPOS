const Database = require('better-sqlite3');
const { randomUUID } = require('crypto');

let db;

const SCHEMA_VERSION = 4;
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const nowIso = () => new Date().toISOString(); // ใช้ตัดสิน "แก้ล่าสุดชนะ" ตอน sync
const uuid = () => randomUUID();

// ตารางที่ sync และวิธีรวมข้อมูล
//   lww    = แก้ล่าสุดชนะ (เทียบ updated_at)
//   append = เพิ่มอย่างเดียว ไม่แก้ทับ
const SYNC_TABLES = {
  products: { mode: 'lww', shopScoped: false },
  shop_settings: { mode: 'lww', shopScoped: true },
  sales: { mode: 'lww', shopScoped: true },
  sale_items: { mode: 'append', shopScoped: true },
  movements: { mode: 'append', shopScoped: true },
};

// คอลัมน์ที่ส่งขึ้น server (products.stock_qty เป็น cache ในเครื่อง ไม่ส่ง)
const COLUMNS = {
  products: ['id', 'name', 'size', 'unit', 'price', 'sort_order', 'min_qty', 'active', 'updated_at'],
  shop_settings: ['shop_id', 'key', 'value', 'updated_at'],
  sales: ['id', 'shop_id', 'receipt_no', 'total', 'discount', 'note', 'paid', 'change', 'payment', 'status', 'void_reason', 'voided_at', 'staff', 'created_at', 'updated_at'],
  sale_items: ['id', 'shop_id', 'sale_id', 'product_id', 'name', 'size', 'unit', 'price', 'qty', 'subtotal', 'created_at'],
  movements: ['id', 'shop_id', 'doc_no', 'type', 'product_id', 'qty', 'balance_after', 'person', 'note', 'sale_id', 'created_at'],
};

const SCHEMA_V3 = `
  CREATE TABLE products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT 'ใบ',
    price REAL NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    min_qty INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    stock_qty INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE sales (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL DEFAULT '',
    receipt_no TEXT NOT NULL,
    total REAL NOT NULL,
    discount REAL NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    paid REAL NOT NULL,
    change REAL NOT NULL,
    payment TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PAID',
    void_reason TEXT NOT NULL DEFAULT '',
    voided_at TEXT,
    staff TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE sale_items (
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
  CREATE TABLE movements (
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
  CREATE TABLE shop_settings (
    shop_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (shop_id, key)
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    tbl TEXT NOT NULL,
    row_id TEXT NOT NULL,
    UNIQUE (tbl, row_id)
  );
  CREATE INDEX idx_mov_shop_created ON movements(shop_id, created_at);
  CREATE INDEX idx_mov_product ON movements(product_id);
  CREATE INDEX idx_sales_shop_created ON sales(shop_id, created_at);
  CREATE INDEX idx_items_sale ON sale_items(sale_id);
`;

// ---------- migration ----------
/** DB รุ่นก่อน v3 (id เป็นตัวเลข) → ทำให้ครบคอลัมน์ก่อนแปลง */
function legacyUpgrade() {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales (id INTEGER PRIMARY KEY, receipt_no TEXT, total REAL, paid REAL, change REAL,
      payment TEXT, status TEXT DEFAULT 'PAID', void_reason TEXT DEFAULT '', voided_at TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS sale_items (id INTEGER PRIMARY KEY, sale_id INTEGER, product_id INTEGER, name TEXT,
      size TEXT DEFAULT '', unit TEXT, price REAL, qty INTEGER, subtotal REAL);
    CREATE TABLE IF NOT EXISTS movements (id INTEGER PRIMARY KEY, doc_no TEXT, type TEXT, product_id INTEGER, qty INTEGER,
      balance_after INTEGER, person TEXT DEFAULT '', note TEXT DEFAULT '', created_at TEXT);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const p = cols('products');
  if (!p.includes('price')) db.exec('ALTER TABLE products ADD COLUMN price REAL NOT NULL DEFAULT 0');
  if (!p.includes('sort_order')) db.exec('ALTER TABLE products ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
  if (!cols('sales').includes('staff')) db.exec("ALTER TABLE sales ADD COLUMN staff TEXT NOT NULL DEFAULT ''");
  if (!cols('movements').includes('sale_id')) db.exec('ALTER TABLE movements ADD COLUMN sale_id INTEGER');
}

/** แปลง id ตัวเลข → UUID, เพิ่ม shop_id/updated_at, ย้ายตั้งค่าร้านไป shop_settings */
function convertToV3() {
  legacyUpgrade();
  const ts = nowIso();
  const old = {
    products: db.prepare('SELECT * FROM products').all(),
    sales: db.prepare('SELECT * FROM sales').all(),
    sale_items: db.prepare('SELECT * FROM sale_items').all(),
    movements: db.prepare('SELECT * FROM movements').all(),
    settings: db.prepare('SELECT * FROM settings').all(),
  };
  const pid = new Map(old.products.map((r) => [r.id, uuid()]));
  const sid = new Map(old.sales.map((r) => [r.id, uuid()]));

  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    for (const t of ['products', 'sales', 'sale_items', 'movements', 'settings']) db.exec(`DROP TABLE IF EXISTS ${t}`);
    db.exec(SCHEMA_V3);

    const insP = db.prepare(`INSERT INTO products (id,name,size,unit,price,sort_order,min_qty,active,stock_qty,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const r of old.products)
      insP.run(pid.get(r.id), r.name, r.size || '', r.unit || 'ใบ', r.price || 0, r.sort_order || 0, r.min_qty || 0, r.active ?? 1, r.stock_qty || 0, ts);

    const insS = db.prepare(`INSERT INTO sales (id,shop_id,receipt_no,total,paid,change,payment,status,void_reason,voided_at,staff,created_at,updated_at)
      VALUES (?,'',?,?,?,?,?,?,?,?,?,?,?)`);
    for (const r of old.sales)
      insS.run(sid.get(r.id), r.receipt_no, r.total, r.paid, r.change, r.payment, r.status || 'PAID', r.void_reason || '', r.voided_at, r.staff || '', r.created_at, ts);

    const salesCreated = new Map(old.sales.map((r) => [r.id, r.created_at]));
    const insI = db.prepare(`INSERT INTO sale_items (id,shop_id,sale_id,product_id,name,size,unit,price,qty,subtotal,created_at)
      VALUES (?,'',?,?,?,?,?,?,?,?,?)`);
    for (const r of old.sale_items)
      insI.run(uuid(), sid.get(r.sale_id), pid.get(r.product_id), r.name, r.size || '', r.unit, r.price, r.qty, r.subtotal, salesCreated.get(r.sale_id) || ts);

    const insM = db.prepare(`INSERT INTO movements (id,shop_id,doc_no,type,product_id,qty,balance_after,person,note,sale_id,created_at)
      VALUES (?,'',?,?,?,?,?,?,?,?,?)`);
    for (const r of old.movements)
      insM.run(uuid(), r.doc_no, r.type, pid.get(r.product_id), r.qty, r.balance_after, r.person || '', r.note || '', r.sale_id ? sid.get(r.sale_id) : null, r.created_at);

    const insSS = db.prepare("INSERT INTO shop_settings (shop_id,key,value,updated_at) VALUES ('',?,?,?)");
    const insL = db.prepare('INSERT INTO settings (key,value) VALUES (?,?)');
    for (const r of old.settings) (SHOP_KEYS.includes(r.key) ? insSS.run(r.key, r.value, ts) : insL.run(r.key, r.value));
  })();
  db.pragma('foreign_keys = ON');
}

function migrate() {
  const version = db.pragma('user_version', { simple: true });
  if (version >= SCHEMA_VERSION) return;
  if (version < 3) {
    const hasProducts = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='products'").get();
    if (hasProducts) convertToV3();
    else db.exec(SCHEMA_V3);
  }
  if (version === 3) {
    const scols = db.prepare('PRAGMA table_info(sales)').all().map((c) => c.name);
    if (!scols.includes('discount')) db.exec('ALTER TABLE sales ADD COLUMN discount REAL NOT NULL DEFAULT 0');
    if (!scols.includes('note')) db.exec("ALTER TABLE sales ADD COLUMN note TEXT NOT NULL DEFAULT ''");
  }
  db.pragma(`user_version = ${SCHEMA_VERSION}`);
  recomputeStock();
}

function open(file) {
  db = new Database(file);
  db.pragma('journal_mode = WAL');
  migrate();
  return db;
}

function close() {
  if (db) db.close();
  db = null;
}

// ---------- helpers ----------
const local = (key, fallback = '') => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback;
const setLocal = (key, value) =>
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value ?? ''));
const shopId = () => local('shop_id');
const enqueue = (tbl, rowId) => db.prepare('INSERT OR REPLACE INTO outbox (tbl,row_id) VALUES (?,?)').run(tbl, rowId);
const nowLocal = () => db.prepare("SELECT datetime('now','localtime') AS t").get().t;
const productLabel = (p) => [p.name, p.size && `เบอร์ ${p.size}`].filter(Boolean).join(' ');

/** สต๊อก = ผลรวม movements ของร้านนี้ (เป็นข้อมูลหลัก รวมจากทุกเครื่องได้ไม่ชนกัน) */
function recomputeStock() {
  db.prepare(
    `UPDATE products SET stock_qty = COALESCE(
       (SELECT SUM(qty) FROM movements WHERE movements.product_id = products.id AND movements.shop_id = ?), 0)`
  ).run(shopId());
}

/** เลขเอกสาร: [รหัสร้าน+เลขเครื่อง-]PREFIX-000001 กันเลขซ้ำระหว่างเครื่อง */
function nextNo(table, kind) {
  const col = table === 'sales' ? 'receipt_no' : 'doc_no';
  const code = local('shop_code');
  const prefix = code ? `${code}${local('device_no', '1')}-${kind}` : kind;
  const row = db
    .prepare(`SELECT MAX(CAST(substr(${col}, ?) AS INTEGER)) AS n FROM ${table} WHERE ${col} LIKE ? AND shop_id = ?`)
    .get(prefix.length + 2, `${prefix}-%`, shopId());
  return `${prefix}-${String((row.n || 0) + 1).padStart(6, '0')}`;
}

// ---------- products (รายการกลาง ใช้ร่วมทุกสาขา) ----------
function listProducts(includeInactive = false) {
  return db.prepare(`SELECT * FROM products ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY name, size`).all();
}

function saveProduct(p) {
  const name = String(p.name || '').trim();
  if (!name) throw new Error('กรุณาใส่ชื่อสินค้า');
  const price = r2(p.price || 0);
  if (!Number.isFinite(price) || price < 0) throw new Error('ราคาไม่ถูกต้อง');
  const row = {
    id: p.id || uuid(),
    name,
    size: String(p.size || '').trim(),
    unit: String(p.unit || 'ใบ').trim() || 'ใบ',
    price,
    min_qty: Math.max(0, parseInt(p.min_qty, 10) || 0),
    sort_order: parseInt(p.sort_order, 10) || 0,
    updated_at: nowIso(),
  };
  db.transaction(() => {
    db.prepare(
      `INSERT INTO products (id,name,size,unit,price,min_qty,sort_order,updated_at)
       VALUES (@id,@name,@size,@unit,@price,@min_qty,@sort_order,@updated_at)
       ON CONFLICT(id) DO UPDATE SET name=@name, size=@size, unit=@unit, price=@price,
         min_qty=@min_qty, sort_order=@sort_order, updated_at=@updated_at`
    ).run(row);
    enqueue('products', row.id);
  })();
  return row.id;
}

function setProductActive(id, active) {
  db.transaction(() => {
    db.prepare('UPDATE products SET active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, nowIso(), id);
    enqueue('products', id);
  })();
}

// ---------- movements (รับเข้า / เบิกใช้เอง / ปรับยอด) ----------
const PREFIX = { IN: 'IN', OUT: 'OUT', ADJUST: 'ADJ' };

function insertMovement(m) {
  const row = { id: uuid(), shop_id: shopId(), person: '', note: '', sale_id: null, created_at: nowLocal(), ...m };
  db.prepare(
    `INSERT INTO movements (id,shop_id,doc_no,type,product_id,qty,balance_after,person,note,sale_id,created_at)
     VALUES (@id,@shop_id,@doc_no,@type,@product_id,@qty,@balance_after,@person,@note,@sale_id,@created_at)`
  ).run(row);
  enqueue('movements', row.id);
  return row.id;
}

/**
 * type IN:     qty > 0 → เพิ่มสต๊อก
 * type OUT:    qty > 0 → ลดสต๊อก (เบิกใช้เอง ไม่คิดเงิน, ห้ามติดลบ)
 * type ADJUST: qty = ยอดที่นับได้จริง → บันทึกส่วนต่าง
 */
const addMovement = (m) =>
  db.transaction(() => {
    const type = m.type;
    if (!PREFIX[type]) throw new Error('ประเภทรายการไม่ถูกต้อง');
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(m.product_id);
    if (!product) throw new Error('ไม่พบสินค้า');

    const input = parseInt(m.qty, 10);
    if (!Number.isFinite(input) || input < 0 || (type !== 'ADJUST' && input === 0)) throw new Error('จำนวนไม่ถูกต้อง');

    let delta;
    if (type === 'IN') delta = input;
    else if (type === 'OUT') {
      if (input > product.stock_qty) throw new Error(`สต๊อกไม่พอ (คงเหลือ ${product.stock_qty} ${product.unit})`);
      delta = -input;
    } else {
      delta = input - product.stock_qty;
      if (delta === 0) throw new Error('ยอดเท่าเดิม ไม่ต้องปรับ');
    }

    const balance = product.stock_qty + delta;
    db.prepare('UPDATE products SET stock_qty = ? WHERE id = ?').run(balance, product.id);
    const id = insertMovement({
      doc_no: nextNo('movements', PREFIX[type]),
      type,
      product_id: product.id,
      qty: delta,
      balance_after: balance,
      person: String(m.person || '').trim(),
      note: String(m.note || '').trim(),
    });
    return getMovement(id);
  })();

const MOVEMENT_SELECT = `SELECT m.*, COALESCE(p.name, '(ไม่พบสินค้า)') AS name, COALESCE(p.size, '') AS size, COALESCE(p.unit, '') AS unit
  FROM movements m LEFT JOIN products p ON p.id = m.product_id`;

function getMovement(id) {
  return db.prepare(`${MOVEMENT_SELECT} WHERE m.id = ?`).get(id);
}

function listMovements({ from, to, product_id, type } = {}) {
  const where = ['m.shop_id = ?'];
  const args = [shopId()];
  if (from) { where.push('date(m.created_at) >= date(?)'); args.push(from); }
  if (to) { where.push('date(m.created_at) <= date(?)'); args.push(to); }
  if (product_id) { where.push('m.product_id = ?'); args.push(product_id); }
  if (type) { where.push('m.type = ?'); args.push(type); }
  return db
    .prepare(`${MOVEMENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1000`)
    .all(...args);
}

// ---------- sales ----------
/**
 * s = { items: [{ product_id, qty }], payment: 'CASH' | 'TRANSFER', paid, staff }
 * ตัดสต๊อก + บันทึก movement SALE ต่อรายการ ใน transaction เดียว
 */
const createSale = (s) =>
  db.transaction(() => {
    const items = Array.isArray(s.items) ? s.items : [];
    if (!items.length) throw new Error('ยังไม่มีสินค้าในตะกร้า');

    const merged = new Map();
    for (const it of items) {
      const qty = parseInt(it.qty, 10);
      if (!(qty > 0)) throw new Error('จำนวนไม่ถูกต้อง');
      const pid = String(it.product_id);
      merged.set(pid, (merged.get(pid) || 0) + qty);
    }

    const lines = [];
    for (const [pid, qty] of merged) {
      const p = db.prepare('SELECT * FROM products WHERE id = ?').get(pid);
      if (!p || !p.active) throw new Error('มีสินค้าที่ไม่พบหรือปิดใช้งานแล้ว');
      if (qty > p.stock_qty) throw new Error(`${productLabel(p)} สต๊อกไม่พอ (คงเหลือ ${p.stock_qty} ${p.unit})`);
      lines.push({ p, qty, subtotal: r2(p.price * qty) });
    }

    const subtotalSum = r2(lines.reduce((sum, l) => sum + l.subtotal, 0));
    const discount = r2(Math.max(0, Number(s.discount) || 0));
    if (!Number.isFinite(discount) || discount > subtotalSum) throw new Error('ส่วนลดมากกว่ายอดสินค้าไม่ได้');
    const afterDiscount = r2(subtotalSum - discount);
    const vatMode = getShopSetting('vat_mode') || 'NONE';
    const total = vatMode === 'EXCLUDED' ? r2(afterDiscount * 1.07) : afterDiscount;
    const payment = s.payment === 'TRANSFER' ? 'TRANSFER' : 'CASH';
    const paid = payment === 'CASH' ? r2(s.paid) : total;
    if (payment === 'CASH' && (!Number.isFinite(paid) || paid < total)) throw new Error('รับเงินไม่พอ');

    const sale = {
      id: uuid(),
      shop_id: shopId(),
      receipt_no: nextNo('sales', 'R'),
      total,
      discount,
      note: String(s.note || '').trim(),
      paid,
      change: r2(paid - total),
      payment,
      staff: String(s.staff || '').trim(),
      created_at: nowLocal(),
      updated_at: nowIso(),
    };
    db.prepare(
      `INSERT INTO sales (id,shop_id,receipt_no,total,discount,note,paid,change,payment,staff,created_at,updated_at)
       VALUES (@id,@shop_id,@receipt_no,@total,@discount,@note,@paid,@change,@payment,@staff,@created_at,@updated_at)`
    ).run(sale);
    enqueue('sales', sale.id);

    const insItem = db.prepare(
      `INSERT INTO sale_items (id,shop_id,sale_id,product_id,name,size,unit,price,qty,subtotal,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    );
    for (const { p, qty, subtotal } of lines) {
      const itemId = uuid();
      insItem.run(itemId, sale.shop_id, sale.id, p.id, p.name, p.size, p.unit, p.price, qty, subtotal, sale.created_at);
      enqueue('sale_items', itemId);
      const balance = p.stock_qty - qty;
      db.prepare('UPDATE products SET stock_qty = ? WHERE id = ?').run(balance, p.id);
      insertMovement({ doc_no: sale.receipt_no, type: 'SALE', product_id: p.id, qty: -qty, balance_after: balance, sale_id: sale.id, created_at: sale.created_at });
    }
    return getSale(sale.id);
  })();

/** ยกเลิกบิล → คืนสต๊อกทุกรายการ (movement VOID) บิลยังอยู่ในประวัติ */
const voidSale = (id, reason) =>
  db.transaction(() => {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
    if (!sale) throw new Error('ไม่พบบิล');
    if (sale.status === 'VOID') throw new Error('บิลนี้ถูกยกเลิกไปแล้ว');
    const note = String(reason || '').trim();
    db.prepare("UPDATE sales SET status='VOID', void_reason=?, voided_at=?, updated_at=? WHERE id=?").run(note, nowLocal(), nowIso(), id);
    enqueue('sales', id);
    for (const it of db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id)) {
      const p = db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(it.product_id);
      const balance = (p?.stock_qty || 0) + it.qty;
      db.prepare('UPDATE products SET stock_qty = ? WHERE id = ?').run(balance, it.product_id);
      insertMovement({ doc_no: sale.receipt_no, type: 'VOID', product_id: it.product_id, qty: it.qty, balance_after: balance, note, sale_id: id });
    }
    return getSale(id);
  })();

function getSale(id) {
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
  if (!sale) return null;
  sale.items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY rowid').all(id);
  return sale;
}

function salesWhere({ from, to, status, q } = {}) {
  const where = ['shop_id = ?'];
  const args = [shopId()];
  if (from) { where.push('date(created_at) >= date(?)'); args.push(from); }
  if (to) { where.push('date(created_at) <= date(?)'); args.push(to); }
  if (status === 'PAID' || status === 'VOID') { where.push('status = ?'); args.push(status); }
  const term = String(q || '').trim();
  if (term) {
    where.push('(receipt_no LIKE ? OR staff LIKE ? OR note LIKE ?)');
    const like = `%${term}%`;
    args.push(like, like, like);
  }
  return { sql: 'WHERE ' + where.join(' AND '), args };
}

function listSales(filter) {
  const w = salesWhere(filter);
  return db
    .prepare(
      `SELECT s.*,
        (SELECT group_concat(TRIM(name || ' ' || size) || ' x' || qty, ', ') FROM sale_items WHERE sale_id = s.id) AS items_text
       FROM sales s ${w.sql} ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1000`
    )
    .all(...w.args);
}

function salesSummary(filter) {
  const w = salesWhere(filter);
  return db
    .prepare(
      `SELECT
        SUM(status='PAID') AS bills,
        COALESCE(SUM(CASE WHEN status='PAID' THEN total END), 0) AS total,
        COALESCE(SUM(CASE WHEN status='PAID' THEN discount END), 0) AS discount,
        COALESCE(SUM(CASE WHEN status='PAID' AND payment='CASH' THEN total END), 0) AS cash,
        COALESCE(SUM(CASE WHEN status='PAID' AND payment='TRANSFER' THEN total END), 0) AS transfer,
        SUM(status='VOID') AS voided
       FROM sales ${w.sql}`
    )
    .get(...w.args);
}

/** สรุปรายการสินค้าที่ขายได้ในช่วงวันที่ (สำหรับพิมพ์ใบสรุปยอดประจำวัน) */
function salesItemSummary({ from, to } = {}) {
  const where = ["s.shop_id = ?", "s.status = 'PAID'"];
  const args = [shopId()];
  if (from) { where.push('date(s.created_at) >= date(?)'); args.push(from); }
  if (to) { where.push('date(s.created_at) <= date(?)'); args.push(to); }
  return db
    .prepare(
      `SELECT i.name, i.size, i.unit, SUM(i.qty) AS qty, SUM(i.subtotal) AS subtotal
       FROM sale_items i JOIN sales s ON s.id = i.sale_id
       WHERE ${where.join(' AND ')}
       GROUP BY i.product_id, i.name, i.size, i.unit
       ORDER BY subtotal DESC, qty DESC`
    )
    .all(...args);
}

// ---------- settings ----------
// ตั้งค่าของร้าน (sync ระหว่างเครื่องในสาขาเดียวกัน)
const SHOP_KEYS = ['shop_name', 'address', 'phone', 'tax_id', 'vat_mode', 'footer', 'logo', 'qr_image', 'qr_label', 'staff'];
const SHOP_DEFAULTS = { shop_name: 'PackPOS', address: '', phone: '', tax_id: '', vat_mode: 'NONE', footer: 'ขอบคุณค่ะ', logo: '', qr_image: '', qr_label: '' };
// ตั้งค่าเฉพาะเครื่องนี้ (ไม่ sync)
const LOCAL_DEFAULTS = { printer: '', paper_width: '58' };

function getShopSetting(key) {
  return db.prepare('SELECT value FROM shop_settings WHERE shop_id = ? AND key = ?').get(shopId(), key)?.value;
}

function setShopSetting(key, value) {
  const sid = shopId();
  db.prepare(
    `INSERT INTO shop_settings (shop_id,key,value,updated_at) VALUES (?,?,?,?)
     ON CONFLICT(shop_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
  ).run(sid, key, String(value ?? ''), nowIso());
  enqueue('shop_settings', `${sid}|${key}`);
}

function getSettings() {
  const out = { ...SHOP_DEFAULTS, ...LOCAL_DEFAULTS };
  // สาขาที่ยังไม่ได้ตั้งชื่อหัวใบ → ใช้ชื่อสาขาจาก server
  const defaults = { ...SHOP_DEFAULTS, shop_name: local('shop_label') || SHOP_DEFAULTS.shop_name };
  for (const k of Object.keys(SHOP_DEFAULTS)) out[k] = getShopSetting(k) ?? defaults[k];
  for (const k of Object.keys(LOCAL_DEFAULTS)) out[k] = local(k, LOCAL_DEFAULTS[k]);
  return out;
}

function saveSettings(obj) {
  db.transaction(() => {
    for (const k of Object.keys(SHOP_DEFAULTS)) {
      if (k in obj && String(obj[k] ?? '') !== getShopSetting(k)) setShopSetting(k, obj[k]);
    }
    for (const k of Object.keys(LOCAL_DEFAULTS)) if (k in obj) setLocal(k, obj[k]);
  })();
}

// ---------- staff (เก็บเป็น JSON ใน shop_settings.staff) ----------
function listStaff() {
  try {
    return JSON.parse(getShopSetting('staff') || '[]');
  } catch {
    return [];
  }
}

function saveStaff(names) {
  const clean = [...new Set((Array.isArray(names) ? names : []).map((n) => String(n).trim()).filter(Boolean))];
  db.transaction(() => setShopSetting('staff', JSON.stringify(clean)))();
  return clean;
}

async function backup(dest) {
  await db.backup(dest);
}

// ---------- sync support ----------
function getSyncConfig() {
  return {
    server_url: local('server_url'),
    token: local('token'),
    device_no: local('device_no', '1'),
    device_id: local('device_id'),
    shop_id: local('shop_id'),
    shop_code: local('shop_code'),
    shop_label: local('shop_label'),
    last_sync: local('last_sync'),
    last_error: local('last_error'),
  };
}

function setSyncConfig(cfg) {
  db.transaction(() => {
    for (const k of ['server_url', 'token', 'device_no', 'device_id', 'last_sync', 'last_error']) if (k in cfg) setLocal(k, cfg[k]);
  })();
}

/**
 * ผูกเครื่องนี้กับร้าน (หลังตรวจ token กับ server แล้ว)
 * ข้อมูลที่ยังไม่มีร้าน (shop_id = '') จะถูกย้ายเป็นของร้านนี้และเข้าคิวส่งขึ้น server
 */
function attachShop(shop) {
  db.transaction(() => {
    setLocal('shop_id', shop.id);
    setLocal('shop_code', shop.code);
    setLocal('shop_label', shop.name);
    for (const t of ['sales', 'sale_items', 'movements']) {
      const ids = db.prepare(`SELECT id FROM ${t} WHERE shop_id = ''`).all();
      db.prepare(`UPDATE ${t} SET shop_id = ? WHERE shop_id = ''`).run(shop.id);
      for (const { id } of ids) enqueue(t, id);
    }
    // ตั้งค่าร้านที่ยังไม่มีเจ้าของ → ย้ายไปร้านนี้ ถ้าร้านนี้ยังไม่มีค่านั้น
    for (const r of db.prepare("SELECT * FROM shop_settings WHERE shop_id = ''").all()) {
      const exists = db.prepare('SELECT 1 FROM shop_settings WHERE shop_id = ? AND key = ?').get(shop.id, r.key);
      if (!exists) {
        db.prepare('INSERT INTO shop_settings (shop_id,key,value,updated_at) VALUES (?,?,?,?)').run(shop.id, r.key, r.value, r.updated_at);
        enqueue('shop_settings', `${shop.id}|${r.key}`);
      }
    }
    db.prepare("DELETE FROM shop_settings WHERE shop_id = ''").run();
    for (const { id } of db.prepare('SELECT id FROM products').all()) enqueue('products', id);
    db.prepare("DELETE FROM settings WHERE key LIKE 'cursor_%'").run(); // ดึงใหม่ทั้งหมดของร้านนี้
    recomputeStock();
  })();
}

function pendingCount() {
  return db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n;
}

/** รายการที่รอส่ง (สูงสุด limit แถว) จัดกลุ่มตามตาราง */
function takePending(limit = 200) {
  const rows = db.prepare('SELECT * FROM outbox ORDER BY seq LIMIT ?').all(limit);
  const changes = {};
  for (const r of rows) {
    let row;
    if (r.tbl === 'shop_settings') {
      const [sid, key] = r.row_id.split('|');
      row = db.prepare('SELECT * FROM shop_settings WHERE shop_id = ? AND key = ?').get(sid, key);
    } else row = db.prepare(`SELECT * FROM ${r.tbl} WHERE id = ?`).get(r.row_id);
    if (!row) continue;
    // ข้อมูลที่ยังไม่ได้ผูกร้าน ยังไม่ส่ง
    if (SYNC_TABLES[r.tbl].shopScoped && !row.shop_id) continue;
    (changes[r.tbl] ||= []).push(Object.fromEntries(COLUMNS[r.tbl].map((c) => [c, row[c]])));
  }
  return { changes, maxSeq: rows.length ? rows[rows.length - 1].seq : 0, count: rows.length };
}

function ackPending(maxSeq) {
  db.prepare('DELETE FROM outbox WHERE seq <= ?').run(maxSeq);
}

const COL_DEFAULTS = { discount: 0, note: '' };

/** รับข้อมูลจาก server: lww = แทนที่เมื่อใหม่กว่า, append = เพิ่มถ้ายังไม่มี (ไม่เข้าคิวส่งกลับ) */
function applyPulled(changes) {
  db.transaction(() => {
    for (const [tbl, rows] of Object.entries(changes || {})) {
      const spec = SYNC_TABLES[tbl];
      if (!spec || !rows?.length) continue;
      const cols = COLUMNS[tbl];
      const ph = cols.map((c) => `@${c}`).join(',');
      let sql;
      if (spec.mode === 'append') sql = `INSERT OR IGNORE INTO ${tbl} (${cols.join(',')}) VALUES (${ph})`;
      else {
        const key = tbl === 'shop_settings' ? 'shop_id,key' : 'id';
        const upd = cols.filter((c) => !key.split(',').includes(c)).map((c) => `${c}=excluded.${c}`).join(',');
        sql = `INSERT INTO ${tbl} (${cols.join(',')}) VALUES (${ph})
               ON CONFLICT(${key}) DO UPDATE SET ${upd} WHERE excluded.updated_at > ${tbl}.updated_at`;
      }
      const stmt = db.prepare(sql);
      for (const r of rows) stmt.run(Object.fromEntries(cols.map((c) => [c, r[c] ?? COL_DEFAULTS[c] ?? null])));
    }
    recomputeStock();
  })();
}

const getCursor = (tbl) => Number(local(`cursor_${tbl}`, '0')) || 0;
const setCursor = (tbl, v) => setLocal(`cursor_${tbl}`, v);

module.exports = {
  open, close, listProducts, saveProduct, setProductActive,
  addMovement, getMovement, listMovements,
  createSale, voidSale, getSale, listSales, salesSummary, salesItemSummary,
  getSettings, saveSettings, listStaff, saveStaff, backup,
  // sync & local settings
  SYNC_TABLES, getSyncConfig, setSyncConfig, attachShop, pendingCount,
  takePending, ackPending, applyPulled, getCursor, setCursor, recomputeStock,
  getLocal: local, setLocal,
};
