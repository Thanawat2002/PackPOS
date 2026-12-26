import { beforeEach, describe, expect, test } from 'bun:test';
import worker from '../index.js';
import { createD1, readSql } from './d1.js';

const PW = 'test-pass-1';
let env, db, owner, other, dev;

const call = async (method, path, token, body) => {
  const res = await worker.fetch(new Request(`https://example.com/api${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-app-version': '2.0.11', authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  }), env);
  return { status: res.status, ...(await res.json()) };
};
const setName = (u, display_name, token = owner) => call('POST', `/admin/staff/${u}/name`, token, { display_name });

beforeEach(async () => {
  const d1 = createD1();
  db = d1.raw;
  env = { MIN_APP_VERSION: '2.0.5', ADMIN_TOKEN: 'root', DB: d1 };
  for (const [code, username] of [['SM', 'owner1'], ['XX', 'owner2']]) {
    await call('POST', '/admin/shops', 'root', { code, name: code, plan: 'LIFETIME', username, password: PW });
  }
  owner = (await call('POST', '/admin/login', '', { username: 'owner1', password: PW })).token;
  other = (await call('POST', '/admin/login', '', { username: 'owner2', password: PW })).token;
  await call('POST', '/admin/staff', owner, { username: 'staffa', password: PW, shop_codes: ['SM'], display_name: ' ตาล ' });
  dev = (await call('POST', '/device/login', '', { username: 'staffa', password: PW, shop_code: 'SM', device_id: 'device-staff-0001' })).token;
});

describe('ชื่อที่แสดง', () => {
  test('ตั้งตอนสร้าง แก้ และล้างกลับเป็น username ได้', async () => {
    expect((await call('GET', '/admin/staff', owner)).staff[0].display_name).toBe('ตาล');
    expect((await setName('staffa', '  น้อง   ตาล ')).display_name).toBe('น้อง ตาล');
    expect((await call('GET', '/admin/names', owner)).names).toEqual({ staffa: 'น้อง ตาล' });
    await setName('staffa', '');
    expect((await call('GET', '/admin/names', owner)).names).toEqual({});
  });

  test('เจ้าของตั้งชื่อตัวเองได้', async () => {
    expect((await call('POST', '/admin/me/name', owner, { display_name: 'เจมส์' })).status).toBe(200);
    expect((await call('GET', '/admin/names', owner)).names).toEqual({ owner1: 'เจมส์', staffa: 'ตาล' });
    expect((await call('POST', '/admin/me/name', 'root', { display_name: 'x' })).status).toBe(400);
  });

  test('ยาวเกิน 40 ตัวไม่ได้ และแก้ของร้านอื่นหรือจากเครื่องหน้าร้านไม่ได้', async () => {
    expect((await setName('staffa', 'ก'.repeat(41))).status).toBe(400);
    expect((await setName('staffa', 'x', other)).status).toBe(404);
    expect((await setName('staffa', 'x', dev)).status).toBe(401);
    expect((await call('GET', '/admin/names', other)).names).toEqual({});
  });

  test('เครื่องหน้าร้านได้ชื่อเฉพาะคนในสาขา และ username ไม่เปลี่ยน', async () => {
    await call('POST', '/admin/me/name', other, { display_name: 'ร้านอื่น' });
    const d = await call('POST', '/pull', dev, { cursors: {} });
    expect([d.username, d.names]).toEqual(['staffa', { staffa: 'ตาล' }]);
  });

  test('ค้นกะด้วยชื่อที่แสดงได้', async () => {
    const s = { id: 's1', device_no: 1, staff: 'staffa', status: 'CLOSED', opened_at: '2020-01-04 08:00:00', closed_at: '2020-01-04 12:00:00', opening_cash: 0, cash_sales: 0, transfer_sales: 0, total_sales: 0, discount_total: 0, bill_count: 0, void_count: 0, expected_cash: 0, actual_cash: null, cash_diff: null, note: '', updated_at: '2020-01-04T05:00:00.000Z' };
    await call('POST', '/push', dev, { changes: { shifts: [s] } });
    const find = async (q) => (await call('GET', `/admin/shifts?from=2020-01-04&to=2020-01-04&staff=${encodeURIComponent(q)}`, owner)).shifts.length;
    expect([await find('ตาล'), await find('staffa'), await find('ไม่มี')]).toEqual([1, 1, 0]);
  });

  test('ฐานข้อมูลเดิมที่รัน 016 แล้วใช้ได้', async () => {
    db.exec('ALTER TABLE admin_users DROP COLUMN display_name');
    db.exec(readSql('migrations/016-display-name.sql'));
    expect((await setName('staffa', 'ใหม่')).status).toBe(200);
  });
});
