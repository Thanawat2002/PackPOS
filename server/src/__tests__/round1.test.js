import { beforeEach, describe, expect, test } from 'bun:test';
import worker from '../index.js';
import { createD1, readSql } from './d1.js';

const ADMIN = 'test-admin-token';
const PW = 'test-pass-1';
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:01:00.000Z';

let env;
let db;
let ownerWeb;
let shop;
let owner; // token เครื่องของเจ้าของ
let staff; // token เครื่องของพนักงาน

async function call(method, path, { token, body } = {}) {
  const headers = { 'content-type': 'application/json', 'x-app-version': '2.0.8' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await worker.fetch(
    new Request(`https://example.com${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }),
    env
  );
  return { status: res.status, body: await res.json() };
}
async function ok(...args) {
  const r = await call(...args);
  if (r.status !== 200) throw new Error(`${args[0]} ${args[1]} → ${r.status} ${r.body.error}`);
  return r.body;
}
const push = (token, changes) => ok('POST', '/api/push', { token, body: { changes } });
const pull = (token, cursors = {}) => ok('POST', '/api/pull', { token, body: { cursors } });
const row = (sql, ...args) => db.query(sql).get(...args);
const connect = async (username, device_id) =>
  (await ok('POST', '/api/device/login', { body: { username, password: PW, shop_code: 'SM', device_id } })).token;

const product = (o = {}) => ({
  id: 'p1', name: 'กล่อง', size: 'A', unit: 'ใบ', price: 10, sort_order: 0, min_qty: 0, active: 1,
  barcode: '', category: '', image: '', updated_at: T0, ...o,
});
const sale = (o = {}) => ({
  id: 's1', receipt_no: 'SM1-R-000001', total: 20, discount: 0, note: '', paid: 20, change: 0, payment: 'CASH',
  cash_amount: 0, transfer_amount: 0, status: 'PAID', void_reason: '', voided_at: null, staff: '', shift_id: '',
  created_at: '2026-01-01 07:00:00', updated_at: T0, ...o,
});
const movement = (o = {}) => ({
  id: 'm1', doc_no: 'SM1-IN-000001', type: 'IN', product_id: 'p1', qty: 10, balance_after: 10, person: '', note: '',
  sale_id: null, created_at: '2026-01-01 07:00:00', ...o,
});
const setting = (key, value, updated_at = T0) => ({ key, value, updated_at });
const stock = () => row("SELECT COALESCE(SUM(qty), 0) AS n FROM movements WHERE product_id = 'p1'").n;

beforeEach(async () => {
  const d1 = createD1();
  db = d1.raw;
  env = { MIN_APP_VERSION: '2.0.5', ADMIN_TOKEN: ADMIN, DB: d1 };
  shop = (await ok('POST', '/api/admin/shops', {
    token: ADMIN, body: { code: 'SM', name: 'ร้านทดสอบ', plan: 'LIFETIME', username: 'owner1', password: PW },
  })).shop;
  ownerWeb = (await ok('POST', '/api/admin/login', { body: { username: 'owner1', password: PW } })).token;
  await ok('POST', '/api/admin/staff', { token: ownerWeb, body: { shop_codes: ['SM'], username: 'staff1', password: PW } });
  owner = await connect('owner1', 'device-owner');
  staff = await connect('staff1', 'device-staff');
});

describe('PP-02 เครื่องที่บัญชีถูกลบ', () => {
  const role = async (token) => (await ok('GET', '/api/me', { token })).account_role;

  test('ลบบัญชีพนักงานแล้วเครื่องยังเป็น staff ไม่ใช่ admin', async () => {
    await ok('DELETE', '/api/admin/staff/staff1', { token: ownerWeb });
    expect(await role(staff)).toBe('staff');
  });

  test('ลบบัญชีเจ้าของแล้วเครื่องเหลือสิทธิ์ staff', async () => {
    await ok('DELETE', '/api/admin/accounts/owner1', { token: ADMIN });
    expect(await role(owner)).toBe('staff');
  });

  test('บัญชีที่ยังอยู่ได้ role เดิม', async () => {
    db.query("INSERT INTO admin_users (username, pass_hash, created_at, updated_at) SELECT 'root', pass_hash, created_at, updated_at FROM admin_users WHERE username = 'owner1'").run();
    expect(await role(owner)).toBe('owner');
    expect(await role(staff)).toBe('staff');
    expect(await role(await connect('root', 'device-root'))).toBe('admin');
  });
});

describe('PP-01 สิทธิ์ของ staff ใน push', () => {
  test('แก้พร้อมเพย์ไม่ได้ และ pull ส่งค่าเดิมที่ใหม่กว่ากลับไปทับ', async () => {
    await push(owner, { shop_settings: [setting('promptpay_id', 'OWNER')] });
    const { cursors } = await pull(staff);
    await push(staff, { shop_settings: [setting('promptpay_id', 'STAFF', T1)] });
    const [got] = (await pull(staff, cursors)).changes.shop_settings;
    expect(got.value).toBe('OWNER');
    expect(got.updated_at > T1).toBe(true);
  });

  test('ตั้งค่าที่เจ้าของยังไม่เคยตั้ง ถูกทับด้วยค่าเริ่มต้น', async () => {
    await push(staff, { shop_settings: [setting('promptpay_id', 'STAFF'), setting('shop_name', 'ปลอม'), setting('unknown', 'x')] });
    const rows = (await pull(staff)).changes.shop_settings;
    expect(Object.fromEntries(rows.map((r) => [r.key, r.value]))).toEqual({ promptpay_id: '', shop_name: 'ร้านทดสอบ' });
    expect(rows.every((r) => r.updated_at > T0)).toBe(true);
  });

  test('แก้ราคาหรือลบสินค้าไม่ได้ และได้ราคาเดิมกลับ', async () => {
    await push(owner, { products: [product()] });
    const { cursors } = await pull(staff);
    await push(staff, { products: [product({ price: 1, active: -1, updated_at: T1 })] });
    const [got] = (await pull(staff, cursors)).changes.products;
    expect(got).toMatchObject({ price: 10, active: 1 });
    expect(got.updated_at > T1).toBe(true);
  });

  test('สินค้าใหม่จาก staff ไม่หาย แต่ปิดขายไว้', async () => {
    await push(staff, { products: [product()] });
    const [got] = (await pull(staff)).changes.products;
    expect(got).toMatchObject({ id: 'p1', name: 'กล่อง', active: 0 });
    expect(got.updated_at > T0).toBe(true);
  });

  test('ส่งสินค้าที่ไม่ได้แก้ซ้ำ ไม่ทำให้ทุกเครื่องต้องดึงใหม่', async () => {
    await push(owner, { products: [product()] });
    const before = row('SELECT seq, updated_at FROM products');
    await push(staff, { products: [product()] });
    expect(row('SELECT seq, updated_at FROM products')).toEqual(before);
  });

  test('เวลาในอนาคตไกลไม่ทำให้ค่าของเจ้าของแก้ไม่ได้อีก', async () => {
    await push(owner, { products: [product()] });
    await push(staff, { products: [product({ price: 1, updated_at: '2999-01-01T00:00:00.000Z' })] });
    expect(row('SELECT price, updated_at FROM products')).toEqual({ price: 10, updated_at: T0 });
  });

  test('ขายได้ พร้อมรายการสินค้าและตัดสต๊อก', async () => {
    await push(staff, {
      movements: [movement({ id: 'mv-in' }), movement({ id: 'mv-sale', type: 'SALE', qty: -2, sale_id: 's1' }), movement({ id: 'mv-out', type: 'OUT', qty: -1 })],
      sale_items: [{ id: 'i1', sale_id: 's1', product_id: 'p1', name: 'กล่อง', size: '', unit: 'ใบ', price: 10, qty: 2, subtotal: 20, created_at: T0 }],
      sales: [sale()],
      shifts: [{ id: 'sh1', device_no: 2, staff: 'staff1', status: 'OPEN', opened_at: T0, closed_at: null, opening_cash: 0, cash_sales: 0, transfer_sales: 0, total_sales: 0, discount_total: 0, bill_count: 0, void_count: 0, expected_cash: 0, actual_cash: null, cash_diff: null, note: '', updated_at: T0 }],
    });
    expect(row('SELECT status, total FROM sales')).toEqual({ status: 'PAID', total: 20 });
    expect(row('SELECT COUNT(*) AS n FROM sale_items').n).toBe(1);
    expect(row('SELECT COUNT(*) AS n FROM shifts').n).toBe(1);
    expect(stock()).toBe(7);
  });

  test('ยกเลิกบิลไม่ได้ และรายการคืนสต๊อกไม่ถูกรับ', async () => {
    await push(staff, { sales: [sale()] });
    const { cursors } = await pull(staff);
    await push(staff, {
      movements: [movement({ id: 'mv-void', type: 'VOID', qty: 2, sale_id: 's1' })],
      sales: [sale({ status: 'VOID', total: 0, updated_at: T1 })],
    });
    const [got] = (await pull(staff, cursors)).changes.sales;
    expect(got).toMatchObject({ status: 'PAID', total: 20 });
    expect(got.updated_at > T1).toBe(true);
    expect(stock()).toBe(0);
  });

  test('รายการคืนสต๊อกของบิลที่ยกเลิกแล้วจริง ยังส่งต่อได้', async () => {
    await push(owner, { sales: [sale({ status: 'VOID' })] });
    await push(staff, { movements: [movement({ id: 'mv-void', type: 'VOID', qty: 2, sale_id: 's1' })] });
    expect(stock()).toBe(2);
  });

  test('ปรับยอดสต๊อกไม่ได้', async () => {
    await push(staff, { movements: [movement({ type: 'ADJUST', qty: 99 })] });
    expect(stock()).toBe(0);
  });

  test('เจ้าของยังแก้ราคา ตั้งค่า ปรับยอด และยกเลิกบิลได้', async () => {
    await push(owner, { products: [product()], sales: [sale()], shop_settings: [setting('promptpay_id', 'A')] });
    await push(owner, {
      products: [product({ price: 12, updated_at: T1 })],
      sales: [sale({ status: 'VOID', updated_at: T1 })],
      shop_settings: [setting('promptpay_id', 'B', T1)],
      movements: [movement({ type: 'ADJUST', qty: 5 })],
    });
    expect(row('SELECT price FROM products').price).toBe(12);
    expect(row('SELECT status FROM sales').status).toBe('VOID');
    expect(row('SELECT value FROM shop_settings').value).toBe('B');
    expect(stock()).toBe(5);
  });

  test('token สาขาแบบเดิมยังแก้ได้', async () => {
    const { token } = await ok('POST', '/api/admin/shops/SM/token', { token: ADMIN });
    await push(token, { products: [product()] });
    expect(row('SELECT active FROM products').active).toBe(1);
  });
});

describe('PP-03 ชุดข้อมูลที่มีรูป', () => {
  const images = (n) => Array.from({ length: n }, (_, i) => product({ id: `p${i}`, image: 'a'.repeat(30_000) }));

  test('รูปรวมเกิน 2 MB ส่งผ่าน และ seq ไม่ซ้ำกัน', async () => {
    await push(owner, { products: images(200) });
    expect(row('SELECT COUNT(*) AS n, COUNT(DISTINCT seq) AS seqs FROM products')).toEqual({ n: 200, seqs: 200 });
  });

  test('staff ที่ส่งรูปชุดใหญ่ก็ไม่ทำให้คิวค้าง', async () => {
    await push(staff, { products: images(200) });
    expect(row('SELECT COUNT(*) AS n, COUNT(DISTINCT seq) AS seqs FROM products')).toEqual({ n: 200, seqs: 200 });
  });

  test('นับขนาดเป็น byte ไม่ใช่จำนวนตัวอักษร', async () => {
    await push(owner, { products: Array.from({ length: 100 }, (_, i) => product({ id: `p${i}`, name: 'ก'.repeat(9_000) })) });
    expect(row('SELECT COUNT(*) AS n FROM products').n).toBe(100);
  });
});

describe('PP-10 ล็อกเมื่อใส่รหัสผิด', () => {
  const login = (password) => call('POST', '/api/admin/login', { body: { username: 'owner1', password } });
  const user = () => row("SELECT failed_count, locked_until FROM admin_users WHERE username = 'owner1'");

  test('ยิงพร้อมกัน 20 ครั้ง ตรวจรหัสจริงไม่เกิน 5 ครั้งแล้วล็อก', async () => {
    const real = crypto.subtle.deriveBits;
    let checked = 0;
    crypto.subtle.deriveBits = function (...args) {
      checked++;
      return real.apply(this, args);
    };
    try {
      await Promise.all(Array.from({ length: 20 }, () => login('bad')));
    } finally {
      crypto.subtle.deriveBits = real;
    }
    expect(checked).toBe(5);
    expect((await login(PW)).status).toBe(429);
  });

  test('ผิด 4 ครั้งได้ 401 ครั้งที่ 5 ได้ 429', async () => {
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await login('bad')).status);
    expect(statuses).toEqual([401, 401, 401, 401, 429]);
  });

  test('ใส่ถูกในครั้งที่ 5 เข้าได้และเริ่มนับใหม่', async () => {
    for (let i = 0; i < 4; i++) await login('bad');
    expect((await login(PW)).status).toBe(200);
    expect(user()).toEqual({ failed_count: 0, locked_until: null });
  });

  test('หมดเวลาล็อกแล้วเริ่มนับ 1 ใหม่', async () => {
    db.query("UPDATE admin_users SET failed_count = 5, locked_until = '2020-01-01T00:00:00.000Z' WHERE username = 'owner1'").run();
    expect((await login('bad')).status).toBe(401);
    expect(user()).toEqual({ failed_count: 1, locked_until: null });
  });

  test('username ที่ไม่มีอยู่ได้ 401', async () => {
    expect((await call('POST', '/api/admin/login', { body: { username: 'nobody', password: 'bad' } })).status).toBe(401);
  });
});

describe('PP-06 ลบรายการสต๊อกจากเว็บ', () => {
  const del = (id, token = ownerWeb) => call('DELETE', `/api/admin/movements/${id}`, { token });

  beforeEach(() => push(owner, { products: [product()], movements: [movement()] }));

  test('เครื่องอื่นได้รายการกลับยอดจาก pull', async () => {
    const { cursors } = await pull(staff);
    expect((await del('m1')).status).toBe(200);
    const [rev] = (await pull(staff, cursors)).changes.movements;
    expect(rev).toMatchObject({ type: 'ADJUST', product_id: 'p1', qty: -10, balance_after: 0, person: 'owner1', shop_id: shop.id });
    expect(rev.created_at).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(stock()).toBe(0);
  });

  test('กดซ้ำพร้อมกันกลับยอดครั้งเดียว', async () => {
    const statuses = (await Promise.all([del('m1'), del('m1')])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(stock()).toBe(0);
  });

  test('ลบรายการกลับยอดซ้อนไม่ได้', async () => {
    await del('m1');
    expect((await del('rev-m1')).status).toBe(400);
    expect(stock()).toBe(0);
  });

  test('รายการในเว็บบอกว่าถูกกลับยอดแล้ว', async () => {
    await push(owner, { movements: [movement({ id: 'm2' })] });
    await del('m1');
    const { movements } = await ok('GET', '/api/admin/movements', { token: ownerWeb });
    expect(Object.fromEntries(movements.map((m) => [m.id, m.can_reverse]))).toEqual({ m1: 0, m2: 1, 'rev-m1': 0 });
  });

  test('แอป 2.0.8 ลบรายการที่กลับยอดแล้วไม่ได้ ยอดจึงไม่ติดลบ', async () => {
    await del('m1');
    expect((await call('DELETE', '/api/movements/m1', { token: owner })).status).toBe(409);
    expect((await call('DELETE', '/api/movements/rev-m1', { token: owner })).status).toBe(409);
    expect(stock()).toBe(0);
  });

  test('แอป 2.0.8 ยังลบรายการปกติได้เหมือนเดิม', async () => {
    expect((await call('DELETE', '/api/movements/m1', { token: owner })).status).toBe(200);
    expect(stock()).toBe(0);
  });

  test('ลบรายการของร้านอื่นหรือรายการขายไม่ได้', async () => {
    await push(owner, { movements: [movement({ id: 'mv-sale', type: 'SALE', qty: -1, sale_id: 's1' })] });
    expect((await del('mv-sale')).status).toBe(400);
    await ok('POST', '/api/admin/shops', { token: ADMIN, body: { code: 'XX', name: 'อื่น', username: 'owner2', password: PW } });
    const other = (await ok('POST', '/api/admin/login', { body: { username: 'owner2', password: PW } })).token;
    expect((await del('m1', other)).status).toBe(403);
    expect(stock()).toBe(9);
  });
});

describe('PP-09 migration', () => {
  test('ฐานข้อมูลเก่าที่รัน 012 แล้ว push และ pull ได้', async () => {
    for (const c of ['products.category', 'products.image', 'sales.cash_amount', 'sales.transfer_amount']) {
      const [t, col] = c.split('.');
      db.exec(`ALTER TABLE ${t} DROP COLUMN ${col}`);
    }
    db.exec(readSql('migrations/012-product-category-image-mixed-payment.sql'));
    await push(owner, { products: [product({ category: 'กล่อง', image: 'IMG' })], sales: [sale({ payment: 'MIXED', cash_amount: 5, transfer_amount: 15 })] });
    const { changes } = await pull(owner);
    expect(changes.products[0]).toMatchObject({ category: 'กล่อง', image: 'IMG' });
    expect(changes.sales[0]).toMatchObject({ cash_amount: 5, transfer_amount: 15 });
  });
});

describe('PP-11 แอปเก่าที่ไม่ส่งบางคอลัมน์', () => {
  const { category, image, ...oldRow } = product({ price: 12, updated_at: T1 });

  test('หมวดและรูปเดิมไม่หาย แต่ราคาอัปเดต', async () => {
    await push(owner, { products: [product({ category: 'กล่อง', image: 'IMG' })] });
    await push(owner, { products: [oldRow] });
    expect(row("SELECT price, category, image FROM products WHERE id = 'p1'")).toEqual({ price: 12, category: 'กล่อง', image: 'IMG' });
  });

  test('แอปใหม่ยังล้างหมวดและรูปได้ และสินค้าใหม่จากแอปเก่าใช้ค่าว่าง', async () => {
    await push(owner, { products: [product({ category: 'กล่อง', image: 'IMG' })] });
    await push(owner, { products: [{ ...oldRow, id: 'p2' }, product({ updated_at: T1 }), { ...oldRow, id: 'p3' }] });
    expect(row("SELECT category, image FROM products WHERE id = 'p1'")).toEqual({ category: '', image: '' });
    expect(row("SELECT category, image FROM products WHERE id = 'p2'")).toEqual({ category: '', image: '' });
    expect(row('SELECT COUNT(*) AS n, COUNT(DISTINCT seq) AS s FROM products')).toEqual({ n: 3, s: 3 });
  });
});

describe('PP-12 คืนเงินบิลจากกะที่ปิดแล้ว', () => {
  const shift = (o) => ({
    id: 'sh2', device_no: 1, staff: 'owner1', status: 'OPEN', opened_at: '2026-01-01 12:00:00', closed_at: null,
    opening_cash: 0, cash_sales: 0, transfer_sales: 0, total_sales: 0, discount_total: 0, bill_count: 0, void_count: 0,
    expected_cash: 0, actual_cash: null, cash_diff: null, note: '', updated_at: T0, ...o,
  });

  test('ยอดสดของกะที่เปิดอยู่หักเงินคืน และเห็นบิลที่คืนในกะนั้น', async () => {
    await push(owner, {
      shifts: [shift({ id: 'sh1', status: 'CLOSED', closed_at: '2026-01-01 11:00:00', opened_at: '2026-01-01 06:00:00', cash_sales: 20, total_sales: 20 }), shift()],
      sales: [
        sale({ shift_id: 'sh1', status: 'VOID', void_shift_id: 'sh2', updated_at: T1 }),
        sale({ id: 's2', shift_id: 'sh2', total: 50 }),
      ],
    });
    const { shifts } = await ok('GET', '/api/admin/shifts?from=2026-01-01&to=2026-01-01', { token: ownerWeb });
    expect(shifts.find((s) => s.id === 'sh2')).toMatchObject({ cash_sales: 30, total_sales: 30, expected_cash: 30, bill_count: 1, void_count: 1 });
    expect(shifts.find((s) => s.id === 'sh1')).toMatchObject({ cash_sales: 20 });
    const { sales } = await ok('GET', '/api/admin/shifts/sh2/sales', { token: ownerWeb });
    expect(sales.map((s) => s.id).sort()).toEqual(['s1', 's2']);
    expect((await pull(owner)).changes.sales.find((s) => s.id === 's1').void_shift_id).toBe('sh2');
  });
});

describe('PP-13 คีย์ต่ออายุ', () => {
  const addKey = (code, plan = 'MONTHLY', days = 30) =>
    db.query("INSERT INTO license_keys (code, plan, days, created_at) VALUES (?, ?, ?, '')").run(code, plan, days);
  const redeem = (code) => call('POST', '/api/license/redeem', { token: owner, body: { code } });
  const setPlan = (plan, expires = null) => db.query('UPDATE shops SET plan = ?, expires_at = ?').run(plan, expires);
  const used = () => row('SELECT COUNT(*) AS n FROM license_keys WHERE used_shop_id IS NOT NULL').n;

  test.each([['SUSPENDED', 403], ['LIFETIME', 409]])('ร้าน %s ใช้คีย์ไม่ได้และคีย์ไม่ถูกใช้', async (plan, status) => {
    setPlan(plan);
    addKey('K1');
    expect((await redeem('K1')).status).toBe(status);
    expect(row('SELECT plan FROM shops').plan).toBe(plan);
    expect(used()).toBe(0);
  });

  test('คีย์สองใบที่ใช้พร้อมกัน นับวันครบเท่าจำนวนใบที่สำเร็จ', async () => {
    const start = Date.now() + 10 * 86400000;
    setPlan('MONTHLY', new Date(start).toISOString());
    addKey('K1');
    addKey('K2');
    const done = (await Promise.all([redeem('K1'), redeem('K2')])).filter((r) => r.status === 200).length;
    expect(done).toBeGreaterThan(0);
    expect(used()).toBe(done);
    expect(Date.parse(row('SELECT expires_at FROM shops').expires_at)).toBe(start + done * 30 * 86400000);
  });
});

describe('PP-15 index และ migration 013', () => {
  const plan = (sql) => db.query(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join('|');
  const check = () => {
    expect(plan("SELECT name FROM sale_items WHERE sale_id = 'x' ORDER BY rowid")).toContain('idx_sale_items_sale');
    expect(plan("SELECT id FROM movements WHERE shop_id = 'x' AND created_at >= 'a' ORDER BY created_at DESC")).toContain('idx_movements_created');
  };
  test('ฐานข้อมูลใหม่มี index', check);
  test('ฐานข้อมูลเดิมที่รัน 013 แล้วมี index และ sync ได้', async () => {
    for (const i of ['idx_sale_items_sale', 'idx_movements_created', 'idx_sales_void_shift']) db.exec(`DROP INDEX IF EXISTS ${i}`);
    if (db.query("SELECT 1 FROM pragma_table_info('sales') WHERE name = 'void_shift_id'").get()) db.exec('ALTER TABLE sales DROP COLUMN void_shift_id');
    db.exec(readSql('migrations/013-refund-shift-and-indexes.sql'));
    check();
    await push(owner, { sales: [sale({ void_shift_id: 'x' })] });
    expect(row('SELECT void_shift_id FROM sales').void_shift_id).toBe('x');
  });
});

describe('ความยาวรหัสผ่านขั้นต่ำ 6 ตัว', () => {
  const short = 'abc12';
  const min = 'abc123';

  for (const [name, method, path, token, body] of [
    ['แอดมินตั้งรหัสให้เจ้าของ', 'POST', '/api/admin/accounts/owner1/password', () => ADMIN, (password) => ({ password })],
    ['เจ้าของตั้งรหัสให้พนักงาน', 'POST', '/api/admin/staff/staff1/password', () => ownerWeb, (password) => ({ password })],
    ['เจ้าของสร้างพนักงาน', 'POST', '/api/admin/staff', () => ownerWeb, (password) => ({ shop_codes: ['SM'], username: 'staff2', password })],
  ]) {
    test(name, async () => {
      expect((await call(method, path, { token: token(), body: body(short) })).status).toBe(400);
      expect((await call(method, path, { token: token(), body: body(min) })).status).toBe(200);
    });
  }
});
