// Sync แบบ offline-first: ข้อมูลหลักอยู่ใน SQLite ในเครื่องเสมอ
// มีเน็ตเมื่อไหร่ → ส่งคิว (outbox) ขึ้น server แล้วดึงของเครื่องอื่นลงมา
const db = require('./db');

const INTERVAL_MS = 30_000; // sync ตามรอบ
const KICK_DELAY_MS = 2_000; // หลังบันทึกข้อมูล รอสักพักแล้ว sync (รวมหลายรายการในรอบเดียว)
const REQUEST_TIMEOUT_MS = 15_000;
const PUSH_BATCH = 200;

let timer = null;
let kickTimer = null;
let running = false;
let again = false;
let onStatus = () => {};

const status = { state: 'off', pending: 0, last_sync: '', error: '', shop: null, changed: false };

function configured() {
  const c = db.getSyncConfig();
  return Boolean(c.server_url && c.token && c.shop_id);
}

function emit(extra = {}) {
  const c = db.getSyncConfig();
  Object.assign(status, {
    pending: db.pendingCount(),
    last_sync: c.last_sync,
    shop: c.shop_id ? { id: c.shop_id, code: c.shop_code, name: c.shop_label } : null,
    changed: false,
    ...extra,
  });
  if (!configured()) status.state = 'off';
  onStatus({ ...status });
}

async function api(cfg, path, body) {
  const base = String(cfg.server_url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw Object.assign(new Error('URL ต้องขึ้นต้นด้วย http:// หรือ https://'), { fatal: true });
  let res;
  try {
    res = await fetch(`${base}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    throw Object.assign(new Error('เชื่อมต่อ server ไม่ได้ (ออฟไลน์?)'), { offline: true, cause: e });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw Object.assign(new Error(data.error || `server ตอบ ${res.status}`), { status: res.status });
  return data;
}

/** ตรวจ token กับ server แล้วผูกเครื่องนี้กับร้าน */
async function connect({ server_url, token, device_no }) {
  const cfg = { server_url: String(server_url || '').trim(), token: String(token || '').trim() };
  if (!cfg.server_url || !cfg.token) throw new Error('กรุณาใส่ URL และ token');
  const dev = String(device_no || '1').trim();
  if (!/^[0-9]{1,2}$/.test(dev)) throw new Error('เลขเครื่องต้องเป็นตัวเลข 1-99');

  const { shop } = await api(cfg, '/me');
  const current = db.getSyncConfig();
  if (current.shop_id && current.shop_id !== shop.id) {
    throw new Error(`เครื่องนี้ผูกกับร้าน ${current.shop_label} (${current.shop_code}) อยู่แล้ว ใช้ token ของร้านอื่นไม่ได้`);
  }
  db.setSyncConfig({ ...cfg, device_no: dev, last_error: '' });
  db.attachShop(shop);
  start();
  await syncNow();
  return shop;
}

async function pushAll(cfg) {
  for (;;) {
    const { changes, maxSeq, count } = db.takePending(PUSH_BATCH);
    if (!count) return;
    if (Object.keys(changes).length) await api(cfg, '/push', { changes });
    db.ackPending(maxSeq);
  }
}

async function pullAll(cfg) {
  let changed = false;
  for (;;) {
    const cursors = Object.fromEntries(Object.keys(db.SYNC_TABLES).map((t) => [t, db.getCursor(t)]));
    const res = await api(cfg, '/pull', { cursors });
    if (Object.values(res.changes || {}).some((rows) => rows.length)) {
      db.applyPulled(res.changes);
      changed = true;
    }
    for (const [t, v] of Object.entries(res.cursors || {})) db.setCursor(t, v);
    if (!res.more) return changed;
  }
}

async function syncNow() {
  if (!configured()) return emit();
  if (running) {
    again = true; // มีงานเข้ามาระหว่าง sync → ทำซ้ำอีกรอบหลังจบ
    return;
  }
  running = true;
  emit({ state: 'syncing' });
  try {
    const cfg = db.getSyncConfig();
    await pushAll(cfg);
    const changed = await pullAll(cfg);
    db.setSyncConfig({ last_sync: new Date().toISOString(), last_error: '' });
    emit({ state: 'ok', error: '', changed });
  } catch (e) {
    db.setSyncConfig({ last_error: e.message });
    emit({ state: e.offline ? 'offline' : 'error', error: e.message });
  } finally {
    running = false;
    if (again) {
      again = false;
      setTimeout(syncNow, 500);
    }
  }
}

/** เรียกหลังบันทึกข้อมูลในเครื่อง */
function kick() {
  emit({ state: status.state === 'off' ? 'off' : status.state });
  if (!configured()) return;
  clearTimeout(kickTimer);
  kickTimer = setTimeout(syncNow, KICK_DELAY_MS);
}

function start() {
  stop();
  if (!configured()) return emit();
  timer = setInterval(syncNow, INTERVAL_MS);
  setTimeout(syncNow, 1000);
}

function stop() {
  clearInterval(timer);
  clearTimeout(kickTimer);
  timer = null;
}

function init(statusListener) {
  onStatus = statusListener || onStatus;
  start();
}

const getStatus = () => {
  emit();
  return { ...status };
};

module.exports = { init, connect, syncNow, kick, stop, getStatus };
