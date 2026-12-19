// PackPOS sync API + หน้าเว็บเจ้าของ (Cloudflare Worker + D1)
import OWNER_PAGE from '../public/index.html';
//
// เครื่องหน้าร้านแต่ละเครื่องเก็บข้อมูลใน SQLite ของตัวเอง แล้วเรียก
//   POST /api/push  ส่งรายการที่เปลี่ยนในเครื่องขึ้นมา
//   POST /api/pull  ดึงรายการที่เปลี่ยนจากเครื่องอื่น (ตาม cursor = seq ล่าสุดที่เคยได้)
// สิทธิ์: Authorization: Bearer <token ของร้าน>  → เห็น/เขียนได้เฉพาะข้อมูลร้านตัวเอง
//         Bearer <ADMIN_TOKEN>                  → สร้างร้าน / ออก token (/api/admin/*)

// ต้องตรงกับ COLUMNS / SYNC_TABLES ฝั่งโปรแกรม (db.js)
const TABLES = {
  products: {
    mode: 'lww', scoped: false, key: ['id'],
    cols: ['id', 'name', 'size', 'unit', 'price', 'sort_order', 'min_qty', 'active', 'updated_at'],
  },
  shop_settings: {
    mode: 'lww', scoped: true, key: ['shop_id', 'key'],
    cols: ['shop_id', 'key', 'value', 'updated_at'],
  },
  sales: {
    mode: 'lww', scoped: true, key: ['id'],
    cols: ['id', 'shop_id', 'receipt_no', 'total', 'paid', 'change', 'payment', 'status', 'void_reason', 'voided_at', 'staff', 'created_at', 'updated_at'],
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

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function bearer(req) {
  const h = req.headers.get('authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

async function authShop(req, env) {
  const token = bearer(req);
  if (!token) return null;
  return env.DB.prepare('SELECT id, code, name, last_seen FROM shops WHERE token_hash = ?').bind(await sha256(token)).first();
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
function upsertSql(name) {
  const t = TABLES[name];
  const select = t.cols.map((c) => (c === 'shop_id' ? '?2' : `json_extract(value, '$.${c}')`));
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
  return json({ ok: true, changes, cursors: next, more });
}

// ---------- admin ----------
function isAdmin(req, env) {
  return Boolean(env.ADMIN_TOKEN) && bearer(req) === env.ADMIN_TOKEN;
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
  const token = randomToken();
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare('INSERT INTO shops (id, code, name, token_hash) VALUES (?, ?, ?, ?)')
      .bind(id, code, name, await sha256(token)).run();
  } catch (e) {
    return fail(409, `สร้างไม่ได้ (code ซ้ำ?): ${e.message}`);
  }
  // token แสดงครั้งเดียว server เก็บแค่ hash
  return json({ ok: true, shop: { id, code, name }, token });
}

async function adminRotateToken(env, code) {
  const token = randomToken();
  const r = await env.DB.prepare('UPDATE shops SET token_hash = ? WHERE code = ?').bind(await sha256(token), code.toUpperCase()).run();
  if (!r.meta.changes) return fail(404, 'ไม่พบร้าน');
  return json({ ok: true, token });
}

async function adminListShops(env) {
  const { results } = await env.DB.prepare('SELECT id, code, name, created_at, last_seen FROM shops ORDER BY code').all();
  return json({ ok: true, shops: results });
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
  const { results } = await env.DB.prepare(`SELECT id, shop_id, receipt_no, total, paid, change, payment, status, void_reason, voided_at, staff, created_at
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
      if (path === '' || path === '/index.html') {
        return new Response(OWNER_PAGE, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' },
        });
      }
      if (path === '/favicon.ico') return new Response(null, { status: 204 });
      if (path === '/api/health') return json({ ok: true });

      if (path.startsWith('/api/admin/')) {
        if (!isAdmin(req, env)) return fail(401, 'admin token ไม่ถูกต้อง');
        if (path === '/api/admin/shops' && req.method === 'GET') return adminListShops(env);
        if (path === '/api/admin/shops' && req.method === 'POST') return adminCreateShop(req, env);
        const m = path.match(/^\/api\/admin\/shops\/([A-Za-z0-9]+)\/token$/);
        if (m && req.method === 'POST') return adminRotateToken(env, m[1]);
        if (req.method === 'GET' && path === '/api/admin/summary') return adminSummary(env, url);
        if (req.method === 'GET' && path === '/api/admin/stock') return adminStock(env);
        if (req.method === 'GET' && path === '/api/admin/sales') return adminSales(env, url);
        const si = path.match(/^\/api\/admin\/sales\/([A-Za-z0-9-]+)\/items$/);
        if (si && req.method === 'GET') return adminSaleItems(env, si[1]);
        return fail(404, 'not found');
      }

      const shop = await authShop(req, env);
      if (!shop) return fail(401, 'token ไม่ถูกต้อง');
      await touchShop(env, shop);
      if (path === '/api/me') return json({ ok: true, shop });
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
