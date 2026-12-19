// ระบบตรวจสอบสิทธิ์การใช้งานแบบ Offline-First (ต่อสาขา)
// - เก็บข้อมูลสิทธิ์ล่าสุดจาก server ใน local settings ของเครื่อง
// - ตรวจจับการหมุนนาฬิกาเครื่องย้อนหลัง (> 24 ชม.)
// - แจ้งเตือนก่อนหมดอายุ 7 วัน, ผ่อนผัน 3 วันหลังหมดอายุ, หลังจากนั้นเข้าโหมด Read-Only
const db = require('./db');

const DAY_MS = 86_400_000;
const WARN_DAYS = 7;
const GRACE_DAYS = 3;
const MAX_CLOCK_BACK_MS = DAY_MS;

function saveLicense(lic) {
  if (!lic || !lic.plan) return;
  db.setLocal('license_json', JSON.stringify(lic));
  const now = Date.now();
  const srv = lic.server_time ? Date.parse(lic.server_time) : 0;
  const best = Math.max(now, Number.isFinite(srv) ? srv : 0);
  db.setLocal('license_last_time', String(best));
}

function getLicenseStatus() {
  const raw = db.getLocal('license_json');
  if (!raw) {
    return { loaded: false, state: 'active', plan: 'LIFETIME', expires_at: null, max_devices: 5, days_left: null, grace_left: null, read_only: false };
  }
  let lic;
  try {
    lic = JSON.parse(raw);
  } catch {
    return { loaded: false, state: 'active', plan: 'LIFETIME', expires_at: null, max_devices: 5, days_left: null, grace_left: null, read_only: false };
  }

  const base = {
    loaded: true,
    plan: lic.plan || 'LIFETIME',
    expires_at: lic.expires_at || null,
    max_devices: Number(lic.max_devices) || 5,
    days_left: null,
    grace_left: null,
    read_only: false,
  };

  if (base.plan === 'SUSPENDED') return { ...base, state: 'suspended', read_only: true };
  if (base.plan === 'LIFETIME' || !base.expires_at) return { ...base, state: 'active', read_only: false };

  const now = Date.now();
  const last = Number(db.getLocal('license_last_time', '0')) || 0;
  if (last && now + MAX_CLOCK_BACK_MS < last) {
    return { ...base, state: 'clock_tampered', read_only: true };
  }
  if (now > last) db.setLocal('license_last_time', String(now));

  const exp = Date.parse(base.expires_at);
  if (!Number.isFinite(exp)) return { ...base, state: 'active', read_only: false };

  const msLeft = exp - now;
  if (msLeft > WARN_DAYS * DAY_MS) {
    return { ...base, state: 'active', days_left: Math.ceil(msLeft / DAY_MS), read_only: false };
  }
  if (msLeft >= 0) {
    return { ...base, state: 'expiring', days_left: Math.max(1, Math.ceil(msLeft / DAY_MS)), read_only: false };
  }
  if (msLeft >= -GRACE_DAYS * DAY_MS) {
    return { ...base, state: 'grace', grace_left: Math.max(1, Math.ceil((GRACE_DAYS * DAY_MS + msLeft) / DAY_MS)), read_only: false };
  }
  return { ...base, state: 'expired', read_only: true };
}

function assertWritable() {
  const st = getLicenseStatus();
  if (!st.read_only) return;
  if (st.state === 'suspended') throw new Error('สิทธิ์การใช้งานสาขานี้ถูกระงับชั่วคราว กรุณาติดต่อผู้ดูแล');
  if (st.state === 'clock_tampered') throw new Error('เวลาในเครื่องไม่ถูกต้อง กรุณาปรับเวลาให้ตรงและเชื่อมต่ออินเทอร์เน็ตเพื่อตรวจสอบสิทธิ์');
  throw new Error('สิทธิ์การใช้งานหมดอายุแล้ว กรุณาต่ออายุก่อนทำรายการ');
}

module.exports = { saveLicense, getLicenseStatus, assertWritable };
