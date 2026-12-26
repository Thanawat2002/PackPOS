// PackPOS sync API + หน้าเว็บเจ้าของ (Cloudflare Worker + D1 + React static assets)
//
// เครื่องหน้าร้านแต่ละเครื่องเก็บข้อมูลใน SQLite ของตัวเอง แล้วเรียก
//   POST /api/push  ส่งรายการที่เปลี่ยนในเครื่องขึ้นมา
//   POST /api/pull  ดึงรายการที่เปลี่ยนจากเครื่องอื่น (ตาม cursor = seq ล่าสุดที่เคยได้)
// สิทธิ์: Authorization: Bearer <token ของร้าน>  → เห็น/เขียนได้เฉพาะข้อมูลร้านตัวเอง
//         Bearer <session token จาก /api/admin/login> หรือ <ADMIN_TOKEN> → หน้าเจ้าของ (/api/admin/*)

import { MAX_SHIFT_SECONDS, secondsBetween, staffHours } from './hours.js';
import { buildProfit, profitRowsSql } from './profit.js';
import { assignRounds, BILL_DAY_SQL, ROUND_JOIN_SQL, roundMapJson } from './rounds.js';

// ต้องตรงกับ COLUMNS / SYNC_TABLES ฝั่งโปรแกรม (db.js)
const TABLES = {
  products: {
    mode: 'lww', scoped: true, key: ['id'],
    cols: ['id', 'shop_id', 'name', 'size', 'unit', 'price', 'sort_order', 'min_qty', 'active', 'barcode', 'category', 'image', 'updated_at'],
  },
  shop_settings: {
    mode: 'lww', scoped: true, key: ['shop_id', 'key'],
    cols: ['shop_id', 'key', 'value', 'updated_at'],
  },
  sales: {
    mode: 'lww', scoped: true, key: ['id'],
    cols: ['id', 'shop_id', 'receipt_no', 'total', 'discount', 'note', 'paid', 'change', 'payment', 'cash_amount', 'transfer_amount', 'status', 'void_reason', 'voided_at', 'staff', 'shift_id', 'void_shift_id', 'created_at', 'updated_at'],
  },
  shifts: {
    mode: 'lww', scoped: true, key: ['id'],
    cols: [
      'id', 'shop_id', 'device_no', 'staff', 'status', 'opened_at', 'closed_at',
      'opening_cash', 'cash_sales', 'transfer_sales', 'total_sales', 'discount_total',
      'bill_count', 'void_count', 'expected_cash', 'actual_cash', 'actual_transfer', 'cash_diff', 'note', 'updated_at',
    ],
  },
  sale_items: {
    mode: 'append', scoped: true, key: ['id'],
    cols: ['id', 'shop_id', 'sale_id', 'product_id', 'name', 'size', 'unit', 'price', 'qty', 'subtotal', 'created_at'],
  },
  movements: {
    mode: 'append', scoped: true, key: ['id'],
    cols: ['id', 'shop_id', 'doc_no', 'type', 'product_id', 'qty', 'balance_after', 'person', 'note', 'sale_id', 'created_at'],
  },
};

const MAX_PUSH_ROWS = 500;
const PULL_LIMIT = 500;
const MAX_CHUNK_BYTES = 1_000_000; // D1 รับ string ได้ไม่เกิน 2 MB ต่อค่า จึงแบ่งชุดก่อนถึงเพดาน
const SEQ_SPAN = 100000; // seq = (เลขรอบ push) * SEQ_SPAN + ลำดับแถวในรอบนั้น

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const fail = (status, error) => json({ ok: false, error }, status);

function cmpSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function checkMinVersion(req, env) {
  const min = String(env.MIN_APP_VERSION || '').trim();
  if (!min) return null;
  const cur = (req.headers.get('x-app-version') || '').trim();
  if (!cur || cmpSemver(cur, min) < 0) {
    return fail(426, `กรุณาอัปเดตโปรแกรม PackPOS เป็นเวอร์ชัน ${min} ขึ้นไป`);
  }
  return null;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function bearer(req) {
  const h = req.headers.get('authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

// รับได้ 2 แบบ: token ของสาขา (แบบเดิม) หรือกุญแจเครื่องที่ได้จาก /api/device/login
// เครื่องที่บัญชีผู้เชื่อมถูกลบไปแล้ว ได้สิทธิ์ต่ำสุด (staff) เพื่อให้บิลที่ค้างยังส่งขึ้นมาได้
async function authShop(req, env) {
  const token = bearer(req);
  if (!token) return null;
  const hash = await sha256(token);
  const byShop = await env.DB.prepare('SELECT id, code, name, plan, expires_at, max_devices, last_seen FROM shops WHERE token_hash = ?').bind(hash).first();
  if (byShop) return byShop;
  return env.DB.prepare(
    `SELECT s.id, s.code, s.name, s.plan, s.expires_at, s.max_devices, s.last_seen,
            d.id AS device_id, d.last_seen AS device_last_seen, d.created_by AS device_user,
            CASE WHEN u.username IS NULL THEN 'staff' WHEN u.shop_id IS NULL THEN 'admin' WHEN u.parent_username != '' THEN 'staff' ELSE 'owner' END AS device_role
     FROM devices d
     JOIN shops s ON s.id = d.shop_id
     LEFT JOIN admin_users u ON u.username = d.created_by
     WHERE d.token_hash = ?`
  ).bind(hash).first();
}

const PLAN_DAYS = { TRIAL: 14, MONTHLY: 30, YEARLY: 365, LIFETIME: null, SUSPENDED: null };
function licensePayload(shop) {
  return {
    shop_id: shop.id,
    plan: shop.plan || 'LIFETIME',
    expires_at: shop.expires_at || null,
    max_devices: Number(shop.max_devices) || 5,
    server_time: new Date().toISOString(),
  };
}

function computeExpiry(current, plan, days) {
  if (plan === 'LIFETIME' || plan === 'SUSPENDED') return null;
  const d = Number(days) || PLAN_DAYS[plan] || 30;
  const now = Date.now();
  const cur = current?.expires_at ? Date.parse(current.expires_at) : 0;
  const base = current?.plan !== 'SUSPENDED' && current?.plan !== 'LIFETIME' && cur > now ? cur : now;
  return new Date(base + d * 86400000).toISOString();
}

function randomLicenseCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  const raw = [...b].map((x) => chars[x % chars.length]).join('');
  return `PACK-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

// บันทึกว่าสาขาและเครื่องติดต่อเข้ามาล่าสุดเมื่อไหร่ (เขียนไม่เกินทุก 2 นาที เพื่อประหยัดโควต้าเขียน)
async function touchShop(req, env, shop) {
  const now = new Date();
  const iso = now.toISOString();
  const stmts = [];
  if (!shop.last_seen || now - new Date(shop.last_seen) >= 120_000) {
    stmts.push(env.DB.prepare('UPDATE shops SET last_seen = ? WHERE id = ?').bind(iso, shop.id));
  }
  if (shop.device_id && (!shop.device_last_seen || now - new Date(shop.device_last_seen) >= 120_000)) {
    const appVer = (req.headers.get('x-app-version') || '').trim().slice(0, 32);
    stmts.push(
      env.DB.prepare(
        'UPDATE devices SET last_seen = ?, app_version = CASE WHEN ? != \'\' THEN ? ELSE app_version END WHERE id = ?'
      ).bind(iso, appVer, appVer, shop.device_id)
    );
  }
  if (stmts.length) await env.DB.batch(stmts);
}

/**
 * upsert ทั้งชุดในคำสั่งเดียวด้วย json_each (ประหยัดจำนวน query ต่อ request)
 * - ตารางของร้าน: บังคับ shop_id = ร้านเจ้าของ token เสมอ
 * - lww: แทนที่เมื่อ updated_at ใหม่กว่า และต้องเป็นแถวของร้านเดียวกัน
 * - append: มีอยู่แล้วไม่แตะ
 */
const COL_DEFAULT_SQL = { discount: '0', note: "''", barcode: "''", category: "''", image: "''", shift_id: "''", void_shift_id: "''", cash_amount: '0', transfer_amount: '0', actual_transfer: 'NULL' };
const NEXT_SEQ = `(SELECT v FROM counter WHERE k = 'seq') * ${SEQ_SPAN}`;

// ?1 = แถว (JSON), ?2 = shop_id, ?3 = ลำดับของแถวแรกในชุดนี้ (seq ต้องไม่ซ้ำเมื่อแบ่งหลายชุด)
function insertSql(name, where = 'true') {
  const t = TABLES[name];
  const select = t.cols.map((c) => {
    if (c === 'shop_id') return '?2';
    const ex = `json_extract(value, '$.${c}')`;
    return c in COL_DEFAULT_SQL ? `COALESCE(${ex}, ${COL_DEFAULT_SQL[c]})` : ex;
  });
  return `INSERT INTO ${name} (${t.cols.join(', ')}, seq)
    SELECT ${select.join(', ')}, ${NEXT_SEQ} + ?3 + CAST(key AS INTEGER) FROM json_each(?1) WHERE ${where}`;
}

// skip = คอลัมน์ที่แอปรุ่นเก่าไม่ได้ส่งมา → คงค่าเดิมไว้ ไม่ทับด้วยค่าว่าง
function upsertSql(name, skip = []) {
  const t = TABLES[name];
  if (t.mode === 'append') return `${insertSql(name)} ON CONFLICT DO NOTHING`;
  const set = t.cols.filter((c) => !t.key.includes(c) && !skip.includes(c)).map((c) => `${c} = excluded.${c}`);
  return `${insertSql(name)} ON CONFLICT(${t.key.join(', ')}) DO UPDATE SET ${set.join(', ')}, seq = excluded.seq
    WHERE excluded.updated_at > ${name}.updated_at AND ${name}.shop_id = excluded.shop_id`;
}

// แบ่งแถวเป็นชุดตามขนาด byte แล้วสร้างคำสั่งละชุด
function chunkedStmts(env, sql, rows, shopId, start = 0) {
  const enc = new TextEncoder();
  const stmts = [];
  let chunk = [];
  let bytes = 0;
  let offset = start;
  const flush = () => {
    if (!chunk.length) return;
    stmts.push(env.DB.prepare(sql).bind(`[${chunk.join(',')}]`, shopId, offset));
    offset += chunk.length;
    chunk = [];
    bytes = 0;
  };
  for (const r of rows) {
    const text = JSON.stringify(r);
    const size = enc.encode(text).length + 1;
    if (bytes + size > MAX_CHUNK_BYTES) flush();
    chunk.push(text);
    bytes += size;
  }
  flush();
  return stmts;
}

// แยกแถวตามคอลัมน์ที่ไม่ได้ส่งมา (ปกติมีกลุ่มเดียว เพราะแอปรุ่นเดียวกันส่งครบเท่ากันทุกแถว)
function upsertStmts(env, name, rows, shopId) {
  const optional = TABLES[name].cols.filter((c) => c in COL_DEFAULT_SQL);
  const groups = new Map();
  for (const r of rows) {
    const skip = optional.filter((c) => r?.[c] === undefined);
    const key = skip.join();
    if (!groups.has(key)) groups.set(key, { skip, rows: [] });
    groups.get(key).rows.push(r);
  }
  let start = 0;
  return [...groups.values()].flatMap((g) => {
    const stmts = chunkedStmts(env, upsertSql(name, g.skip), g.rows, shopId, start);
    start += g.rows.length;
    return stmts;
  });
}

// ---------- สิทธิ์ของ staff ใน push ----------
// staff เพิ่มบิล กะ รับเข้า และเบิกออกได้ แต่แก้สินค้า ตั้งค่าร้าน ยกเลิกบิล หรือปรับยอดไม่ได้
// แถวต้องห้ามถูกข้ามโดยไม่ตอบ error (ไม่งั้นคิวของเครื่องจะค้าง) แล้วส่งค่าที่ถูกต้องกลับไปทับตอน pull
const STAFF_MOVEMENT_TYPES = ['IN', 'OUT', 'SALE', 'VOID'];
const MAX_CLOCK_SKEW_MS = 10 * 60_000;

// ค่าเริ่มต้นต้องตรงกับ SHOP_DEFAULTS ฝั่งโปรแกรม (db.rs)
const settingDefaults = (shop) => ({
  shop_name: shop.name, address: '', phone: '', tax_id: '', vat_mode: 'NONE', footer: 'ขอบคุณค่ะ', logo: '',
  qr_image: '', qr_label: '', promptpay_id: '', show_qr: '1', staff: '[]', categories: '[]',
});

// เวลาที่ใหม่กว่าแถวที่ถูกปฏิเสธ เพื่อให้เครื่องนั้นยอมรับค่าของ server
// คืน null ถ้าเวลาที่ส่งมาผิดรูปหรือล้ำหน้าเกินไป ไม่งั้นเจ้าของจะแก้แถวนั้นไม่ได้จนกว่าจะถึงเวลานั้น
function restampAfter(updatedAt, now) {
  const t = Date.parse(updatedAt);
  if (!Number.isFinite(t) || t > now + MAX_CLOCK_SKEW_MS) return null;
  return new Date(Math.max(now, t + 1)).toISOString();
}

// ส่งค่าเดิมของ server กลับไปให้ทุกเครื่องใหม่ เฉพาะแถวที่เครื่อง staff แก้มาใหม่กว่า
function restoreStmts(env, name, rows, shopId, now) {
  const idCol = TABLES[name].key.at(-1);
  const marks = rows.map((r) => ({ id: r?.[idCol], sent: r?.updated_at, stamp: restampAfter(r?.updated_at, now) }));
  const sql = `UPDATE ${name} SET updated_at = j.stamp, seq = ${NEXT_SEQ} + j.i
    FROM (SELECT ?3 + CAST(key AS INTEGER) AS i, json_extract(value, '$.id') AS id,
                 json_extract(value, '$.sent') AS sent, json_extract(value, '$.stamp') AS stamp FROM json_each(?1)) AS j
    WHERE ${name}.shop_id = ?2 AND ${name}.${idCol} = j.id AND j.sent > ${name}.updated_at AND j.stamp IS NOT NULL`;
  return chunkedStmts(env, sql, marks, shopId);
}

function staffStmts(env, name, rows, shop) {
  const now = Date.now();
  const stampNew = (r) => restampAfter(r.updated_at, now) || new Date(now).toISOString();
  const addMissing = (list) => chunkedStmts(env, `${insertSql(name)} ON CONFLICT DO NOTHING`, list, shop.id);
  if (name === 'products') {
    // สินค้าที่ server ยังไม่มี เก็บไว้แบบปิดขาย ให้เจ้าของตรวจแล้วเปิดเอง
    return [
      ...restoreStmts(env, name, rows, shop.id, now),
      ...addMissing(rows.map((r) => ({ ...r, active: 0, updated_at: stampNew(r) }))),
    ];
  }
  if (name === 'shop_settings') {
    const defaults = settingDefaults(shop);
    const known = rows.filter((r) => Object.hasOwn(defaults, r.key));
    return [
      ...restoreStmts(env, name, known, shop.id, now),
      ...addMissing(known.map((r) => ({ key: r.key, value: defaults[r.key], updated_at: stampNew(r) }))),
    ];
  }
  if (name === 'sales') {
    return [...restoreStmts(env, name, rows, shop.id, now), ...addMissing(rows)];
  }
  if (name === 'movements') {
    // คืนสต๊อกได้เฉพาะบิลที่ server รู้ว่ายกเลิกแล้ว
    const allowed = rows.filter((r) => STAFF_MOVEMENT_TYPES.includes(r.type));
    const where = `json_extract(value, '$.type') != 'VOID' OR EXISTS (
      SELECT 1 FROM sales s WHERE s.id = json_extract(value, '$.sale_id') AND s.shop_id = ?2 AND s.status = 'VOID')`;
    return chunkedStmts(env, `${insertSql(name, `(${where})`)} ON CONFLICT DO NOTHING`, allowed, shop.id);
  }
  return upsertStmts(env, name, rows, shop.id);
}

async function push(req, env, shop) {
  const body = await req.json().catch(() => null);
  const changes = body?.changes || {};
  // เรียงตาม TABLES เสมอ: sales ต้องมาก่อน movements เพื่อให้ตรวจสถานะบิลของรายการคืนสต๊อกได้
  const names = Object.keys(TABLES).filter((n) => Array.isArray(changes[n]) && changes[n].length);
  const total = names.reduce((s, n) => s + changes[n].length, 0);
  if (total > MAX_PUSH_ROWS) return fail(413, `ส่งได้ครั้งละไม่เกิน ${MAX_PUSH_ROWS} แถว`);
  if (!total) return json({ ok: true, accepted: 0 });

  // ทุกคำสั่งใน batch ทำเป็น transaction เดียว → seq เรียงต่อกันไม่ข้าม
  const stmts = [env.DB.prepare("UPDATE counter SET v = v + 1 WHERE k = 'seq'")];
  for (const n of names) {
    stmts.push(...(shop.device_role === 'staff'
      ? staffStmts(env, n, changes[n], shop)
      : upsertStmts(env, n, changes[n], shop.id)));
  }
  await env.DB.batch(stmts);
  return json({ ok: true, accepted: total });
}

async function pull(req, env, shop) {
  const body = await req.json().catch(() => ({}));
  const cursors = body?.cursors || {};
  const changes = {};
  const next = {};
  let more = false;
  const stmts = Object.entries(TABLES).map(([n, t]) => {
    const since = Number(cursors[n]) || 0;
    const where = t.scoped ? 'shop_id = ? AND seq > ?' : 'seq > ?';
    const args = t.scoped ? [shop.id, since] : [since];
    return env.DB.prepare(`SELECT ${t.cols.join(', ')}, seq FROM ${n} WHERE ${where} ORDER BY seq LIMIT ${PULL_LIMIT}`).bind(...args);
  });
  stmts.push(env.DB.prepare(
    `SELECT username, display_name FROM admin_users WHERE display_name != ''
     AND username IN (SELECT username FROM user_shops WHERE shop_id = ?)`
  ).bind(shop.id));
  const results = await env.DB.batch(stmts);
  const names = namesObject(results.at(-1).results);
  Object.keys(TABLES).forEach((n, i) => {
    const rows = results[i].results || [];
    next[n] = rows.length ? rows[rows.length - 1].seq : Number(cursors[n]) || 0;
    if (rows.length === PULL_LIMIT) more = true;
    changes[n] = rows.map(({ seq, ...r }) => r);
  });
  return json({ ok: true, changes, cursors: next, more, names, username: shop.device_user || '', account_role: shop.device_role || '', license: licensePayload(shop) });
}

async function redeemLicense(req, env, shop) {
  const body = await req.json().catch(() => ({}));
  const code = String(body.code || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!code) return fail(400, 'กรุณากรอกรหัสต่ออายุ');
  const key = await env.DB.prepare('SELECT * FROM license_keys WHERE code = ?').bind(code).first();
  if (!key) return fail(404, 'ไม่พบรหัสต่ออายุนี้');
  if (key.used_shop_id) return fail(409, 'รหัสต่ออายุนี้ถูกใช้งานไปแล้ว');
  if (shop.plan === 'SUSPENDED') return fail(403, 'ร้านนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
  if (shop.plan === 'LIFETIME') return fail(409, 'ร้านนี้ใช้งานได้ตลอดชีพอยู่แล้ว ไม่ต้องใช้รหัสต่ออายุ');
  const now = new Date().toISOString();
  const nextExpiry = computeExpiry(shop, key.plan, key.days);
  // คีย์กับวันหมดอายุต้องเปลี่ยนพร้อมกัน และเฉพาะเมื่อแพ็กเกจของร้านยังเป็นค่าที่ใช้คำนวณ
  const [res] = await env.DB.batch([
    env.DB.prepare(`UPDATE license_keys SET used_shop_id = ?1, used_at = ?2 WHERE code = ?3 AND used_shop_id IS NULL
      AND EXISTS (SELECT 1 FROM shops WHERE id = ?1 AND plan = ?4 AND expires_at IS ?5)`)
      .bind(shop.id, now, code, shop.plan, shop.expires_at ?? null),
    env.DB.prepare(`UPDATE shops SET plan = ?1, expires_at = ?2 WHERE id = ?3 AND plan = ?6 AND expires_at IS ?7
      AND EXISTS (SELECT 1 FROM license_keys WHERE code = ?4 AND used_shop_id = ?3 AND used_at = ?5)`)
      .bind(key.plan, nextExpiry, shop.id, code, now, shop.plan, shop.expires_at ?? null),
  ]);
  if (!res.meta.changes) return fail(409, 'ใช้รหัสไม่สำเร็จ รหัสอาจถูกใช้ไปแล้ว กรุณาลองใหม่อีกครั้ง');
  const updated = { ...shop, plan: key.plan, expires_at: nextExpiry };
  return json({ ok: true, license: licensePayload(updated) });
}

// ---------- admin ----------
// เข้าได้ 2 ทาง: session token จากการ login (หน้าเว็บ) หรือ ADMIN_TOKEN (กุญแจสำรอง ใช้เรียก API ตรง)
const SESSION_DAYS = 30;
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const PBKDF2_ITER = 100000; // Workers รองรับสูงสุด 100,000

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));

async function pbkdf2(password, saltHex, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations: iter }, key, 256));
}

async function hashPassword(password) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return `pbkdf2$${PBKDF2_ITER}$${salt}$${await pbkdf2(password, salt, PBKDF2_ITER)}`;
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function verifyPassword(password, stored) {
  const [alg, iter, salt, h] = String(stored).split('$');
  if (alg !== 'pbkdf2' || !salt || !h) return false;
  return safeEqual(await pbkdf2(password, salt, Number(iter)), h);
}

const DUMMY_HASH = `pbkdf2$${PBKDF2_ITER}$${'00'.repeat(16)}$${'00'.repeat(32)}`;

// ตรวจ username/password (ใช้ทั้งหน้าเว็บเจ้าของและการเชื่อมเครื่อง) → { user } ถ้าผ่าน หรือ { error: Response }
async function checkCredentials(env, username, password) {
  const r = await checkCredentialsInner(env, username, password);
  return r instanceof Response ? { error: r } : { user: r };
}

async function checkCredentialsInner(env, username, password) {
  if (!username || !password) return fail(400, 'กรอก username และ password');
  const now = new Date();
  const nowIso = now.toISOString();
  const lockIso = new Date(now.getTime() + LOCK_MINUTES * 60000).toISOString();
  // นับครั้งนี้ก่อนตรวจรหัส ในคำสั่งเดียว → ยิงพร้อมกันกี่ request ก็ตรวจรหัสได้ไม่เกิน MAX_FAILED ครั้ง
  // (locked_until ที่ยังค้างอยู่ตอนผ่านเงื่อนไขนี้ = หมดเวลาล็อกแล้ว จึงเริ่มนับ 1 ใหม่)
  const user = await env.DB.prepare(
    `UPDATE admin_users
     SET failed_count = CASE WHEN locked_until IS NULL THEN failed_count + 1 ELSE 1 END,
         locked_until = CASE WHEN locked_until IS NULL AND failed_count + 1 >= ${MAX_FAILED} THEN ?1 END
     WHERE username = ?2 AND (locked_until IS NULL OR locked_until <= ?3)
     RETURNING *`
  ).bind(lockIso, username, nowIso).first();
  if (!user) {
    const locked = await env.DB.prepare('SELECT locked_until FROM admin_users WHERE username = ?').bind(username).first();
    if (locked) {
      const min = Math.max(1, Math.ceil((new Date(locked.locked_until || lockIso) - now) / 60000));
      return fail(429, `ใส่รหัสผิดหลายครั้ง ลองใหม่ใน ${min} นาที`);
    }
  }
  // ถ้าไม่มี user ก็ยังคำนวณ hash เพื่อให้เวลาตอบใกล้เคียงกัน (เดาไม่ได้ว่ามีชื่อนี้ไหม)
  const ok = await verifyPassword(password, user?.pass_hash || DUMMY_HASH);
  if (!user || !ok) {
    if (user?.locked_until) return fail(429, `ใส่รหัสผิด ${MAX_FAILED} ครั้ง ล็อก ${LOCK_MINUTES} นาที`);
    return fail(401, 'username หรือ password ไม่ถูกต้อง');
  }
  await env.DB.prepare('UPDATE admin_users SET failed_count = 0, locked_until = NULL WHERE username = ?').bind(username).run();
  return user;
}

async function getUserShops(env, username) {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.code, s.name
     FROM user_shops us JOIN shops s ON s.id = us.shop_id
     WHERE us.username = ?
     ORDER BY s.code`
  ).bind(username).all();
  return results || [];
}

async function adminLogin(req, env) {
  const body = await req.json().catch(() => ({}));
  const username = String(body.username || '').trim().toLowerCase();
  const { error, user } = await checkCredentials(env, username, String(body.password || ''));
  if (error) return error;
  if (user.parent_username) {
    return fail(403, 'บัญชีพนักงานใช้สำหรับเข้าสู่ระบบในโปรแกรม PackPOS เท่านั้น');
  }
  let allowedShops = null;
  if (user.shop_id) {
    allowedShops = await getUserShops(env, username);
    if (!allowedShops.length) {
      const fallback = await env.DB.prepare('SELECT id, code, name FROM shops WHERE id = ?').bind(user.shop_id).first();
      if (fallback) allowedShops = [fallback];
    }
    if (!allowedShops.length) return fail(403, 'ไม่พบข้อมูลร้านค้าของบัญชีนี้');
  }
  const now = new Date();
  const token = randomToken();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86400000).toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').bind(now.toISOString()),
    env.DB.prepare('INSERT INTO admin_sessions (token_hash, username, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256(token), username, expires, now.toISOString()),
  ]);
  const primaryShop = allowedShops?.[0] || null;
  return json({
    ok: true,
    token,
    username,
    expires_at: expires,
    role: allowedShops ? 'shop' : 'admin',
    shop_id: primaryShop ? primaryShop.id : null,
    shop: primaryShop,
    shops: allowedShops || [],
  });
}

/**
 * เชื่อมเครื่องหน้าร้านด้วยบัญชีเจ้าของหรือบัญชีลูกค้า
 * - ไม่ส่ง shop_code → คืนรายชื่อร้านที่บัญชีนี้มีสิทธิ์ให้เลือก
 * - ส่ง shop_code + device_id → ออกกุญแจเครื่องใหม่ + เลขเครื่อง (เครื่องเดิมได้เลขเดิม)
 */
async function deviceLogin(req, env) {
  const body = await req.json().catch(() => ({}));
  const username = String(body.username || '').trim().toLowerCase();
  const { error, user } = await checkCredentials(env, username, String(body.password || ''));
  if (error) return error;

  const code = String(body.shop_code || '').trim().toUpperCase();
  if (!code) {
    if (user.shop_id) {
      let allowed = await getUserShops(env, username);
      if (!allowed.length) {
        const fb = await env.DB.prepare('SELECT id, code, name FROM shops WHERE id = ?').bind(user.shop_id).first();
        if (fb) allowed = [fb];
      }
      return json({ ok: true, shops: allowed });
    }
    const { results } = await env.DB.prepare('SELECT id, code, name FROM shops ORDER BY code').all();
    return json({ ok: true, shops: results });
  }
  const deviceId = String(body.device_id || '').trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(deviceId)) return fail(400, 'device_id ไม่ถูกต้อง');
  const shop = await env.DB.prepare('SELECT id, code, name, plan, expires_at, max_devices FROM shops WHERE code = ?').bind(code).first();
  if (!shop) return fail(404, `ไม่พบสาขา ${code}`);
  if (user.shop_id) {
    const allowed = await getUserShops(env, username);
    const ok = allowed.length ? allowed.some((s) => s.id === shop.id) : user.shop_id === shop.id;
    if (!ok) return fail(403, 'บัญชีนี้ไม่มีสิทธิ์เชื่อมต่อร้านนี้');
  }

  const token = randomToken();
  const hash = await sha256(token);
  const deviceName = String(body.device_name || '').trim().slice(0, 80);
  const platform = String(body.platform || '').trim().slice(0, 48);
  const appVersion = (req.headers.get('x-app-version') || '').trim().slice(0, 32);
  const nowIso = new Date().toISOString();

  // ตรวจสิทธิ์การสลับสาขาบนเครื่องเดิม (admin/dev ได้เสมอ, บัญชีลูกค้าดูจาก allow_branch_switch, พนักงานอิงจากเจ้าของ)
  let allowSwitch = !user.shop_id || Boolean(user.allow_branch_switch);
  if (!allowSwitch && user.parent_username) {
    const parent = await env.DB.prepare('SELECT allow_branch_switch FROM admin_users WHERE username = ?')
      .bind(user.parent_username).first();
    if (parent?.allow_branch_switch) allowSwitch = true;
  }

  const existing = await env.DB.prepare(
    `SELECT d.shop_id, d.device_no, s.code AS shop_code, s.name AS shop_name
     FROM devices d LEFT JOIN shops s ON s.id = d.shop_id WHERE d.id = ?`
  ).bind(deviceId).first();
  let deviceNo;
  if (existing && existing.shop_id === shop.id) {
    deviceNo = existing.device_no;
    await env.DB.prepare(
      'UPDATE devices SET token_hash = ?, created_by = ?, device_name = ?, platform = ?, app_version = ?, last_seen = ? WHERE id = ?'
    ).bind(hash, username, deviceName, platform, appVersion, nowIso, deviceId).run();
  } else {
    if (existing && !allowSwitch) {
      const prevLabel = existing.shop_name ? `${existing.shop_name} (${existing.shop_code})` : 'สาขาอื่น';
      return fail(409, `เครื่องนี้ผูกกับสาขา ${prevLabel} อยู่แล้ว เปลี่ยนสาขาไม่ได้ (ติดต่อผู้ดูแลเพื่อปลดล็อก)`);
    }
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE shop_id = ?').bind(shop.id).first();
    const maxDev = Number(shop.max_devices) || 5;
    if ((cnt?.n || 0) >= maxDev) return fail(403, `สาขานี้เชื่อมต่อครบ ${maxDev} เครื่องแล้ว กรุณาติดต่อผู้ดูแลเพื่อเพิ่มสิทธิ์`);
    // เลขถัดไปของสาขานี้ (UNIQUE กันชนกันถ้ามี 2 เครื่องเชื่อมพร้อมกัน → ลองใหม่)
    for (let attempt = 0; ; attempt++) {
      const row = await env.DB.prepare('SELECT COALESCE(MAX(device_no), 0) + 1 AS n FROM devices WHERE shop_id = ?').bind(shop.id).first();
      deviceNo = row.n;
      if (deviceNo > 99) return fail(400, 'สาขานี้มีเครื่องครบ 99 เครื่องแล้ว');
      try {
        if (existing) {
          await env.DB.prepare(
            'UPDATE devices SET shop_id = ?, device_no = ?, token_hash = ?, created_by = ?, device_name = ?, platform = ?, app_version = ?, last_seen = ? WHERE id = ?'
          ).bind(shop.id, deviceNo, hash, username, deviceName, platform, appVersion, nowIso, deviceId).run();
        } else {
          await env.DB.prepare(
            'INSERT INTO devices (id, shop_id, device_no, token_hash, created_by, device_name, platform, app_version, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).bind(deviceId, shop.id, deviceNo, hash, username, deviceName, platform, appVersion, nowIso, nowIso).run();
        }
        break;
      } catch (e) {
        if (attempt >= 3 || !/UNIQUE/i.test(String(e.message))) throw e;
      }
    }
  }
  const accountRole = !user.shop_id ? 'admin' : user.parent_username ? 'staff' : 'owner';
  return json({
    ok: true,
    token,
    device_no: deviceNo,
    username,
    account_role: accountRole,
    allow_branch_switch: allowSwitch,
    shop: { id: shop.id, code: shop.code, name: shop.name },
    license: licensePayload(shop),
  });
}

// คืนข้อมูลผู้ใช้ ('' = เข้าด้วย ADMIN_TOKEN) หรือ null ถ้าไม่มีสิทธิ์
async function authAdmin(req, env) {
  const token = bearer(req);
  if (!token) return null;
  if (env.ADMIN_TOKEN && safeEqual(token, env.ADMIN_TOKEN)) {
    return { username: '', session: null, role: 'admin', shop_id: null, shop: null, shops: null, allowedShopIds: null };
  }
  const hash = await sha256(token);
  const s = await env.DB.prepare(
    `SELECT s.username, s.expires_at, u.shop_id, u.parent_username
     FROM admin_sessions s
     JOIN admin_users u ON u.username = s.username
     WHERE s.token_hash = ?`
  ).bind(hash).first();
  if (!s || new Date(s.expires_at) < new Date() || s.parent_username) return null;
  if (!s.shop_id) {
    return { username: s.username, session: hash, role: 'admin', shop_id: null, shop: null, shops: null, allowedShopIds: null };
  }
  let allowedShops = await getUserShops(env, s.username);
  if (!allowedShops.length) {
    const fb = await env.DB.prepare('SELECT id, code, name FROM shops WHERE id = ?').bind(s.shop_id).first();
    if (fb) allowedShops = [fb];
  }
  const primary = allowedShops[0] || null;
  return {
    username: s.username,
    session: hash,
    role: 'shop',
    shop_id: primary ? primary.id : s.shop_id,
    shop: primary,
    shops: allowedShops,
    allowedShopIds: new Set(allowedShops.map((x) => x.id)),
  };
}

async function adminLogout(env, who) {
  if (who.session) await env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(who.session).run();
  return json({ ok: true });
}

async function adminChangePassword(req, env, who) {
  if (!who.username) return fail(400, 'ต้อง login ด้วย username ก่อน');
  const body = await req.json().catch(() => ({}));
  const oldPw = String(body.old_password || '');
  const newPw = String(body.new_password || '');
  if (newPw.length < 6) return fail(400, 'รหัสผ่านใหม่ต้องยาวอย่างน้อย 6 ตัว');
  const user = await env.DB.prepare('SELECT pass_hash FROM admin_users WHERE username = ?').bind(who.username).first();
  if (!user || !(await verifyPassword(oldPw, user.pass_hash))) return fail(400, 'รหัสผ่านเดิมไม่ถูกต้อง');
  const now = new Date().toISOString();
  // เปลี่ยนรหัสแล้ว ออกจากระบบทุกเครื่อง ยกเว้นเครื่องที่กำลังใช้
  await env.DB.batch([
    env.DB.prepare('UPDATE admin_users SET pass_hash = ?, updated_at = ? WHERE username = ?').bind(await hashPassword(newPw), now, who.username),
    env.DB.prepare('DELETE FROM admin_sessions WHERE username = ? AND token_hash != ?').bind(who.username, who.session),
  ]);
  return json({ ok: true });
}

function randomToken() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function adminCreateShop(req, env) {
  const body = await req.json().catch(() => ({}));
  const code = String(body.code || '').trim().toUpperCase();
  const name = String(body.name || '').trim();
  if (!/^[A-Z0-9]{2,6}$/.test(code)) return fail(400, 'code ต้องเป็น A-Z/0-9 ยาว 2-6 ตัว');
  if (!name) return fail(400, 'ต้องมี name');
  const acc = body.username || body.password ? await validateAccount(env, body) : null;
  if (acc instanceof Response) return acc;
  if (await env.DB.prepare('SELECT 1 FROM shops WHERE code = ?').bind(code).first()) return fail(409, `รหัสสาขา ${code} มีอยู่แล้ว`);
  const plan = String(body.plan || 'TRIAL').toUpperCase();
  if (!(plan in PLAN_DAYS)) return fail(400, 'แพ็กเกจไม่ถูกต้อง');
  const maxDevices = Math.max(1, Math.min(99, parseInt(body.max_devices, 10) || 5));
  const expiresAt = computeExpiry(null, plan, PLAN_DAYS[plan]);
  const token = randomToken();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const stmts = [
    env.DB.prepare('INSERT INTO shops (id, code, name, token_hash, plan, expires_at, max_devices) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, code, name, await sha256(token), plan, expiresAt, maxDevices),
  ];
  if (acc) {
    stmts.push(
      env.DB.prepare('INSERT INTO admin_users (username, pass_hash, shop_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(acc.username, await hashPassword(acc.password), id, now, now),
      env.DB.prepare('INSERT OR IGNORE INTO user_shops (username, shop_id, created_at) VALUES (?, ?, ?)')
        .bind(acc.username, id, now)
    );
  }
  try {
    await env.DB.batch(stmts);
  } catch (e) {
    return fail(409, `สร้างไม่ได้: ${e.message}`);
  }
  // token แสดงครั้งเดียว server เก็บแค่ hash
  return json({ ok: true, shop: { id, code, name }, token, username: acc?.username || null });
}

// ---------- บัญชีสาขา ----------
const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;

// ตรวจ username/password ของบัญชีใหม่ → { username, password } หรือ Response error
async function validateAccount(env, body) {
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!USERNAME_RE.test(username)) return fail(400, 'username ใช้ a-z 0-9 _ . - ยาว 3-32 ตัว');
  if (password.length < 6) return fail(400, 'รหัสผ่านต้องยาวอย่างน้อย 6 ตัว');
  if (await env.DB.prepare('SELECT 1 FROM admin_users WHERE username = ?').bind(username).first()) {
    return fail(409, `username ${username} มีอยู่แล้ว`);
  }
  return { username, password };
}

async function adminListAccounts(env) {
  const [usersRes, linksRes, devCountsRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT u.username, u.shop_id, u.parent_username, u.allow_branch_switch, u.created_at, u.locked_until
       FROM admin_users u WHERE u.shop_id IS NOT NULL AND u.parent_username = '' ORDER BY u.username`
    ),
    env.DB.prepare(
      `SELECT us.username, s.id, s.code, s.name
       FROM user_shops us JOIN shops s ON s.id = us.shop_id
       ORDER BY s.code`
    ),
    env.DB.prepare(
      `SELECT CASE WHEN u.parent_username != '' THEN u.parent_username ELSE d.created_by END AS owner_user,
              COUNT(*) AS n
       FROM devices d
       LEFT JOIN admin_users u ON u.username = d.created_by
       WHERE d.token_hash IS NOT NULL
       GROUP BY owner_user`
    ),
  ]);
  const byUser = new Map();
  for (const row of linksRes.results || []) {
    if (!byUser.has(row.username)) byUser.set(row.username, []);
    byUser.get(row.username).push({ id: row.id, code: row.code, name: row.name });
  }
  const devCountByOwner = new Map();
  for (const row of devCountsRes.results || []) {
    if (row.owner_user) devCountByOwner.set(row.owner_user, Number(row.n) || 0);
  }
  const accounts = (usersRes.results || []).map((u) => {
    const shops = byUser.get(u.username) || [];
    return {
      username: u.username,
      shop_code: shops[0]?.code || '',
      shop_name: shops[0]?.name || '',
      shops,
      allow_branch_switch: Boolean(u.allow_branch_switch),
      device_count: devCountByOwner.get(u.username) || 0,
      created_at: u.created_at,
      locked_until: u.locked_until,
    };
  });
  return json({ ok: true, accounts });
}

async function adminUpdateAccountBranchSwitch(req, env, username) {
  if (!(await shopAccount(env, username))) return fail(404, 'ไม่พบบัญชีลูกค้านี้');
  const body = await req.json().catch(() => ({}));
  const allow = body.allow_branch_switch ? 1 : 0;
  await env.DB.prepare('UPDATE admin_users SET allow_branch_switch = ?, updated_at = ? WHERE username = ?')
    .bind(allow, new Date().toISOString(), username).run();
  return json({ ok: true, username, allow_branch_switch: Boolean(allow) });
}

async function adminListAccountDevices(env, username) {
  if (!(await shopAccount(env, username))) return fail(404, 'ไม่พบบัญชีลูกค้านี้');
  const { results } = await env.DB.prepare(
    `SELECT d.id, d.shop_id, s.code AS shop_code, s.name AS shop_name, d.device_no,
            d.created_by, d.device_name, d.platform, d.app_version, d.last_seen, d.created_at,
            CASE WHEN u.parent_username != '' THEN 'staff' ELSE 'owner' END AS account_type
     FROM devices d
     JOIN shops s ON s.id = d.shop_id
     LEFT JOIN admin_users u ON u.username = d.created_by
     WHERE d.token_hash IS NOT NULL
       AND (d.created_by = ? OR u.parent_username = ?)
     ORDER BY COALESCE(d.last_seen, d.created_at) DESC`
  ).bind(username, username).all();
  return json({ ok: true, username, devices: results || [] });
}

async function adminDeleteDevice(env, deviceId) {
  const r = await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(deviceId).run();
  if (!r.meta.changes) return fail(404, 'ไม่พบเครื่องนี้');
  return json({ ok: true });
}

async function resolveShopCodes(env, body) {
  const rawList = Array.isArray(body.shop_codes) && body.shop_codes.length
    ? body.shop_codes
    : body.shop_code
      ? [body.shop_code]
      : [];
  const codes = [...new Set(rawList.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean))];
  if (!codes.length) return { error: fail(400, 'กรุณาเลือกอย่างน้อย 1 ร้าน') };
  const placeholders = codes.map(() => '?').join(', ');
  const { results } = await env.DB.prepare(`SELECT id, code, name FROM shops WHERE code IN (${placeholders}) ORDER BY code`)
    .bind(...codes).all();
  if ((results || []).length !== codes.length) return { error: fail(404, 'พบรหัสสาขาที่ไม่ถูกต้อง') };
  return { shops: results };
}

async function adminCreateAccount(req, env) {
  const body = await req.json().catch(() => ({}));
  const { error: shopErr, shops } = await resolveShopCodes(env, body);
  if (shopErr) return shopErr;
  const acc = await validateAccount(env, body);
  if (acc instanceof Response) return acc;
  const now = new Date().toISOString();
  const stmts = [
    env.DB.prepare('INSERT INTO admin_users (username, pass_hash, shop_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(acc.username, await hashPassword(acc.password), shops[0].id, now, now),
    ...shops.map((s) =>
      env.DB.prepare('INSERT OR IGNORE INTO user_shops (username, shop_id, created_at) VALUES (?, ?, ?)')
        .bind(acc.username, s.id, now)
    ),
  ];
  await env.DB.batch(stmts);
  return json({ ok: true, username: acc.username, shop: shops[0], shops });
}

async function adminUpdateAccountShops(req, env, username) {
  if (!(await shopAccount(env, username))) return fail(404, 'ไม่พบบัญชีลูกค้านี้');
  const body = await req.json().catch(() => ({}));
  const { error: shopErr, shops } = await resolveShopCodes(env, body);
  if (shopErr) return shopErr;
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('UPDATE admin_users SET shop_id = ?, updated_at = ? WHERE username = ?').bind(shops[0].id, now, username),
    env.DB.prepare('DELETE FROM user_shops WHERE username = ?').bind(username),
    ...shops.map((s) =>
      env.DB.prepare('INSERT INTO user_shops (username, shop_id, created_at) VALUES (?, ?, ?)').bind(username, s.id, now)
    ),
  ]);
  return json({ ok: true, username, shops });
}

// แก้ได้เฉพาะบัญชีสาขา (บัญชีเจ้าของจัดการผ่าน scripts/add-admin.js)
async function shopAccount(env, username) {
  return env.DB.prepare('SELECT username FROM admin_users WHERE username = ? AND shop_id IS NOT NULL').bind(username).first();
}

async function adminResetAccountPassword(req, env, username) {
  if (!(await shopAccount(env, username))) return fail(404, 'ไม่พบบัญชีสาขานี้');
  const body = await req.json().catch(() => ({}));
  const password = String(body.password || '');
  if (password.length < 6) return fail(400, 'รหัสผ่านต้องยาวอย่างน้อย 6 ตัว');
  await env.DB.prepare('UPDATE admin_users SET pass_hash = ?, failed_count = 0, locked_until = NULL, updated_at = ? WHERE username = ?')
    .bind(await hashPassword(password), new Date().toISOString(), username).run();
  return json({ ok: true });
}

async function adminDeleteAccount(env, username) {
  if (!(await shopAccount(env, username))) return fail(404, 'ไม่พบบัญชีสาขานี้');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM user_shops WHERE username = ?').bind(username),
    env.DB.prepare('DELETE FROM admin_sessions WHERE username = ?').bind(username),
    env.DB.prepare('DELETE FROM admin_users WHERE username = ?').bind(username),
  ]);
  return json({ ok: true });
}

// ---------- ชื่อที่แสดง (ประวัติเก็บ username เสมอ แปลงเป็นชื่อตอนแสดงผล) ----------
const namesObject = (rows) => Object.fromEntries((rows || []).map((r) => [r.username, r.display_name]));

async function visibleNames(env, who) {
  const stmt = who.role === 'admin'
    ? env.DB.prepare("SELECT username, display_name FROM admin_users WHERE display_name != ''")
    : env.DB.prepare("SELECT username, display_name FROM admin_users WHERE display_name != '' AND (username = ?1 OR parent_username = ?1)").bind(who.username);
  return namesObject((await stmt.all()).results);
}

// คืนชื่อที่จัดช่องว่างแล้ว หรือ null ถ้ายาวเกิน
function cleanDisplayName(value) {
  const name = String(value ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return [...name].length > 40 ? null : name;
}

async function setDisplayName(req, env, username) {
  const body = await req.json().catch(() => ({}));
  const name = cleanDisplayName(body?.display_name);
  if (name === null) return fail(400, 'ชื่อที่แสดงยาวได้ไม่เกิน 40 ตัว');
  await env.DB.prepare('UPDATE admin_users SET display_name = ?, updated_at = ? WHERE username = ?')
    .bind(name, new Date().toISOString(), username).run();
  return json({ ok: true, username, display_name: name });
}

// ---------- บัญชีพนักงาน (สร้างและจัดการโดยบัญชีลูกค้าเจ้าของร้าน) ----------
async function ownedStaffAccount(env, who, username) {
  if (who.role === 'admin') {
    return env.DB.prepare("SELECT username, parent_username FROM admin_users WHERE username = ? AND parent_username != ''")
      .bind(username).first();
  }
  return env.DB.prepare('SELECT username, parent_username FROM admin_users WHERE username = ? AND parent_username = ?')
    .bind(username, who.username).first();
}

async function listStaffAccounts(env, who) {
  const usersStmt = who.role === 'admin'
    ? env.DB.prepare(
        `SELECT username, display_name, shop_id, parent_username, created_at, locked_until
         FROM admin_users WHERE parent_username != '' ORDER BY parent_username, username`
      )
    : env.DB.prepare(
        `SELECT username, display_name, shop_id, parent_username, created_at, locked_until
         FROM admin_users WHERE parent_username = ? ORDER BY username`
      ).bind(who.username);
  const [usersRes, linksRes] = await env.DB.batch([
    usersStmt,
    env.DB.prepare(
      `SELECT us.username, s.id, s.code, s.name
       FROM user_shops us JOIN shops s ON s.id = us.shop_id
       ORDER BY s.code`
    ),
  ]);
  const byUser = new Map();
  for (const row of linksRes.results || []) {
    if (!byUser.has(row.username)) byUser.set(row.username, []);
    byUser.get(row.username).push({ id: row.id, code: row.code, name: row.name });
  }
  const staff = (usersRes.results || []).map((u) => {
    const shops = (byUser.get(u.username) || []).filter(
      (s) => !who.allowedShopIds || who.allowedShopIds.has(s.id)
    );
    return {
      username: u.username,
      display_name: u.display_name,
      parent_username: u.parent_username,
      shop_code: shops[0]?.code || '',
      shop_name: shops[0]?.name || '',
      shops,
      created_at: u.created_at,
      locked_until: u.locked_until,
    };
  });
  return json({ ok: true, staff });
}

async function createStaffAccount(req, env, who) {
  if (!who.username) return fail(400, 'ต้องเข้าสู่ระบบด้วยชื่อผู้ใช้ก่อน');
  const body = await req.json().catch(() => ({}));
  const { error: shopErr, shops } = await resolveShopCodes(env, body);
  if (shopErr) return shopErr;
  if (who.allowedShopIds && shops.some((s) => !who.allowedShopIds.has(s.id))) {
    return fail(403, 'คุณไม่มีสิทธิ์เพิ่มพนักงานให้ร้านนี้');
  }
  const acc = await validateAccount(env, body);
  if (acc instanceof Response) return acc;
  const displayName = cleanDisplayName(body.display_name);
  if (displayName === null) return fail(400, 'ชื่อที่แสดงยาวได้ไม่เกิน 40 ตัว');
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO admin_users (username, pass_hash, shop_id, parent_username, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(acc.username, await hashPassword(acc.password), shops[0].id, who.username, displayName, now, now),
    ...shops.map((s) =>
      env.DB.prepare('INSERT OR IGNORE INTO user_shops (username, shop_id, created_at) VALUES (?, ?, ?)')
        .bind(acc.username, s.id, now)
    ),
  ]);
  return json({ ok: true, username: acc.username, shops });
}

async function updateStaffShops(req, env, who, username) {
  if (!(await ownedStaffAccount(env, who, username))) return fail(404, 'ไม่พบบัญชีพนักงานนี้');
  const body = await req.json().catch(() => ({}));
  const { error: shopErr, shops } = await resolveShopCodes(env, body);
  if (shopErr) return shopErr;
  if (who.allowedShopIds && shops.some((s) => !who.allowedShopIds.has(s.id))) {
    return fail(403, 'คุณไม่มีสิทธิ์กำหนดร้านนี้ให้พนักงาน');
  }
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('UPDATE admin_users SET shop_id = ?, updated_at = ? WHERE username = ?').bind(shops[0].id, now, username),
    env.DB.prepare('DELETE FROM user_shops WHERE username = ?').bind(username),
    ...shops.map((s) =>
      env.DB.prepare('INSERT INTO user_shops (username, shop_id, created_at) VALUES (?, ?, ?)').bind(username, s.id, now)
    ),
  ]);
  return json({ ok: true, username, shops });
}

async function resetStaffPassword(req, env, who, username) {
  if (!(await ownedStaffAccount(env, who, username))) return fail(404, 'ไม่พบบัญชีพนักงานนี้');
  const body = await req.json().catch(() => ({}));
  const password = String(body.password || '');
  if (password.length < 6) return fail(400, 'รหัสผ่านต้องยาวอย่างน้อย 6 ตัว');
  await env.DB.prepare('UPDATE admin_users SET pass_hash = ?, failed_count = 0, locked_until = NULL, updated_at = ? WHERE username = ?')
    .bind(await hashPassword(password), new Date().toISOString(), username).run();
  return json({ ok: true });
}

async function deleteStaffAccount(env, who, username) {
  if (!(await ownedStaffAccount(env, who, username))) return fail(404, 'ไม่พบบัญชีพนักงานนี้');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM user_shops WHERE username = ?').bind(username),
    env.DB.prepare('DELETE FROM admin_sessions WHERE username = ?').bind(username),
    env.DB.prepare('DELETE FROM admin_users WHERE username = ?').bind(username),
  ]);
  return json({ ok: true });
}

async function adminRotateToken(env, code) {
  const token = randomToken();
  const r = await env.DB.prepare('UPDATE shops SET token_hash = ? WHERE code = ?').bind(await sha256(token), code.toUpperCase()).run();
  if (!r.meta.changes) return fail(404, 'ไม่พบร้าน');
  return json({ ok: true, token });
}

async function adminDeleteShop(env, code) {
  const upper = String(code || '').trim().toUpperCase();
  const shop = await env.DB.prepare('SELECT id, code, name FROM shops WHERE code = ?').bind(upper).first();
  if (!shop) return fail(404, `ไม่พบสาขา ${upper}`);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sale_items WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM sales WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM shifts WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM shift_time_edits WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM movements WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM products WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM product_costs WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM shop_settings WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM devices WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare('DELETE FROM user_shops WHERE shop_id = ?').bind(shop.id),
    env.DB.prepare(
      `UPDATE admin_users
       SET shop_id = COALESCE(
         (SELECT us.shop_id FROM user_shops us WHERE us.username = admin_users.username AND us.shop_id != ? LIMIT 1),
         shop_id
       )
       WHERE shop_id = ?`
    ).bind(shop.id, shop.id),
    env.DB.prepare('DELETE FROM shops WHERE id = ?').bind(shop.id),
  ]);
  return json({ ok: true, deleted: { id: shop.id, code: shop.code, name: shop.name } });
}

function resolveScopeIds(who, requestedShop) {
  const reqId = (requestedShop || '').trim();
  if (who?.allowedShopIds) {
    if (reqId) {
      if (!who.allowedShopIds.has(reqId)) throw Object.assign(new Error('ไม่มีสิทธิ์ดูข้อมูลร้านนี้'), { status: 403 });
      return [reqId];
    }
    return [...who.allowedShopIds];
  }
  return reqId ? [reqId] : null;
}

function inClause(col, ids) {
  if (!ids) return { sql: '', args: [] };
  if (!ids.length) return { sql: ' AND 1 = 0', args: [] };
  if (ids.length === 1) return { sql: ` AND ${col} = ?`, args: [ids[0]] };
  return { sql: ` AND ${col} IN (${ids.map(() => '?').join(', ')})`, args: ids };
}

async function adminListShops(env, who) {
  if (who?.allowedShopIds) {
    const ids = [...who.allowedShopIds];
    if (!ids.length) return json({ ok: true, shops: [] });
    const ph = ids.map(() => '?').join(', ');
    const { results } = await env.DB.prepare(
      `SELECT s.id, s.code, s.name, s.plan, s.expires_at, s.max_devices, s.created_at, s.last_seen,
        (SELECT COUNT(*) FROM devices d WHERE d.shop_id = s.id) AS device_count
       FROM shops s WHERE s.id IN (${ph}) ORDER BY s.code`
    ).bind(...ids).all();
    return json({ ok: true, shops: results });
  }
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.code, s.name, s.plan, s.expires_at, s.max_devices, s.created_at, s.last_seen,
      (SELECT COUNT(*) FROM devices d WHERE d.shop_id = s.id) AS device_count
     FROM shops s ORDER BY s.code`
  ).all();
  return json({ ok: true, shops: results });
}

async function adminUpdateShopLicense(req, env, code) {
  const shop = await env.DB.prepare('SELECT id, code, name, plan, expires_at, max_devices FROM shops WHERE code = ?').bind(code.toUpperCase()).first();
  if (!shop) return fail(404, 'ไม่พบสาขา');
  const body = await req.json().catch(() => ({}));
  const plan = String(body.plan || shop.plan || 'LIFETIME').toUpperCase();
  if (!(plan in PLAN_DAYS)) return fail(400, 'แพ็กเกจไม่ถูกต้อง');
  const maxDevices = body.max_devices != null ? Math.max(1, Math.min(99, parseInt(body.max_devices, 10) || 5)) : shop.max_devices;
  let expiresAt = shop.expires_at;
  if (body.action === 'extend') {
    expiresAt = computeExpiry(shop, plan, body.days || PLAN_DAYS[plan]);
  } else if (plan === 'LIFETIME' || plan === 'SUSPENDED') {
    expiresAt = null;
  } else if (body.expires_at !== undefined) {
    expiresAt = body.expires_at || null;
  } else if (body.days) {
    expiresAt = computeExpiry(null, plan, body.days);
  }
  await env.DB.prepare('UPDATE shops SET plan = ?, expires_at = ?, max_devices = ? WHERE id = ?')
    .bind(plan, expiresAt, maxDevices, shop.id).run();
  return json({ ok: true, shop: { ...shop, plan, expires_at: expiresAt, max_devices: maxDevices } });
}

async function adminListLicenses(env) {
  const { results } = await env.DB.prepare(
    `SELECT k.code, k.plan, k.days, k.note, k.used_shop_id, k.used_at, k.created_by, k.created_at,
      s.code AS shop_code, s.name AS shop_name
     FROM license_keys k LEFT JOIN shops s ON s.id = k.used_shop_id
     ORDER BY k.created_at DESC LIMIT 100`
  ).all();
  return json({ ok: true, licenses: results });
}

async function adminCreateLicense(req, env, who) {
  const body = await req.json().catch(() => ({}));
  const plan = String(body.plan || 'MONTHLY').toUpperCase();
  if (!['TRIAL', 'MONTHLY', 'YEARLY', 'LIFETIME'].includes(plan)) return fail(400, 'แพ็กเกจไม่ถูกต้อง');
  const days = plan === 'LIFETIME' ? null : (parseInt(body.days, 10) || PLAN_DAYS[plan]);
  const note = String(body.note || '').trim().slice(0, 120);
  const code = randomLicenseCode();
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO license_keys (code, plan, days, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(code, plan, days, note, who.username || 'admin', now).run();
  return json({ ok: true, license: { code, plan, days, note, created_at: now } });
}

async function adminDeleteLicense(env, code) {
  const res = await env.DB.prepare('DELETE FROM license_keys WHERE code = ? AND used_shop_id IS NULL').bind(code.toUpperCase()).run();
  if (!res.meta.changes) return fail(404, 'ไม่พบรหัสนี้ หรือรหัสถูกใช้งานไปแล้ว');
  return json({ ok: true });
}

// ---------- รายงานสำหรับเจ้าของ (อ่านอย่างเดียว) ----------
// created_at ของบิลเป็นเวลาท้องถิ่นของเครื่องหน้าร้าน "YYYY-MM-DD HH:MM:SS" จึงเทียบเป็น string ได้ตรงๆ
// from/to ของยอดขายและกะ = วันของรอบทำงาน ไม่ใช่วันตามปฏิทิน (ดู rounds.js)
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
function range(url) {
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (!DAY_RE.test(from || '') || !DAY_RE.test(to || '') || from > to) throw Object.assign(new Error('ช่วงวันที่ไม่ถูกต้อง'), { status: 400 });
  return { from, to };
}

// ต้องอ่านทุกกะ: ร้านที่ใช้บัญชีเดียวทำต่อกันไม่ขาด จุดเริ่มรอบจะเลื่อนถ้าเริ่มอ่านจากกลางทาง ทำให้บิลซ้ำหรือหาย
async function loadRounds(env, scopeIds) {
  const sf = inClause('shop_id', scopeIds);
  const { results } = await env.DB.prepare(`SELECT id, shop_id, device_no, staff, status, opened_at, closed_at
      FROM shifts WHERE 1 = 1${sf.sql}`).bind(...sf.args).all();
  return { rows: results, rounds: assignRounds(results) };
}
// กรองหยาบด้วย created_at ก่อนเพื่อให้ใช้ index ได้ แล้วจึงกรองด้วยวันของบิล
const BILL_RANGE_SQL = `s.created_at >= ? AND s.created_at < ? AND ${BILL_DAY_SQL} BETWEEN ? AND ?`;
const billRangeArgs = (from, to) => [from, addDays(to, 2), from, to];

async function adminSummary(env, url, who) {
  const { from, to } = range(url);
  const chartFrom = [from, addDays(to, -13)].sort()[0]; // กราฟแสดงอย่างน้อย 14 วัน
  const scopeIds = resolveScopeIds(who, url.searchParams.get('shop'));
  const sfShop = inClause('id', scopeIds);
  const sf = inClause('s.shop_id', scopeIds);
  const map = roundMapJson((await loadRounds(env, scopeIds)).rounds, addDays(chartFrom, -1), addDays(to, 1));
  const [shops, daily, top] = await env.DB.batch([
    env.DB.prepare(`SELECT id, code, name, created_at, last_seen FROM shops WHERE 1 = 1${sfShop.sql} ORDER BY code`).bind(...sfShop.args),
    env.DB.prepare(`SELECT s.shop_id, ${BILL_DAY_SQL} AS day,
        SUM(status = 'PAID') AS bills,
        COALESCE(SUM(CASE WHEN status = 'PAID' THEN total END), 0) AS total,
        COALESCE(SUM(CASE WHEN status = 'PAID' AND payment = 'MIXED' THEN cash_amount WHEN status = 'PAID' AND payment = 'CASH' THEN total END), 0) AS cash,
        COALESCE(SUM(CASE WHEN status = 'PAID' AND payment = 'MIXED' THEN transfer_amount WHEN status = 'PAID' AND payment = 'TRANSFER' THEN total END), 0) AS transfer,
        SUM(status = 'VOID') AS voided
      FROM sales s ${ROUND_JOIN_SQL} WHERE ${BILL_RANGE_SQL}${sf.sql} GROUP BY s.shop_id, day ORDER BY day`)
      .bind(map, ...billRangeArgs(chartFrom, to), ...sf.args),
    env.DB.prepare(`SELECT i.product_id, i.name, i.size, i.unit, SUM(i.qty) AS qty, SUM(i.subtotal) AS revenue
      FROM sale_items i JOIN sales s ON s.id = i.sale_id ${ROUND_JOIN_SQL}
      WHERE s.status = 'PAID' AND ${BILL_RANGE_SQL}${sf.sql}
      GROUP BY i.product_id ORDER BY revenue DESC LIMIT 10`).bind(map, ...billRangeArgs(from, to), ...sf.args),
  ]);
  return json({ ok: true, from, to, chart_from: chartFrom, shops: shops.results, daily: daily.results, top: top.results });
}

async function adminStock(env, url, who) {
  const scopeIds = resolveScopeIds(who, url.searchParams.get('shop'));
  const sf = inClause('shop_id', scopeIds);
  const [products, stock] = await env.DB.batch([
    env.DB.prepare(`SELECT id, shop_id, name, size, unit, price, min_qty, active, sort_order FROM products WHERE active >= 0${sf.sql}`).bind(...sf.args),
    env.DB.prepare(`SELECT shop_id, product_id, SUM(qty) AS qty FROM movements WHERE 1 = 1${sf.sql} GROUP BY shop_id, product_id`).bind(...sf.args),
  ]);
  return json({ ok: true, products: products.results, stock: stock.results });
}

// ต้นทุนส่งให้หน้าเว็บเจ้าของเท่านั้น ห้ามเพิ่มใน TABLES เพราะจะ sync ไปเครื่องพนักงาน
async function adminProfit(env, url, who) {
  const { from, to } = range(url);
  const scopeIds = resolveScopeIds(who, url.searchParams.get('shop'));
  const sf = inClause('s.shop_id', scopeIds);
  const sfCost = inClause('shop_id', scopeIds);
  const map = roundMapJson((await loadRounds(env, scopeIds)).rounds, addDays(from, -1), addDays(to, 1));
  const [rows, costs] = await env.DB.batch([
    env.DB.prepare(profitRowsSql(BILL_RANGE_SQL + sf.sql)).bind(map, ...billRangeArgs(from, to), ...sf.args),
    env.DB.prepare(`SELECT product_id, effective_from, cost FROM product_costs WHERE 1 = 1${sfCost.sql}`).bind(...sfCost.args),
  ]);
  return json({ ok: true, from, to, ...buildProfit(rows.results, costs.results) });
}

async function adminListCosts(env, url, who) {
  const sf = inClause('shop_id', resolveScopeIds(who, url.searchParams.get('shop')));
  const [products, costs] = await env.DB.batch([
    env.DB.prepare(`SELECT id, shop_id, name, size, unit, price, min_qty, active, sort_order FROM products WHERE active >= 0${sf.sql}`).bind(...sf.args),
    env.DB.prepare(`SELECT product_id, effective_from, cost, edited_by FROM product_costs WHERE 1 = 1${sf.sql} ORDER BY effective_from DESC`).bind(...sf.args),
  ]);
  return json({ ok: true, products: products.results, costs: costs.results });
}

async function adminSaveCosts(req, env, who) {
  const body = await req.json().catch(() => ({}));
  const from = String(body?.effective_from || '');
  const items = Array.isArray(body?.items) ? body.items : [];
  if (!validLocalTime(`${from} 00:00:00`)) return fail(400, 'วันที่เริ่มใช้ไม่ถูกต้อง');
  if (!items.length || items.length > 1000) return fail(400, 'ใส่ต้นทุนได้ครั้งละ 1–1,000 รายการ');
  if (items.some((i) => typeof i?.cost !== 'number' || !(i.cost >= 0 && i.cost <= 10_000_000))) return fail(400, 'ต้นทุนต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
  const ids = [...new Set(items.map((i) => String(i.product_id || '')))];
  if (ids.length !== items.length) return fail(400, 'มีสินค้าซ้ำในรายการ');
  const { results: found } = await env.DB.prepare('SELECT id, shop_id FROM products WHERE active >= 0 AND id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(ids)).all();
  if (found.length !== ids.length || (who.allowedShopIds && found.some((p) => !who.allowedShopIds.has(p.shop_id)))) {
    return fail(403, 'มีสินค้าที่ไม่พบหรือไม่มีสิทธิ์แก้ต้นทุน');
  }
  await env.DB.prepare(
    `INSERT INTO product_costs (product_id, effective_from, shop_id, cost, edited_by, edited_at)
     SELECT p.id, ?, p.shop_id, json_extract(j.value, '$.cost'), ?, ?
     FROM json_each(?) j JOIN products p ON p.id = json_extract(j.value, '$.product_id') WHERE true
     ON CONFLICT(product_id, effective_from) DO UPDATE SET cost = excluded.cost, edited_by = excluded.edited_by, edited_at = excluded.edited_at`
  ).bind(from, who.username || 'admin', new Date().toISOString(), JSON.stringify(items)).run();
  return json({ ok: true, saved: items.length });
}

async function adminDeleteCost(env, productId, from, who) {
  const c = await env.DB.prepare('SELECT shop_id FROM product_costs WHERE product_id = ? AND effective_from = ?').bind(productId, from).first();
  if (!c) return fail(404, 'ไม่พบต้นทุนนี้');
  if (who.allowedShopIds && !who.allowedShopIds.has(c.shop_id)) return fail(403, 'ไม่มีสิทธิ์ลบต้นทุนนี้');
  await env.DB.prepare('DELETE FROM product_costs WHERE product_id = ? AND effective_from = ?').bind(productId, from).run();
  return json({ ok: true });
}

async function adminDeleteProduct(env, id, who) {
  const prod = await env.DB.prepare('SELECT id, shop_id, name FROM products WHERE id = ?').bind(id).first();
  if (!prod) return fail(404, 'ไม่พบสินค้านี้');
  if (who?.allowedShopIds && !who.allowedShopIds.has(prod.shop_id)) {
    return fail(403, 'ไม่มีสิทธิ์ลบสินค้านี้');
  }
  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE counter SET v = v + 1 WHERE k = 'seq'"),
    env.DB.prepare(
      `UPDATE products SET active = -1, updated_at = ?, seq = (SELECT v FROM counter WHERE k = 'seq') * ${SEQ_SPAN} WHERE id = ?`
    ).bind(nowIso, id),
  ]);
  return json({ ok: true, id });
}

// ลบจากเว็บ = เพิ่มรายการกลับยอด ไม่ลบแถวเดิม เพราะเครื่องหน้าร้านรับรู้ได้เฉพาะแถวที่เพิ่มเข้ามา
// id คงที่ต่อรายการเดิม → กดซ้ำหรือกดพร้อมกันก็กลับยอดครั้งเดียว
const REVERSAL_PREFIX = 'rev-';
// created_at ของร้านเป็นเวลาท้องถิ่น (ไทย UTC+7) "YYYY-MM-DD HH:MM:SS"
const shopLocalNow = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');

async function adminListMovements(env, url, who) {
  const scopeIds = resolveScopeIds(who, url.searchParams.get('shop'));
  const sf = inClause('m.shop_id', scopeIds);
  const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get('limit'), 10) || 50));
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.shop_id, s.code AS shop_code, s.name AS shop_name,
            m.doc_no, m.type, m.product_id, m.qty, m.balance_after, m.person, m.note, m.created_at,
            (m.id NOT LIKE '${REVERSAL_PREFIX}%' AND NOT EXISTS (SELECT 1 FROM movements r WHERE r.id = '${REVERSAL_PREFIX}' || m.id)) AS can_reverse,
            COALESCE(p.name, '') AS name, COALESCE(p.size, '') AS size, COALESCE(p.unit, 'ใบ') AS unit
     FROM movements m
     LEFT JOIN products p ON p.id = m.product_id
     LEFT JOIN shops s ON s.id = m.shop_id
     WHERE m.type IN ('IN', 'OUT', 'ADJUST')${sf.sql}
     ORDER BY m.created_at DESC
     LIMIT ?`
  ).bind(...sf.args, limit).all();
  return json({ ok: true, movements: results || [] });
}

async function adminDeleteMovement(env, id, who) {
  const mv = await env.DB.prepare('SELECT id, shop_id, type FROM movements WHERE id = ?').bind(id).first();
  if (!mv) return fail(404, 'ไม่พบรายการความเคลื่อนไหวนี้');
  if (who?.allowedShopIds && !who.allowedShopIds.has(mv.shop_id)) {
    return fail(403, 'ไม่มีสิทธิ์ลบรายการนี้');
  }
  if (!['IN', 'OUT', 'ADJUST'].includes(mv.type)) {
    return fail(400, 'ลบได้เฉพาะรายการรับเข้า / เบิกออก / ปรับสต๊อกเท่านั้น (รายการขายให้ยกเลิกที่หน้าบิล)');
  }
  if (id.startsWith(REVERSAL_PREFIX)) return fail(400, 'รายการนี้เป็นการกลับยอด ลบซ้ำไม่ได้');
  const [, added] = await env.DB.batch([
    env.DB.prepare("UPDATE counter SET v = v + 1 WHERE k = 'seq'"),
    env.DB.prepare(
      `INSERT INTO movements (id, shop_id, doc_no, type, product_id, qty, balance_after, person, note, sale_id, created_at, seq)
       SELECT '${REVERSAL_PREFIX}' || m.id, m.shop_id, m.doc_no, 'ADJUST', m.product_id, -m.qty,
              (SELECT SUM(b.qty) FROM movements b WHERE b.shop_id = m.shop_id AND b.product_id = m.product_id) - m.qty,
              ?, 'กลับยอดรายการ ' || m.doc_no, NULL, ?, ${NEXT_SEQ}
       FROM movements m WHERE m.id = ?
       ON CONFLICT DO NOTHING`
    ).bind(who?.username || 'admin', shopLocalNow(), id),
  ]);
  if (!added.meta.changes) return fail(409, 'รายการนี้ถูกกลับยอดไปแล้ว');
  return json({ ok: true, id });
}

async function deviceDeleteMovement(env, id, shop) {
  if (shop.device_role === 'staff') {
    return fail(403, 'เฉพาะเจ้าของร้านเท่านั้นที่ลบความเคลื่อนไหวสต๊อกได้');
  }
  const mv = await env.DB.prepare('SELECT id, shop_id, type FROM movements WHERE id = ? AND shop_id = ?')
    .bind(id, shop.id).first();
  if (!mv) return json({ ok: true, id }); // ถ้ายังไม่เคยซิงค์ขึ้น server ก็ถือว่าลบสำเร็จ
  if (!['IN', 'OUT', 'ADJUST'].includes(mv.type)) {
    return fail(400, 'ลบได้เฉพาะรายการรับเข้า / เบิกออก / ปรับสต๊อกเท่านั้น');
  }
  // แอปถึง 2.0.8 ลบแถวในเครื่องตามหลัง จึงยังลบจริงที่นี่ แต่ห้ามลบคู่ที่กลับยอดแล้ว ไม่งั้นยอดถูกหักสองรอบ
  const r = id.startsWith(REVERSAL_PREFIX) ? null : await env.DB.prepare(
    `DELETE FROM movements WHERE id = ?1 AND shop_id = ?2
     AND NOT EXISTS (SELECT 1 FROM movements r WHERE r.id = '${REVERSAL_PREFIX}' || ?1)`
  ).bind(id, shop.id).run();
  if (!r?.meta.changes) return fail(409, 'รายการนี้ถูกกลับยอดจากหน้าเว็บแล้ว ไม่ต้องลบซ้ำ');
  return json({ ok: true, id });
}

async function adminSales(env, url, who) {
  const { from, to } = range(url);
  const scopeIds = resolveScopeIds(who, url.searchParams.get('shop'));
  const sf = inClause('s.shop_id', scopeIds);
  const map = roundMapJson((await loadRounds(env, scopeIds)).rounds, addDays(from, -1), addDays(to, 1));
  const status = url.searchParams.get('status') || '';
  const st = ['PAID', 'VOID'].includes(status) ? { sql: ' AND s.status = ?', args: [status] } : { sql: '', args: [] };
  const { results } = await env.DB.prepare(`SELECT s.id, s.shop_id, s.receipt_no, s.total, s.discount, s.note, s.paid, s.change, s.payment, s.cash_amount, s.transfer_amount, s.status, s.void_reason, s.voided_at, s.staff, s.created_at
      FROM sales s ${ROUND_JOIN_SQL} WHERE ${BILL_RANGE_SQL}${sf.sql}${st.sql} ORDER BY s.created_at DESC LIMIT 1000`)
    .bind(map, ...billRangeArgs(from, to), ...sf.args, ...st.args).all();
  return json({ ok: true, sales: results, truncated: results.length === 1000 });
}

async function adminSaleItems(env, id, who) {
  if (who?.allowedShopIds) {
    const row = await env.DB.prepare('SELECT shop_id FROM sales WHERE id = ?').bind(id).first();
    if (!row || !who.allowedShopIds.has(row.shop_id)) return fail(403, 'ไม่มีสิทธิ์ดูรายการบิลนี้');
  }
  const { results } = await env.DB.prepare('SELECT name, size, unit, price, qty, subtotal FROM sale_items WHERE sale_id = ? ORDER BY rowid').bind(id).all();
  return json({ ok: true, items: results });
}

// รอบของพนักงาน = ไม่ใช่บัญชีเจ้าของ/แอดมิน ถ้าบัญชีถูกลบไปแล้วให้เหลือเฉพาะรอบที่มีบิล ประวัติยอดขายจะได้ไม่หาย
async function onlyStaffRounds(env, groups) {
  const { results: users } = await env.DB.prepare('SELECT username, parent_username FROM admin_users').all();
  const isStaff = new Map(users.map((u) => [u.username, Boolean(u.parent_username)]));
  const known = (g) => isStaff.get(String(g.staff).trim().toLowerCase());
  const unknownIds = groups.filter((g) => known(g) === undefined).flatMap((g) => g.ids);
  const { results: sold } = await env.DB.prepare('SELECT DISTINCT shift_id FROM sales WHERE shift_id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(unknownIds)).all();
  const hasBills = new Set(sold.map((r) => r.shift_id));
  return groups.filter((g) => known(g) ?? g.ids.some((id) => hasBills.has(id)));
}

async function adminShifts(env, url, who) {
  const { from, to } = range(url);
  const scopeIds = resolveScopeIds(who, url.searchParams.get('shop'));
  const status = (url.searchParams.get('status') || '').toUpperCase();
  const staffQ = (url.searchParams.get('staff') || '').trim().toLowerCase();
  const { rows, rounds } = await loadRounds(env, scopeIds);
  const names = staffQ ? await visibleNames(env, who) : {};
  const matchStaff = (staff) => {
    const u = String(staff).trim().toLowerCase();
    return u.includes(staffQ) || (names[u] || '').toLowerCase().includes(staffQ);
  };

  // กรองทั้งรอบพร้อมกัน ไม่ให้ได้มาแค่บางกะของรอบ
  const groups = new Map();
  for (const r of rows) {
    const { round_id, round_day, round_started_at } = rounds.get(r.id);
    if (!groups.has(round_id)) groups.set(round_id, { day: round_day, start: round_started_at, staff: r.staff, open: false, ids: [] });
    const g = groups.get(round_id);
    g.ids.push(r.id);
    if (r.status === 'OPEN') g.open = true;
  }
  let picked = [...groups.values()]
    .filter((g) => g.open || (g.day >= from && g.day <= to))
    .filter((g) => !['OPEN', 'CLOSED'].includes(status) || g.open === (status === 'OPEN'))
    .filter((g) => matchStaff(g.staff))
    .sort((a, b) => b.open - a.open || (a.start < b.start ? 1 : -1));
  if (url.searchParams.get('role') === 'staff') picked = await onlyStaffRounds(env, picked);
  const ids = [];
  let truncated = false;
  for (const g of picked) {
    if (ids.length + g.ids.length > 500) {
      truncated = true;
      break;
    }
    ids.push(...g.ids);
  }

  const { results } = await env.DB.prepare(
    `SELECT sh.id, sh.shop_id, s.code AS shop_code, s.name AS shop_name,
            sh.device_no, sh.staff, sh.status, sh.opened_at, sh.closed_at,
            sh.opening_cash, sh.cash_sales, sh.transfer_sales, sh.total_sales,
            sh.discount_total, sh.bill_count, sh.void_count,
            sh.expected_cash, sh.actual_cash, sh.actual_transfer, sh.cash_diff, sh.note, sh.updated_at,
            (SELECT COUNT(*) FROM movements m WHERE m.shop_id = sh.shop_id AND m.type = 'IN' AND m.created_at >= sh.opened_at AND (sh.closed_at IS NULL OR m.created_at <= sh.closed_at)) AS stock_in_count,
            (SELECT COALESCE(SUM(m.qty), 0) FROM movements m WHERE m.shop_id = sh.shop_id AND m.type = 'IN' AND m.created_at >= sh.opened_at AND (sh.closed_at IS NULL OR m.created_at <= sh.closed_at)) AS stock_in_qty,
            (SELECT COUNT(*) FROM movements m WHERE m.shop_id = sh.shop_id AND m.type = 'OUT' AND m.created_at >= sh.opened_at AND (sh.closed_at IS NULL OR m.created_at <= sh.closed_at)) AS stock_out_count,
            (SELECT COALESCE(SUM(ABS(m.qty)), 0) FROM movements m WHERE m.shop_id = sh.shop_id AND m.type = 'OUT' AND m.created_at >= sh.opened_at AND (sh.closed_at IS NULL OR m.created_at <= sh.closed_at)) AS stock_out_qty
     FROM shifts sh
     LEFT JOIN shops s ON s.id = sh.shop_id
     WHERE sh.id IN (SELECT value FROM json_each(?))
     ORDER BY CASE WHEN sh.status = 'OPEN' THEN 0 ELSE 1 END, sh.opened_at DESC`
  ).bind(JSON.stringify(ids)).all();

  const shifts = (results || []).map((sh) => ({ ...sh, ...rounds.get(sh.id) }));
  // สำหรับกะที่ยังเปิดอยู่ (OPEN) คำนวณยอดสดจากบิลที่ซิงค์ขึ้นมาแล้วให้เจ้าของเห็นแบบเรียลไทม์
  const openIds = shifts.filter((x) => x.status === 'OPEN').map((x) => x.id);
  if (openIds.length) {
    const ph = openIds.map(() => '?').join(', ');
    const { results: liveRows } = await env.DB.prepare(
      `SELECT sid AS shift_id,
              SUM(sign = 1) AS bill_count,
              SUM(status = 'VOID') AS void_count,
              COALESCE(SUM(sign * total), 0) AS total_sales,
              COALESCE(SUM(CASE WHEN sign = 1 THEN discount ELSE 0 END), 0) AS discount_total,
              COALESCE(SUM(sign * CASE payment WHEN 'MIXED' THEN cash_amount WHEN 'CASH' THEN total ELSE 0 END), 0) AS cash_sales,
              COALESCE(SUM(sign * CASE payment WHEN 'MIXED' THEN transfer_amount WHEN 'TRANSFER' THEN total ELSE 0 END), 0) AS transfer_sales
       FROM (
         SELECT shift_id AS sid, CASE WHEN status = 'PAID' THEN 1 ELSE 0 END AS sign, status, payment, total, discount, cash_amount, transfer_amount
         FROM sales WHERE shift_id IN (${ph}) AND (status = 'PAID' OR void_shift_id = '')
         UNION ALL
         SELECT void_shift_id, -1, status, payment, total, discount, cash_amount, transfer_amount
         FROM sales WHERE void_shift_id IN (${ph}) AND status = 'VOID'
       ) GROUP BY sid`
    ).bind(...openIds, ...openIds).all();
    const liveById = new Map((liveRows || []).map((r) => [r.shift_id, r]));
    for (const sh of shifts) {
      if (sh.status === 'OPEN') {
        const lv = liveById.get(sh.id);
        if (lv) {
          sh.bill_count = Number(lv.bill_count) || 0;
          sh.void_count = Number(lv.void_count) || 0;
          sh.total_sales = Math.round((Number(lv.total_sales) || 0) * 100) / 100;
          sh.discount_total = Math.round((Number(lv.discount_total) || 0) * 100) / 100;
          sh.cash_sales = Math.round((Number(lv.cash_sales) || 0) * 100) / 100;
          sh.transfer_sales = Math.round((Number(lv.transfer_sales) || 0) * 100) / 100;
        }
        sh.expected_cash = Math.round(((Number(sh.opening_cash) || 0) + (Number(sh.cash_sales) || 0)) * 100) / 100;
      }
    }
  }
  return json({ ok: true, shifts, truncated });
}

// ---------- ชั่วโมงพนักงานรายเดือน ----------
async function adminHours(env, url, who) {
  const month = url.searchParams.get('month') || '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail(400, 'เดือนไม่ถูกต้อง');
  const scopeIds = resolveScopeIds(who, url.searchParams.get('shop'));
  const sf = inClause('shop_id', scopeIds);
  const sfShop = inClause('id', scopeIds);
  const [shifts, edits, shops] = await env.DB.batch([
    env.DB.prepare(`SELECT id, shop_id, device_no, staff, opened_at, closed_at FROM shifts WHERE 1 = 1${sf.sql}`).bind(...sf.args),
    env.DB.prepare(`SELECT * FROM shift_time_edits WHERE 1 = 1${sf.sql}`).bind(...sf.args),
    env.DB.prepare(`SELECT id, code, name FROM shops WHERE 1 = 1${sfShop.sql}`).bind(...sfShop.args),
  ]);
  let staff = staffHours(shifts.results, new Map(edits.results.map((e) => [e.shift_id, e])), month, shopLocalNow());
  if (url.searchParams.get('role') === 'staff') {
    const keep = new Set((await onlyStaffRounds(env, staff.map((p) => ({ staff: p.staff, ids: p.shifts.map((s) => s.id) })))).map((g) => g.staff));
    staff = staff.filter((p) => keep.has(p.staff));
  }
  // บิลสุดท้ายช่วยให้เจ้าของเดาเวลาเลิกงานจริงของกะที่ลืมปิดได้
  const { results: bills } = await env.DB.prepare(
    `SELECT shift_id, COUNT(*) AS bills, MAX(created_at) AS last_bill_at FROM sales
     WHERE shift_id IN (SELECT value FROM json_each(?)) GROUP BY shift_id`
  ).bind(JSON.stringify(staff.flatMap((p) => p.shifts.map((s) => s.id)))).all();
  const billOf = new Map(bills.map((b) => [b.shift_id, b]));
  const shopOf = new Map(shops.results.map((s) => [s.id, s]));
  for (const p of staff) {
    p.shifts = p.shifts.map((s) => ({
      ...s,
      shop_code: shopOf.get(s.shop_id)?.code || '',
      shop_name: shopOf.get(s.shop_id)?.name || '',
      bills: billOf.get(s.id)?.bills || 0,
      last_bill_at: billOf.get(s.id)?.last_bill_at || null,
    }));
  }
  return json({ ok: true, month, staff });
}

const MAX_EDIT_SECONDS = 24 * 3600;
function validLocalTime(s) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return false;
  const t = new Date(`${s.replace(' ', 'T')}Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 19).replace('T', ' ') === s; // กันวันที่ไม่มีจริง เช่น 31 ก.พ.
}

async function adminEditShiftTime(req, env, id, who) {
  const sh = await env.DB.prepare('SELECT shop_id, opened_at, closed_at FROM shifts WHERE id = ?').bind(id).first();
  if (!sh) return fail(404, 'ไม่พบกะนี้');
  if (who.allowedShopIds && !who.allowedShopIds.has(sh.shop_id)) return fail(403, 'ไม่มีสิทธิ์แก้กะนี้');
  if (req.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM shift_time_edits WHERE shift_id = ?').bind(id).run();
    return json({ ok: true });
  }
  const body = await req.json().catch(() => ({}));
  const opened = String(body?.opened_at || '');
  const closed = String(body?.closed_at || '');
  const reason = String(body?.reason || '').trim().slice(0, 200);
  const now = shopLocalNow();
  if (!sh.closed_at && secondsBetween(sh.opened_at, now) <= MAX_SHIFT_SECONDS) return fail(409, 'กะนี้กำลังทำงานอยู่ แก้ได้หลังปิดกะ');
  if (!validLocalTime(opened) || !validLocalTime(closed)) return fail(400, 'เวลาไม่ถูกต้อง');
  if (closed < opened) return fail(400, 'เวลาออกต้องไม่ก่อนเวลาเข้า');
  if (closed > now) return fail(400, 'เวลาออกต้องไม่เกินเวลาปัจจุบัน');
  if (secondsBetween(opened, closed) > MAX_EDIT_SECONDS) return fail(400, 'กะหนึ่งยาวได้ไม่เกิน 24 ชั่วโมง');
  if (!reason) return fail(400, 'กรอกเหตุผลที่แก้เวลา');
  await env.DB.prepare(
    `INSERT INTO shift_time_edits (shift_id, shop_id, opened_at, closed_at, reason, edited_by, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(shift_id) DO UPDATE SET opened_at = excluded.opened_at, closed_at = excluded.closed_at,
       reason = excluded.reason, edited_by = excluded.edited_by, edited_at = excluded.edited_at`
  ).bind(id, sh.shop_id, opened, closed, reason, who.username || 'admin', new Date().toISOString()).run();
  return json({ ok: true });
}

async function adminShiftSales(env, shiftId, who) {
  const sh = await env.DB.prepare('SELECT id, shop_id, opened_at, closed_at FROM shifts WHERE id = ?').bind(shiftId).first();
  if (!sh) return fail(404, 'ไม่พบข้อมูลรอบการทำงานนี้');
  if (who?.allowedShopIds && !who.allowedShopIds.has(sh.shop_id)) {
    return fail(403, 'ไม่มีสิทธิ์ดูข้อมูลรอบการทำงานนี้');
  }
  const [salesRes, movesRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, shop_id, receipt_no, total, discount, note, paid, change, payment, cash_amount, transfer_amount, status, void_reason, voided_at, staff, created_at
       FROM sales WHERE shift_id = ?1 OR void_shift_id = ?1 ORDER BY created_at DESC LIMIT 500`
    ).bind(shiftId),
    env.DB.prepare(
      `SELECT m.id, m.doc_no, m.type, m.qty, m.balance_after, m.person, m.note, m.created_at,
              COALESCE(p.name, '') AS name, COALESCE(p.size, '') AS size, COALESCE(p.unit, 'ใบ') AS unit
       FROM movements m
       LEFT JOIN products p ON p.id = m.product_id
       WHERE m.shop_id = ? AND m.type IN ('IN', 'OUT', 'ADJUST')
         AND m.created_at >= ?
         AND (? IS NULL OR m.created_at <= ?)
       ORDER BY m.created_at DESC LIMIT 300`
    ).bind(sh.shop_id, sh.opened_at, sh.closed_at || null, sh.closed_at || null),
  ]);
  return json({ ok: true, sales: salesRes.results || [], movements: movesRes.results || [] });
}

async function route(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '');
    {
      if (!path.startsWith('/api/')) {
        if (path === '/favicon.ico') return new Response(null, { status: 204 });
        if (env.ASSETS) return env.ASSETS.fetch(req);
        return fail(404, 'not found');
      }
      if (path === '/api/health') return json({ ok: true, min_app_version: env.MIN_APP_VERSION || null });
      if (path === '/api/device/login' && req.method === 'POST') {
        const verErr = checkMinVersion(req, env);
        if (verErr) return verErr;
        return deviceLogin(req, env);
      }

      if (path.startsWith('/api/admin/')) {
        if (path === '/api/admin/login' && req.method === 'POST') return adminLogin(req, env);
        const who = await authAdmin(req, env);
        if (!who) return fail(401, 'กรุณาเข้าสู่ระบบใหม่');
        if (path === '/api/admin/me') return json({ ok: true, username: who.username, role: who.role, shop_id: who.shop_id, shop: who.shop, shops: who.shops || [] });
        if (path === '/api/admin/names' && req.method === 'GET') return json({ ok: true, names: await visibleNames(env, who) });
        if (path === '/api/admin/me/name' && req.method === 'POST') {
          if (!who.username) return fail(400, 'ต้อง login ด้วย username ก่อน');
          return setDisplayName(req, env, who.username);
        }
        if (path === '/api/admin/logout' && req.method === 'POST') return adminLogout(env, who);
        if (path === '/api/admin/password' && req.method === 'POST') return adminChangePassword(req, env, who);
        if (path === '/api/admin/shops' && req.method === 'GET') return adminListShops(env, who);
        if (req.method === 'GET' && path === '/api/admin/summary') return adminSummary(env, url, who);
        if (req.method === 'GET' && path === '/api/admin/stock') return adminStock(env, url, who);
        if (req.method === 'GET' && path === '/api/admin/profit') return adminProfit(env, url, who);
        if (req.method === 'GET' && path === '/api/admin/costs') return adminListCosts(env, url, who);
        if (req.method === 'POST' && path === '/api/admin/costs') return adminSaveCosts(req, env, who);
        const dc = path.match(/^\/api\/admin\/costs\/([A-Za-z0-9-]+)\/(\d{4}-\d{2}-\d{2})$/);
        if (dc && req.method === 'DELETE') return adminDeleteCost(env, dc[1], dc[2], who);
        const dp = path.match(/^\/api\/admin\/products\/([A-Za-z0-9-]+)$/);
        if (dp && req.method === 'DELETE') return adminDeleteProduct(env, dp[1], who);
        if (req.method === 'GET' && path === '/api/admin/movements') return adminListMovements(env, url, who);
        const dm = path.match(/^\/api\/admin\/movements\/([A-Za-z0-9-]+)$/);
        if (dm && req.method === 'DELETE') return adminDeleteMovement(env, dm[1], who);
        if (req.method === 'GET' && path === '/api/admin/sales') return adminSales(env, url, who);
        const si = path.match(/^\/api\/admin\/sales\/([A-Za-z0-9-]+)\/items$/);
        if (si && req.method === 'GET') return adminSaleItems(env, si[1], who);
        if (req.method === 'GET' && path === '/api/admin/shifts') return adminShifts(env, url, who);
        const shs = path.match(/^\/api\/admin\/shifts\/([A-Za-z0-9-]+)\/sales$/);
        if (shs && req.method === 'GET') return adminShiftSales(env, shs[1], who);
        if (req.method === 'GET' && path === '/api/admin/hours') return adminHours(env, url, who);
        const sht = path.match(/^\/api\/admin\/shifts\/([A-Za-z0-9-]+)\/time$/);
        if (sht && ['POST', 'DELETE'].includes(req.method)) return adminEditShiftTime(req, env, sht[1], who);

        // จัดการบัญชีพนักงาน (เจ้าของร้านสร้าง/แก้/ลบพนักงานในร้านตัวเองได้)
        if (path === '/api/admin/staff' && req.method === 'GET') return listStaffAccounts(env, who);
        if (path === '/api/admin/staff' && req.method === 'POST') return createStaffAccount(req, env, who);
        const stf = path.match(/^\/api\/admin\/staff\/([a-z0-9_.-]{3,32})(\/(password|shops|name))?$/);
        if (stf && stf[3] === 'name' && req.method === 'POST') {
          if (!(await ownedStaffAccount(env, who, stf[1]))) return fail(404, 'ไม่พบบัญชีพนักงานนี้');
          return setDisplayName(req, env, stf[1]);
        }
        if (stf && stf[3] === 'password' && req.method === 'POST') return resetStaffPassword(req, env, who, stf[1]);
        if (stf && stf[3] === 'shops' && req.method === 'POST') return updateStaffShops(req, env, who, stf[1]);
        if (stf && !stf[2] && req.method === 'DELETE') return deleteStaffAccount(env, who, stf[1]);

        // เส้นทางด้านล่างเฉพาะผู้ดูแลระบบ (admin) เท่านั้น
        if (who.role !== 'admin') return fail(403, 'เฉพาะผู้ดูแลระบบเท่านั้น');
        if (path === '/api/admin/shops' && req.method === 'POST') return adminCreateShop(req, env);
        const ds = path.match(/^\/api\/admin\/shops\/([A-Za-z0-9]+)$/);
        if (ds && req.method === 'DELETE') return adminDeleteShop(env, ds[1]);
        const m = path.match(/^\/api\/admin\/shops\/([A-Za-z0-9]+)\/token$/);
        if (m && req.method === 'POST') return adminRotateToken(env, m[1]);
        const ml = path.match(/^\/api\/admin\/shops\/([A-Za-z0-9]+)\/license$/);
        if (ml && req.method === 'POST') return adminUpdateShopLicense(req, env, ml[1]);
        if (path === '/api/admin/licenses' && req.method === 'GET') return adminListLicenses(env);
        if (path === '/api/admin/licenses' && req.method === 'POST') return adminCreateLicense(req, env, who);
        const dl = path.match(/^\/api\/admin\/licenses\/([A-Za-z0-9-]+)$/);
        if (dl && req.method === 'DELETE') return adminDeleteLicense(env, dl[1]);
        if (path === '/api/admin/accounts' && req.method === 'GET') return adminListAccounts(env);
        if (path === '/api/admin/accounts' && req.method === 'POST') return adminCreateAccount(req, env);
        const ac = path.match(/^\/api\/admin\/accounts\/([a-z0-9_.-]{3,32})(\/(password|shops|branch-switch|devices))?$/);
        if (ac && ac[3] === 'password' && req.method === 'POST') return adminResetAccountPassword(req, env, ac[1]);
        if (ac && ac[3] === 'shops' && req.method === 'POST') return adminUpdateAccountShops(req, env, ac[1]);
        if (ac && ac[3] === 'branch-switch' && req.method === 'POST') return adminUpdateAccountBranchSwitch(req, env, ac[1]);
        if (ac && ac[3] === 'devices' && req.method === 'GET') return adminListAccountDevices(env, ac[1]);
        if (ac && !ac[2] && req.method === 'DELETE') return adminDeleteAccount(env, ac[1]);
        const dv = path.match(/^\/api\/admin\/devices\/([A-Za-z0-9-]+)$/);
        if (dv && req.method === 'DELETE') return adminDeleteDevice(env, dv[1]);
        return fail(404, 'not found');
      }

      const verErr = checkMinVersion(req, env);
      if (verErr) return verErr;

      const shop = await authShop(req, env);
      if (!shop) return fail(401, 'token ไม่ถูกต้อง');
      await touchShop(req, env, shop);
      if (path === '/api/me') return json({ ok: true, username: shop.device_user || '', account_role: shop.device_role || '', shop: { id: shop.id, code: shop.code, name: shop.name }, license: licensePayload(shop) });
      if (path === '/api/license/redeem' && req.method === 'POST') return redeemLicense(req, env, shop);
      if (path === '/api/push' && req.method === 'POST') return push(req, env, shop);
      if (path === '/api/pull' && req.method === 'POST') return pull(req, env, shop);
      const dmv = path.match(/^\/api\/movements\/([A-Za-z0-9-]+)$/);
      if (dmv && req.method === 'DELETE') return deviceDeleteMovement(env, dmv[1], shop);
      return fail(404, 'not found');
    }
}

export default {
  async fetch(req, env) {
    try {
      return await route(req, env); // await ให้ error จาก handler ที่เป็น async มาถึง catch นี้
    } catch (e) {
      return fail(e.status || 500, e.message || String(e));
    }
  },
};
