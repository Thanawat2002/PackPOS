import { beforeEach, describe, expect, test } from 'bun:test';
import cases from '../../../shared/round-cases.json';
import worker from '../index.js';
import { assignRounds, ROUND_JOIN_SQL } from '../rounds.js';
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

describe('รวมกะเป็นรอบทำงาน', () => {
  test.each(cases.map((c) => [c.name, c]))('%s', (_, { shifts, expected }) => {
    const got = Object.fromEntries([...assignRounds(shifts)].map(([id, r]) => [id, [r.round_id, r.round_day]]));
    expect(got).toEqual(expected);
  });
});

describe('รายงานนับตามรอบทำงาน', () => {
  const sale = (id, total, created_at, shift_id, o = {}) => ({
    id, receipt_no: id, total, discount: 0, note: '', paid: total, change: 0, payment: 'CASH', cash_amount: 0,
    transfer_amount: 0, status: 'PAID', void_reason: '', voided_at: null, staff: '', shift_id, created_at, updated_at: T0, ...o,
  });
  const item = (sale_id, subtotal) => ({
    id: `i-${sale_id}`, sale_id, product_id: 'p1', name: 'กล่อง', size: '', unit: 'ใบ', price: subtotal, qty: 1, subtotal,
    created_at: '2026-12-26 00:00:00',
  });
  const get = (path) => ok('GET', `/api/admin/${path}`, { token: ownerWeb });
  const sum = (rows, k = 'total') => rows.reduce((n, r) => n + r[k], 0);
  // daily มีข้อมูลของกราฟ 14 วันติดมาด้วย จึงกรองเฉพาะช่วงที่ขอ
  const summary = async (from, to = from) => {
    const d = await get(`summary?from=${from}&to=${to}`);
    return { total: sum(d.daily.filter((r) => r.day >= from && r.day <= to)), top: sum(d.top, 'revenue') };
  };
  const D25 = '2026-12-25';
  const D26 = '2026-12-26';

  beforeEach(async () => {
    const sales = [
      sale('b1', 3220, '2026-12-25 23:30:00', 'sh1'),
      sale('b2', 352, '2026-12-26 00:30:00', 'sh1'),
      sale('b3', 525, '2026-12-26 03:00:00', 'sh2'),
      sale('b4', 160, '2026-12-26 09:12:00', 'sh3'),
    ];
    await push(owner, {
      shifts: [
        shift(),
        shift({ id: 'sh2', opened_at: '2026-12-26 01:49:25', closed_at: '2026-12-26 08:18:29', actual_transfer: 200 }),
        shift({ id: 'sh3', staff: 'staffb', status: 'OPEN', opened_at: '2026-12-26 08:19:14', closed_at: null }),
      ],
      sales,
      sale_items: sales.map((s) => item(s.id, s.total)),
    });
  });

  test('ยอดหลังเที่ยงคืนอยู่ในวันที่เริ่มรอบ และแต่ละบิลถูกนับครั้งเดียว', async () => {
    expect(await summary(D25)).toEqual({ total: 4097, top: 4097 });
    expect(await summary(D26)).toEqual({ total: 160, top: 160 });
    expect(await summary(D25, D26)).toEqual({ total: 4257, top: 4257 });
    expect(await summary('2026-12-24')).toEqual({ total: 0, top: 0 });
  });

  test('หน้าบิลใช้วันเดียวกับหน้าภาพรวม', async () => {
    expect((await get(`sales?from=${D25}&to=${D25}`)).sales.map((s) => s.id)).toEqual(['b3', 'b2', 'b1']);
    expect((await get(`sales?from=${D26}&to=${D26}`)).sales.map((s) => s.id)).toEqual(['b4']);
  });

  test('กะที่เปิดค้างไม่ดูดยอดวันนี้ไปวันเก่า (เกิน 24 ชม. ใช้วันที่ของบิล)', async () => {
    await push(owner, {
      shifts: [shift({ id: 'old', device_no: 4, staff: 'staffc', status: 'OPEN', opened_at: '2026-12-24 23:20:31', closed_at: null })],
      sales: [
        sale('c1', 1, '2026-12-25 23:20:30', 'old'),
        sale('c2', 2, '2026-12-26 10:00:00', 'old'),
        sale('c3', 4, '2026-12-26 00:01:00', ''),
      ],
    });
    expect((await summary('2026-12-24')).total).toBe(1);
    expect((await summary(D25)).total).toBe(4097);
    expect((await summary(D26)).total).toBe(166);
  });

  test('หน้าเข้า-ออกงานบอกรอบของแต่ละกะ และไม่ตัดรอบขาดครึ่ง', async () => {
    const closed = (await get(`shifts?from=${D25}&to=${D25}&status=CLOSED`)).shifts;
    expect(closed.map((s) => [s.id, s.round_id, s.round_day, s.round_started_at, s.actual_transfer])).toEqual([
      ['sh2', 'sh1', D25, '2026-12-25 22:55:53', 200],
      ['sh1', 'sh1', D25, '2026-12-25 22:55:53', null],
    ]);
    // กะที่ยังเปิดอยู่แสดงเสมอเหมือนเดิม
    expect((await get(`shifts?from=${D25}&to=${D25}`)).shifts.map((s) => s.id)).toEqual(['sh3', 'sh2', 'sh1']);
    expect((await get(`shifts?from=${D26}&to=${D26}&status=CLOSED`)).shifts).toEqual([]);
    expect((await get(`shifts?from=${D25}&to=${D26}&staff=STAFFA`)).shifts.map((s) => s.id)).toEqual(['sh2', 'sh1']);
  });

  test('เลือกเฉพาะพนักงาน: ซ่อนกะของเจ้าของ แต่กะของบัญชีที่ลบไปแล้วยังอยู่ถ้ามีบิล', async () => {
    await ok('POST', '/api/admin/staff', { token: ownerWeb, body: { username: 'staffb', password: PW, shop_code: 'SM', shop_codes: ['SM'] } });
    const open = (id, staff, device_no) => shift({ id, staff, device_no, status: 'OPEN', opened_at: '2026-12-26 09:00:00', closed_at: null });
    await push(owner, {
      shifts: [open('own', ' Owner1', 5), open('gone', 'gone', 6), open('goneSold', 'gone', 7), open('new', 'staffb', 8)],
      sales: [sale('b5', 10, '2026-12-26 09:30:00', 'own'), sale('b6', 10, '2026-12-26 09:30:00', 'goneSold')],
    });
    const ids = async (q) => (await get(`shifts?from=${D25}&to=${D26}${q}`)).shifts.map((s) => s.id).sort();
    expect(await ids('&role=staff')).toEqual(['goneSold', 'new', 'sh1', 'sh2', 'sh3']);
    expect(await ids('')).toEqual(['gone', 'goneSold', 'new', 'own', 'sh1', 'sh2', 'sh3']);
  });

  test('บัญชีเดียวทำต่อกันหลายสัปดาห์: บิลอยู่วันเดียวเสมอ ไม่ว่าจะเลือกช่วงไหน', async () => {
    const at = (min) => new Date(Date.UTC(2026, 9, 1) + min * 60_000).toISOString().slice(0, 19).replace('T', ' ');
    const opens = Array.from({ length: 90 }, (_, i) => 360 + i * 480 + (((i * i * 11) % 101) % 21) - 10);
    await push(owner, {
      shifts: opens.map((m, i) => shift({
        id: `c${i}`, device_no: 9, staff: 'shared', opened_at: at(m), closed_at: at((opens[i + 1] ?? m + 480) - 1),
      })),
      sales: opens.flatMap((m, i) => [sale(`x${i}`, 1, at(m + 5), `c${i}`), sale(`y${i}`, 1, at(m + 400), `c${i}`)]),
    });
    const seen = new Map();
    for (let d = 0; d < 32; d++) {
      const day = at(d * 1440).slice(0, 10);
      const { sales } = await get(`sales?from=${day}&to=${day}`);
      for (const s of sales) seen.set(s.id, (seen.get(s.id) || 0) + 1);
      expect((await summary(day)).total).toBe(sales.length);
    }
    expect([...seen].filter(([, n]) => n !== 1)).toEqual([]);
    expect(seen.size).toBe(180);
  });

  test('จับคู่บิลกับรอบด้วย index ไม่ไล่อ่านทุกกะต่อหนึ่งบิล', () => {
    const plan = db.query(`EXPLAIN QUERY PLAN SELECT rm.s FROM sales s ${ROUND_JOIN_SQL}`).all('[]').map((r) => r.detail).join('|');
    expect(plan).toContain('SEARCH rm USING AUTOMATIC');
  });

  test('รอบที่ทำต่ออยู่นับเป็นกำลังทำงานทั้งรอบ', async () => {
    await push(owner, { shifts: [shift({ id: 'sh2', status: 'OPEN', opened_at: '2026-12-26 01:49:25', closed_at: null, updated_at: T1 })] });
    expect((await get(`shifts?from=${D25}&to=${D25}&status=CLOSED`)).shifts).toEqual([]);
    expect((await get(`shifts?from=${D25}&to=${D25}&status=OPEN&staff=staffa`)).shifts.map((s) => s.id)).toEqual(['sh2', 'sh1']);
  });
});
