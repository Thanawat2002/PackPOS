import { beforeEach, describe, expect, test } from 'bun:test';
import worker from '../index.js';
import { createD1, readSql } from './d1.js';

const ADMIN = 'test-admin-token';
const PW = 'test-pass-1';
const T0 = '2026-12-25T00:00:00.000Z';
const T1 = '2026-12-25T00:01:00.000Z';

let env;
let db;
let ownerWeb;
let owner;

async function ok(method, path, { token, body } = {}) {
  const headers = { 'content-type': 'application/json', 'x-app-version': '2.0.8' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await worker.fetch(
    new Request(`https://example.com${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }),
    env
  );
  const data = await res.json();
  if (res.status !== 200) throw new Error(`${method} ${path} → ${res.status} ${data.error}`);
  return data;
}
const push = (token, changes) => ok('POST', '/api/push', { token, body: { changes } });
const pull = (token) => ok('POST', '/api/pull', { token, body: { cursors: {} } });
const row = (sql) => db.query(sql).get();

const shift = (o = {}) => ({
  id: 'sh1', device_no: 3, staff: 'staffa', status: 'CLOSED', opened_at: '2026-12-25 22:55:53',
  closed_at: '2026-12-26 01:44:35', opening_cash: 0, cash_sales: 0, transfer_sales: 0, total_sales: 0,
  discount_total: 0, bill_count: 0, void_count: 0, expected_cash: 0, actual_cash: null, cash_diff: null,
  note: '', updated_at: T0, ...o,
});

beforeEach(async () => {
  const d1 = createD1();
  db = d1.raw;
  env = { MIN_APP_VERSION: '2.0.5', ADMIN_TOKEN: ADMIN, DB: d1 };
  await ok('POST', '/api/admin/shops', {
    token: ADMIN, body: { code: 'SM', name: 'ร้านทดสอบ', plan: 'LIFETIME', username: 'owner1', password: PW },
  });
  ownerWeb = (await ok('POST', '/api/admin/login', { body: { username: 'owner1', password: PW } })).token;
  owner = (await ok('POST', '/api/device/login', {
    body: { username: 'owner1', password: PW, shop_code: 'SM', device_id: 'device-owner-0001' },
  })).token;
});

describe('เงินโอนที่ตรวจได้ตอนปิดกะ', () => {
  test('actual_transfer sync และไม่หายเมื่อแอปเก่าส่งซ้ำ', async () => {
    await push(owner, { shifts: [shift({ actual_transfer: 1120 })] });
    expect(row('SELECT actual_transfer AS v FROM shifts').v).toBe(1120);
    await push(owner, { shifts: [shift({ note: 'แก้จากแอปเก่า', updated_at: T1 })] });
    expect(row('SELECT actual_transfer AS v, note FROM shifts')).toEqual({ v: 1120, note: 'แก้จากแอปเก่า' });
    expect((await pull(owner)).changes.shifts[0].actual_transfer).toBe(1120);
  });

  test('กะที่สร้างจากแอปเก่ามีค่าเป็น null', async () => {
    await push(owner, { shifts: [shift()] });
    expect((await pull(owner)).changes.shifts[0].actual_transfer).toBeNull();
  });

  test('ฐานข้อมูลเดิมที่รัน 014 แล้ว sync ได้', async () => {
    db.exec('ALTER TABLE shifts DROP COLUMN actual_transfer');
    db.exec(readSql('migrations/014-shift-actual-transfer.sql'));
    await push(owner, { shifts: [shift({ actual_transfer: 0 })] });
    expect(row('SELECT actual_transfer AS v FROM shifts').v).toBe(0);
  });
});
