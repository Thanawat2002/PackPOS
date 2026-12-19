// Sync แบบ offline-first: ข้อมูลหลักอยู่ใน SQLite ในเครื่องเสมอ
// มีเน็ตเมื่อไหร่ → ส่งคิว (outbox) ขึ้น server แล้วดึงของเครื่องอื่นลงมา
const { randomUUID } = require('crypto');
const db = require('./db');
const license = require('./license');

// server กลางของ PackPOS (เปลี่ยนตอนทดสอบได้ด้วย env PACKPOS_SERVER)
const SERVER_URL = process.env.PACKPOS_SERVER || 'https://box-stock-sync.fippo.workers.dev';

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
    license: license.getLicenseStatus(),
    changed: false,
    ...extra,
  });
  if (!configured()) status.state = 'off';
  onStatus({ ...status });
}

async function api(cfg, path, body) {
  const base = String(cfg.server_url || SERVER_URL).trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw Object.assign(new Error('URL ต้องขึ้นต้นด้วย http:// หรือ https://'), { fatal: true });
  let res;
  try {
    res = await fetch(`${base}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}), 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    throw Object.assign(new Error('เชื่อมต่ออินเทอร์เน็ตไม่ได้'), { offline: true, cause: e });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw Object.assign(new Error(data.error || 'ไม่สามารถเชื่อมต่อระบบได้'), { status: res.status });
  return data;
}

/** login ด้วยบัญชีเจ้าของ → รายชื่อสาขาให้เลือก (ยังไม่ผูกเครื่อง) */
async function listShops({ username, password }) {
  const { shops } = await api({ server_url: SERVER_URL }, '/device/login', { username, password });
  return shops;
}

/**
 * login แล้วผูกเครื่องนี้กับสาขา: server ออกกุญแจเครื่อง + เลขเครื่องให้
 * เก็บแค่กุญแจเครื่อง ไม่เก็บรหัสผ่าน
 */
async function connect({ username, password, shop_code }) {
  if (!username || !password) throw new Error('กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');
  if (!shop_code) throw new Error('เลือกสาขา');
  const current = db.getSyncConfig();
  if (current.shop_code && current.shop_code !== shop_code) {
    throw new Error(`เครื่องนี้ผูกกับสาขา ${current.shop_label} (${current.shop_code}) อยู่แล้ว เปลี่ยนสาขาไม่ได้`);
  }
  let deviceId = current.device_id;
  if (!deviceId) {
    deviceId = randomUUID();
    db.setSyncConfig({ device_id: deviceId });
  }
  const res = await api({ server_url: SERVER_URL }, '/device/login', { username, password, shop_code, device_id: deviceId });
  db.setSyncConfig({ server_url: SERVER_URL, token: res.token, device_no: String(res.device_no), last_error: '' });
  if (res.license) license.saveLicense(res.license);
  db.attachShop(res.shop);
  start();
  await syncNow();
  return { ...res.shop, device_no: res.device_no };
}

async function refreshLicense() {
  if (!configured()) return license.getLicenseStatus();
  const res = await api(db.getSyncConfig(), '/me');
  if (res.license) license.saveLicense(res.license);
  emit();
  return license.getLicenseStatus();
}

async function redeemLicense(code) {
  if (!configured()) throw new Error('ยังไม่ได้เชื่อมต่อสาขา');
  const res = await api(db.getSyncConfig(), '/license/redeem', { code });
  if (res.license) license.saveLicense(res.license);
  emit();
  return license.getLicenseStatus();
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
    if (res.license) license.saveLicense(res.license);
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
  if (!configured()) return emit({ error: '' });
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

module.exports = { init, listShops, connect, syncNow, kick, stop, getStatus, refreshLicense, redeemLicense };
