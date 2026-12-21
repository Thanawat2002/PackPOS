// PackPOS sync API + หน้าเว็บเจ้าของ (Cloudflare Worker + D1 + React static assets)
//
// เครื่องหน้าร้านแต่ละเครื่องเก็บข้อมูลใน SQLite ของตัวเอง แล้วเรียก
//   POST /api/push  ส่งรายการที่เปลี่ยนในเครื่องขึ้นมา
//   POST /api/pull  ดึงรายการที่เปลี่ยนจากเครื่องอื่น (ตาม cursor = seq ล่าสุดที่เคยได้)
// สิทธิ์: Authorization: Bearer <token ของร้าน>  → เห็น/เขียนได้เฉพาะข้อมูลร้านตัวเอง
//         Bearer <session token จาก /api/admin/login> หรือ <ADMIN_TOKEN> → หน้าเจ้าของ (/api/admin/*)

// ต้องตรงกับ COLUMNS / SYNC_TABLES ฝั่งโปรแกรม (db.js)
const TABLES = {
  products: {
    mode: 'lww', scoped: false, key: ['id'],
    cols: ['id', 'name', 'size', 'unit', 'price', 'sort_order', 'min_qty', 'active', 'barcode', 'updated_at'],
  },
  shop_settings: {
    mode: 'lww', scoped: true, key: ['shop_id', 'key'],
    cols: ['shop_id', 'key', 'value', 'updated_at'],
  },
  sales: {
    mode: 'lww', scoped: true, key: ['id'],
    cols: ['id', 'shop_id', 'receipt_no', 'total', 'discount', 'note', 'paid', 'change', 'payment', 'status', 'void_reason', 'voided_at', 'staff', 'created_at', 'updated_at'],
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
async function authShop(req, env) {
  const token = bearer(req);
  if (!token) return null;
  const hash = await sha256(token);
  return (
    (await env.DB.prepare('SELECT id, code, name, plan, expires_at, max_devices, last_seen FROM shops WHERE token_hash = ?').bind(hash).first()) ||
    (await env.DB.prepare(
      'SELECT s.id, s.code, s.name, s.plan, s.expires_at, s.max_devices, s.last_seen FROM devices d JOIN shops s ON s.id = d.shop_id WHERE d.token_hash = ?'
    ).bind(hash).first())
  );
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

// บันทึกว่าสาขาติดต่อเข้ามาล่าสุดเมื่อไหร่ (เขียนไม่เกินทุก 2 นาที เพื่อประหยัดโควต้าเขียน)
async function touchShop(env, shop) {
  const now = new Date();
  if (shop.last_seen && now - new Date(shop.last_seen) < 120_000) return;
  await env.DB.prepare('UPDATE shops SET last_seen = ? WHERE id = ?').bind(now.toISOString(), shop.id).run();
}

/**
 * upsert ทั้งชุดในคำสั่งเดียวด้วย json_each (ประหยัดจำนวน query ต่อ request)
 * - ตารางของร้าน: บังคับ shop_id = ร้านเจ้าของ token เสมอ
 * - lww: แทนที่เมื่อ updated_at ใหม่กว่า และต้องเป็นแถวของร้านเดียวกัน
 * - append: มีอยู่แล้วไม่แตะ
 */
const COL_DEFAULT_SQL = { discount: '0', note: "''" };
function upsertSql(name) {
  const t = TABLES[name];
  const select = t.cols.map((c) => {
    if (c === 'shop_id') return '?2';
    const ex = `json_extract(value, '$.${c}')`;
    return c in COL_DEFAULT_SQL ? `COALESCE(${ex}, ${COL_DEFAULT_SQL[c]})` : ex;
  });
  const seqExpr = `(SELECT v FROM counter WHERE k = 'seq') * ${SEQ_SPAN} + CAST(key AS INTEGER)`;
  let sql = `INSERT INTO ${name} (${t.cols.join(', ')}, seq)
    SELECT ${select.join(', ')}, ${seqExpr} FROM json_each(?1) WHERE true`;
  if (t.mode === 'append') return `${sql} ON CONFLICT DO NOTHING`;
  const set = t.cols.filter((c) => !t.key.includes(c)).map((c) => `${c} = excluded.${c}`);
  const sameShop = t.scoped ? ` AND ${name}.shop_id = excluded.shop_id` : '';
  return `${sql} ON CONFLICT(${t.key.join(', ')}) DO UPDATE SET ${set.join(', ')}, seq = excluded.seq
    WHERE excluded.updated_at > ${name}.updated_at${sameShop}`;
}

async function push(req, env, shop) {
  const body = await req.json().catch(() => null);
  const changes = body?.changes || {};
  const names = Object.keys(changes).filter((n) => TABLES[n] && Array.isArray(changes[n]) && changes[n].length);
  const total = names.reduce((s, n) => s + changes[n].length, 0);
  if (total > MAX_PUSH_ROWS) return fail(413, `ส่งได้ครั้งละไม่เกิน ${MAX_PUSH_ROWS} แถว`);
  if (!total) return json({ ok: true, accepted: 0 });

  // ทุกคำสั่งใน batch ทำเป็น transaction เดียว → seq เรียงต่อกันไม่ข้าม
  const stmts = [env.DB.prepare("UPDATE counter SET v = v + 1 WHERE k = 'seq'")];
  for (const n of names) {
    const args = [JSON.stringify(changes[n])];
    if (TABLES[n].scoped) args.push(shop.id);
    stmts.push(env.DB.prepare(upsertSql(n)).bind(...args));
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
  const results = await env.DB.batch(stmts);
  Object.keys(TABLES).forEach((n, i) => {
    const rows = results[i].results || [];
    next[n] = rows.length ? rows[rows.length - 1].seq : Number(cursors[n]) || 0;
    if (rows.length === PULL_LIMIT) more = true;
    changes[n] = rows.map(({ seq, ...r }) => r);
  });
  return json({ ok: true, changes, cursors: next, more, license: licensePayload(shop) });
}

async function redeemLicense(req, env, shop) {
  const body = await req.json().catch(() => ({}));
  const code = String(body.code || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!code) return fail(400, 'กรุณากรอกรหัสต่ออายุ');
  const key = await env.DB.prepare('SELECT * FROM license_keys WHERE code = ?').bind(code).first();
  if (!key) return fail(404, 'ไม่พบรหัสต่ออายุนี้');
  if (key.used_shop_id) return fail(409, 'รหัสต่ออายุนี้ถูกใช้งานไปแล้ว');
  const now = new Date().toISOString();
  const nextExpiry = computeExpiry(shop, key.plan, key.days);
  const res = await env.DB.prepare('UPDATE license_keys SET used_shop_id = ?, used_at = ? WHERE code = ? AND used_shop_id IS NULL')
    .bind(shop.id, now, code).run();
  if (!res.meta.changes) return fail(409, 'รหัสต่ออายุนี้ถูกใช้งานไปแล้ว');
  await env.DB.prepare('UPDATE shops SET plan = ?, expires_at = ? WHERE id = ?').bind(key.plan, nextExpiry, shop.id).run();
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
  const user = await env.DB.prepare('SELECT * FROM admin_users WHERE username = ?').bind(username).first();
  const now = new Date();
  if (user?.locked_until && new Date(user.locked_until) > now) {
    const min = Math.ceil((new Date(user.locked_until) - now) / 60000);
    return fail(429, `ใส่รหัสผิดหลายครั้ง ลองใหม่ใน ${min} นาที`);
  }
  // ถ้าไม่มี user ก็ยังคำนวณ hash เพื่อให้เวลาตอบใกล้เคียงกัน (เดาไม่ได้ว่ามีชื่อนี้ไหม)
  const ok = await verifyPassword(password, user?.pass_hash || DUMMY_HASH);
  if (!user || !ok) {
    if (user) {
      const failed = user.failed_count + 1;
      const lock = failed >= MAX_FAILED ? new Date(now.getTime() + LOCK_MINUTES * 60000).toISOString() : null;
      await env.DB.prepare('UPDATE admin_users SET failed_count = ?, locked_until = ? WHERE username = ?')
        .bind(lock ? 0 : failed, lock, username).run();
      if (lock) return fail(429, `ใส่รหัสผิด ${MAX_FAILED} ครั้ง ล็อก ${LOCK_MINUTES} นาที`);
    }
    return fail(401, 'username หรือ password ไม่ถูกต้อง');
  }
  if (user.failed_count || user.locked_until) {
    await env.DB.prepare('UPDATE admin_users SET failed_count = 0, locked_until = NULL WHERE username = ?').bind(username).run();
  }
  return user;
}

async function adminLogin(req, env) {
  const body = await req.json().catch(() => ({}));
  const username = String(body.username || '').trim().toLowerCase();
  const { error, user } = await checkCredentials(env, username, String(body.password || ''));
  if (error) return error;
  if (user.shop_id) return fail(403, 'บัญชีนี้เป็นบัญชีของสาขา ใช้เชื่อมเครื่องในโปรแกรมเท่านั้น เข้าหน้าเจ้าของไม่ได้');
  const now = new Date();
  const token = randomToken();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86400000).toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').bind(now.toISOString()),
    env.DB.prepare('INSERT INTO admin_sessions (token_hash, username, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256(token), username, expires, now.toISOString()),
  ]);
  return json({ ok: true, token, username, expires_at: expires });
}

/**
 * เชื่อมเครื่องหน้าร้านด้วยบัญชีเจ้าของ
 * - ไม่ส่ง shop_code → คืนรายชื่อสาขาให้เลือก
 * - ส่ง shop_code + device_id → ออกกุญแจเครื่องใหม่ + เลขเครื่อง (เครื่องเดิมได้เลขเดิม)
 */
async function deviceLogin(req, env) {
  const body = await req.json().catch(() => ({}));
  const username = String(body.username || '').trim().toLowerCase();
  const { error, user } = await checkCredentials(env, username, String(body.password || ''));
  if (error) return error;

  const code = String(body.shop_code || '').trim().toUpperCase();
  if (!code) {
    // บัญชีสาขาเห็นแค่สาขาของตัวเอง
    const { results } = user.shop_id
      ? await env.DB.prepare('SELECT code, name FROM shops WHERE id = ?').bind(user.shop_id).all()
      : await env.DB.prepare('SELECT code, name FROM shops ORDER BY code').all();
    return json({ ok: true, shops: results });
  }
  const deviceId = String(body.device_id || '').trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(deviceId)) return fail(400, 'device_id ไม่ถูกต้อง');
  const shop = await env.DB.prepare('SELECT id, code, name, plan, expires_at, max_devices FROM shops WHERE code = ?').bind(code).first();
  if (!shop) return fail(404, `ไม่พบสาขา ${code}`);
  if (user.shop_id && user.shop_id !== shop.id) return fail(403, 'บัญชีนี้เชื่อมได้เฉพาะสาขาของตัวเอง');

  const token = randomToken();
  const hash = await sha256(token);
  const existing = await env.DB.prepare('SELECT shop_id, device_no FROM devices WHERE id = ?').bind(deviceId).first();
  let deviceNo;
  if (existing) {
    if (existing.shop_id !== shop.id) return fail(409, 'เครื่องนี้เคยเชื่อมกับสาขาอื่นแล้ว');
    deviceNo = existing.device_no;
    await env.DB.prepare('UPDATE devices SET token_hash = ?, created_by = ? WHERE id = ?').bind(hash, username, deviceId).run();
  } else {
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE shop_id = ?').bind(shop.id).first();
    const maxDev = Number(shop.max_devices) || 5;
    if ((cnt?.n || 0) >= maxDev) return fail(403, `สาขานี้เชื่อมต่อครบ ${maxDev} เครื่องแล้ว กรุณาติดต่อผู้ดูแลเพื่อเพิ่มสิทธิ์`);
    // เลขถัดไปของสาขานี้ (UNIQUE กันชนกันถ้ามี 2 เครื่องเชื่อมพร้อมกัน → ลองใหม่)
    for (let attempt = 0; ; attempt++) {
      const row = await env.DB.prepare('SELECT COALESCE(MAX(device_no), 0) + 1 AS n FROM devices WHERE shop_id = ?').bind(shop.id).first();
      deviceNo = row.n;
      if (deviceNo > 99) return fail(400, 'สาขานี้มีเครื่องครบ 99 เครื่องแล้ว');
      try {
        await env.DB.prepare('INSERT INTO devices (id, shop_id, device_no, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(deviceId, shop.id, deviceNo, hash, username, new Date().toISOString()).run();
        break;
      } catch (e) {
        if (attempt >= 3 || !/UNIQUE/i.test(String(e.message))) throw e;
      }
    }
  }
  return json({ ok: true, token, device_no: deviceNo, shop: { id: shop.id, code: shop.code, name: shop.name }, license: licensePayload(shop) });
}

// คืนชื่อผู้ใช้ ('' = เข้าด้วย ADMIN_TOKEN) หรือ null ถ้าไม่มีสิทธิ์
async function authAdmin(req, env) {
  const token = bearer(req);
  if (!token) return null;
  if (env.ADMIN_TOKEN && safeEqual(token, env.ADMIN_TOKEN)) return { username: '', session: null };
  const hash = await sha256(token);
  const s = await env.DB.prepare('SELECT username, expires_at FROM admin_sessions WHERE token_hash = ?').bind(hash).first();
  if (!s || new Date(s.expires_at) < new Date()) return null;
  return { username: s.username, session: hash };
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
  if (newPw.length < 8) return fail(400, 'รหัสผ่านใหม่ต้องยาวอย่างน้อย 8 ตัว');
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
    stmts.push(env.DB.prepare('INSERT INTO admin_users (username, pass_hash, shop_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(acc.username, await hashPassword(acc.password), id, now, now));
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
  if (password.length < 8) return fail(400, 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว');
  if (await env.DB.prepare('SELECT 1 FROM admin_users WHERE username = ?').bind(username).first()) {
    return fail(409, `username ${username} มีอยู่แล้ว`);
  }
  return { username, password };
}

async function adminListAccounts(env) {
  const { results } = await env.DB.prepare(
    `SELECT u.username, s.code AS shop_code, s.name AS shop_name, u.created_at, u.locked_until
     FROM admin_users u JOIN shops s ON s.id = u.shop_id ORDER BY s.code, u.username`
  ).all();
  return json({ ok: true, accounts: results });
}

async function adminCreateAccount(req, env) {
  const body = await req.json().catch(() => ({}));
  const shop = await env.DB.prepare('SELECT id, code, name FROM shops WHERE code = ?')
    .bind(String(body.shop_code || '').trim().toUpperCase()).first();
  if (!shop) return fail(404, 'ไม่พบสาขา');
  const acc = await validateAccount(env, body);
  if (acc instanceof Response) return acc;
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO admin_users (username, pass_hash, shop_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(acc.username, await hashPassword(acc.password), shop.id, now, now).run();
  return json({ ok: true, username: acc.username, shop });
}

// แก้ได้เฉพาะบัญชีสาขา (บัญชีเจ้าของจัดการผ่าน scripts/add-admin.js)
async function shopAccount(env, username) {
  return env.DB.prepare('SELECT username FROM admin_users WHERE username = ? AND shop_id IS NOT NULL').bind(username).first();
}

async function adminResetAccountPassword(req, env, username) {
  if (!(await shopAccount(env, username))) return fail(404, 'ไม่พบบัญชีสาขานี้');
  const body = await req.json().catch(() => ({}));
  const password = String(body.password || '');
  if (password.length < 8) return fail(400, 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว');
  await env.DB.prepare('UPDATE admin_users SET pass_hash = ?, failed_count = 0, locked_until = NULL, updated_at = ? WHERE username = ?')
    .bind(await hashPassword(password), new Date().toISOString(), username).run();
  return json({ ok: true });
}

async function adminDeleteAccount(env, username) {
  if (!(await shopAccount(env, username))) return fail(404, 'ไม่พบบัญชีสาขานี้');
  await env.DB.prepare('DELETE FROM admin_users WHERE username = ?').bind(username).run();
  return json({ ok: true });
}

async function adminRotateToken(env, code) {
  const token = randomToken();
  const r = await env.DB.prepare('UPDATE shops SET token_hash = ? WHERE code = ?').bind(await sha256(token), code.toUpperCase()).run();
  if (!r.meta.changes) return fail(404, 'ไม่พบร้าน');
  return json({ ok: true, token });
}

async function adminListShops(env) {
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
// created_at ของบิลเป็นเวลาท้องถิ่นของเครื่องหน้าร้าน "YYYY-MM-DD HH:MM:SS" จึงตัดวันด้วย string ได้ตรงๆ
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
  return { from, to, end: addDays(to, 1) };
}
const shopFilter = (url, col = 'shop_id') => {
  const shop = url.searchParams.get('shop') || '';
  return shop ? { sql: ` AND ${col} = ?`, args: [shop] } : { sql: '', args: [] };
};

async function adminSummary(env, url) {
  const { from, to, end } = range(url);
  const chartFrom = [from, addDays(to, -13)].sort()[0]; // กราฟแสดงอย่างน้อย 14 วัน
  const sf = shopFilter(url, 's.shop_id');
  const [shops, daily, top] = await env.DB.batch([
    env.DB.prepare('SELECT id, code, name, created_at, last_seen FROM shops ORDER BY code'),
    env.DB.prepare(`SELECT shop_id, substr(created_at, 1, 10) AS day,
        SUM(status = 'PAID') AS bills,
        COALESCE(SUM(CASE WHEN status = 'PAID' THEN total END), 0) AS total,
        COALESCE(SUM(CASE WHEN status = 'PAID' AND payment = 'CASH' THEN total END), 0) AS cash,
        COALESCE(SUM(CASE WHEN status = 'PAID' AND payment = 'TRANSFER' THEN total END), 0) AS transfer,
        SUM(status = 'VOID') AS voided
      FROM sales WHERE created_at >= ? AND created_at < ? GROUP BY shop_id, day ORDER BY day`).bind(chartFrom, end),
    env.DB.prepare(`SELECT i.product_id, i.name, i.size, i.unit, SUM(i.qty) AS qty, SUM(i.subtotal) AS revenue
      FROM sale_items i JOIN sales s ON s.id = i.sale_id
      WHERE s.status = 'PAID' AND s.created_at >= ? AND s.created_at < ?${sf.sql}
      GROUP BY i.product_id ORDER BY revenue DESC LIMIT 10`).bind(from, end, ...sf.args),
  ]);
  return json({ ok: true, from, to, chart_from: chartFrom, shops: shops.results, daily: daily.results, top: top.results });
}

async function adminStock(env) {
  const [products, stock] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, size, unit, price, min_qty, active, sort_order FROM products'),
    env.DB.prepare('SELECT shop_id, product_id, SUM(qty) AS qty FROM movements GROUP BY shop_id, product_id'),
  ]);
  return json({ ok: true, products: products.results, stock: stock.results });
}

async function adminSales(env, url) {
  const { from, end } = range(url);
  const sf = shopFilter(url);
  const status = url.searchParams.get('status') || '';
  const st = ['PAID', 'VOID'].includes(status) ? { sql: ' AND status = ?', args: [status] } : { sql: '', args: [] };
  const { results } = await env.DB.prepare(`SELECT id, shop_id, receipt_no, total, discount, note, paid, change, payment, status, void_reason, voided_at, staff, created_at
      FROM sales WHERE created_at >= ? AND created_at < ?${sf.sql}${st.sql} ORDER BY created_at DESC LIMIT 1000`)
    .bind(from, end, ...sf.args, ...st.args).all();
  return json({ ok: true, sales: results, truncated: results.length === 1000 });
}

async function adminSaleItems(env, id) {
  const { results } = await env.DB.prepare('SELECT name, size, unit, price, qty, subtotal FROM sale_items WHERE sale_id = ? ORDER BY rowid').bind(id).all();
  return json({ ok: true, items: results });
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
        if (path === '/api/admin/me') return json({ ok: true, username: who.username });
        if (path === '/api/admin/logout' && req.method === 'POST') return adminLogout(env, who);
        if (path === '/api/admin/password' && req.method === 'POST') return adminChangePassword(req, env, who);
        if (path === '/api/admin/shops' && req.method === 'GET') return adminListShops(env);
        if (path === '/api/admin/shops' && req.method === 'POST') return adminCreateShop(req, env);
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
        const ac = path.match(/^\/api\/admin\/accounts\/([a-z0-9_.-]{3,32})(\/password)?$/);
        if (ac && ac[2] && req.method === 'POST') return adminResetAccountPassword(req, env, ac[1]);
        if (ac && !ac[2] && req.method === 'DELETE') return adminDeleteAccount(env, ac[1]);
        if (req.method === 'GET' && path === '/api/admin/summary') return adminSummary(env, url);
        if (req.method === 'GET' && path === '/api/admin/stock') return adminStock(env);
        if (req.method === 'GET' && path === '/api/admin/sales') return adminSales(env, url);
        const si = path.match(/^\/api\/admin\/sales\/([A-Za-z0-9-]+)\/items$/);
        if (si && req.method === 'GET') return adminSaleItems(env, si[1]);
        return fail(404, 'not found');
      }

      const verErr = checkMinVersion(req, env);
      if (verErr) return verErr;

      const shop = await authShop(req, env);
      if (!shop) return fail(401, 'token ไม่ถูกต้อง');
      await touchShop(env, shop);
      if (path === '/api/me') return json({ ok: true, shop: { id: shop.id, code: shop.code, name: shop.name }, license: licensePayload(shop) });
      if (path === '/api/license/redeem' && req.method === 'POST') return redeemLicense(req, env, shop);
      if (path === '/api/push' && req.method === 'POST') return push(req, env, shop);
      if (path === '/api/pull' && req.method === 'POST') return pull(req, env, shop);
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
