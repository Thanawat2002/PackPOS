import { beforeEach, describe, expect, test } from 'bun:test';
import { staffHours } from '../hours.js';
import worker from '../index.js';
import { hoursCsv, hoursText } from '../../web/src/lib/hours.ts';
import { createD1, readSql } from './d1.js';

const NOW = '2026-12-27 12:00:00';
const sh = (id, opened_at, closed_at, o = {}) => ({
  id, shop_id: 'x', device_no: 1, staff: 'a', status: closed_at ? 'CLOSED' : 'OPEN', opened_at, closed_at, ...o,
});
const calc = (shifts, { edits = [], month = '2026-12', now = NOW } = {}) =>
  staffHours(shifts, new Map(edits.map((e) => [e.shift_id, e])), month, now);
const H = 3600;

describe('สูตรคิดชั่วโมง', () => {
  test('กะข้ามคืนที่ต่อกันเป็นของวันที่เริ่มรอบ และไม่นับช่วงพัก', () => {
    const [p] = calc([
      sh('1', '2026-12-25 22:55:53', '2026-12-26 01:44:35'),
      sh('2', '2026-12-26 01:49:25', '2026-12-26 08:18:29'),
    ]);
    expect([p.seconds, p.days, p.shifts.map((s) => s.day)]).toEqual([9 * H + 17 * 60 + 46, 1, ['2026-12-25', '2026-12-25']]);
  });

  test('กะข้ามเดือนนับในเดือนที่เริ่มรอบเดือนเดียว', () => {
    const shifts = [sh('1', '2026-11-30 22:00:00', '2026-12-01 02:00:00'), sh('2', '2026-12-01 02:30:00', '2026-12-01 04:30:00')];
    expect(calc(shifts, { month: '2026-11' })[0].seconds).toBe(6 * H);
    expect(calc(shifts)).toEqual([]);
  });

  test('คนเดียวเปิดสองเครื่องพร้อมกัน นับเวลาที่ซ้อนกันครั้งเดียว', () => {
    const [p] = calc([
      sh('1', '2026-12-10 08:00:00', '2026-12-10 16:00:00'),
      sh('2', '2026-12-10 10:00:00', '2026-12-10 12:00:00', { device_no: 2 }),
      sh('3', '2026-12-10 15:00:00', '2026-12-10 18:00:00', { device_no: 3, staff: ' A ' }),
    ]);
    expect(p.seconds).toBe(10 * H);
    expect(p.shifts.map((s) => s.seconds)).toEqual([8 * H, 0, 2 * H]);
  });

  test('คนละคนทำงานพร้อมกันนับแยกกัน', () => {
    const got = calc([sh('1', '2026-12-10 08:00:00', '2026-12-10 10:00:00'), sh('2', '2026-12-10 08:00:00', '2026-12-10 11:00:00', { staff: 'b', device_no: 2 })]);
    expect(got.map((p) => [p.staff, p.seconds])).toEqual([['a', 2 * H], ['b', 3 * H]]);
  });

  test('เกิน 16 ชม. ต้องตรวจสอบและไม่รวม พอดี 16 ชม. ยังนับ', () => {
    const [p] = calc([
      sh('ok', '2026-12-10 00:00:00', '2026-12-10 16:00:00'),
      sh('long', '2026-12-12 00:00:00', '2026-12-12 16:00:01'),
      sh('bad', '2026-12-14 10:00:00', '2026-12-14 09:00:00'),
    ]);
    expect(p.shifts.map((s) => s.state)).toEqual(['ok', 'review', 'review']);
    expect([p.seconds, p.days, p.review]).toEqual([16 * H, 1, 2]);
  });

  test('กะที่ต้องตรวจสอบไม่บังเวลาของกะอื่นที่ซ้อนอยู่', () => {
    const [p] = calc([sh('long', '2026-12-10 00:00:00', '2026-12-11 12:00:00'), sh('2', '2026-12-10 08:00:00', '2026-12-10 10:00:00', { device_no: 2 })]);
    expect(p.seconds).toBe(2 * H);
  });

  test('กะที่เปิดอยู่ยังไม่รวม เกิน 16 ชม. ถือว่าลืมปิด', () => {
    const [p] = calc([sh('old', '2026-12-25 08:00:00', null), sh('now', '2026-12-27 08:00:00', null, { device_no: 2 })]);
    expect(p.shifts.map((s) => s.state)).toEqual(['review', 'open']);
    expect([p.seconds, p.days, p.review, p.open]).toEqual([0, 0, 1, 1]);
  });

  test('เวลาที่เจ้าของแก้แทนเวลาเดิม และแก้ให้เป็นศูนย์คือไม่นับ', () => {
    const shifts = [sh('1', '2026-12-10 01:00:00', '2026-12-10 22:00:00'), sh('2', '2026-12-12 08:00:00', null)];
    const edits = [
      { shift_id: '1', opened_at: '2026-12-10 15:00:00', closed_at: '2026-12-10 22:00:00', reason: 'ลืมปิด', edited_by: 'o', edited_at: 't' },
      { shift_id: '2', opened_at: '2026-12-12 08:00:00', closed_at: '2026-12-12 08:00:00', reason: 'ไม่ได้มา', edited_by: 'o', edited_at: 't' },
    ];
    const [p] = calc(shifts, { edits });
    expect([p.seconds, p.days, p.review]).toEqual([7 * H, 1, 0]);
    expect(p.shifts[0]).toMatchObject({ raw_opened_at: '2026-12-10 01:00:00', opened_at: '2026-12-10 15:00:00', edit: { reason: 'ลืมปิด' } });
  });
});

describe('API ชั่วโมงพนักงาน', () => {
  const PW = 'test-pass-1';
  let env, db, owner, other, dev;
  const call = async (method, path, token, body) => {
    const res = await worker.fetch(new Request(`https://example.com/api${path}`, {
      method, headers: { 'content-type': 'application/json', 'x-app-version': '2.0.11', authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    return { status: res.status, ...(await res.json()) };
  };
  const row = (id, staff, opened_at, closed_at, updated_at = '2020-01-10T00:00:00.000Z') => ({
    id, device_no: 1, staff, status: closed_at ? 'CLOSED' : 'OPEN', opened_at, closed_at, opening_cash: 0, cash_sales: 0, transfer_sales: 0,
    total_sales: 0, discount_total: 0, bill_count: 0, void_count: 0, expected_cash: 0, actual_cash: null, cash_diff: null, note: '', updated_at,
  });
  const hours = async (q = '', token = owner) => call('GET', `/admin/hours?month=2020-01${q}`, token);
  const edit = (id, body, token = owner) => call('POST', `/admin/shifts/${id}/time`, token, body);
  const good = { opened_at: '2020-01-05 15:00:00', closed_at: '2020-01-05 22:00:00', reason: 'ลืมปิดกะ' };

  beforeEach(async () => {
    const d1 = createD1();
    db = d1.raw;
    env = { MIN_APP_VERSION: '2.0.5', ADMIN_TOKEN: 'root', DB: d1 };
    for (const [code, username] of [['SM', 'owner1'], ['XX', 'owner2']]) {
      await call('POST', '/admin/shops', 'root', { code, name: code, plan: 'LIFETIME', username, password: PW });
    }
    owner = (await call('POST', '/admin/login', '', { username: 'owner1', password: PW })).token;
    other = (await call('POST', '/admin/login', '', { username: 'owner2', password: PW })).token;
    await call('POST', '/admin/staff', owner, { username: 'staffa', password: PW, shop_codes: ['SM'] });
    dev = (await call('POST', '/device/login', '', { username: 'owner1', password: PW, shop_code: 'SM', device_id: 'device-owner-0001' })).token;
    await call('POST', '/push', dev, { changes: { shifts: [
      row('s1', 'staffa', '2020-01-04 08:00:00', '2020-01-04 12:00:00'),
      row('s2', 'staffa', '2020-01-05 01:00:00', '2020-01-05 22:00:00'),
      row('own', 'owner1', '2020-01-04 08:00:00', '2020-01-04 09:00:00'),
    ] } });
  });

  test('แสดงเฉพาะพนักงานเมื่อเลือก และแสดงทุกคนได้', async () => {
    const d = await hours('&role=staff');
    expect(d.staff.map((p) => [p.staff, p.seconds, p.review])).toEqual([['staffa', 4 * H, 1]]);
    expect((await hours()).staff.map((p) => p.staff)).toEqual(['owner1', 'staffa']);
    expect((await call('GET', '/admin/hours?month=2020-13', owner)).status).toBe(400);
  });

  test('แก้เวลาแล้วชั่วโมงเปลี่ยน เครื่อง sync ทับไม่ได้ และคืนค่าเดิมได้', async () => {
    expect((await edit('s2', good)).status).toBe(200);
    await call('POST', '/push', dev, { changes: { shifts: [row('s2', 'staffa', '2020-01-05 01:00:00', '2020-01-05 23:00:00', '2020-01-11T00:00:00.000Z')] } });
    const p = (await hours('&role=staff')).staff[0];
    expect([p.seconds, p.review, p.shifts[1].edit.edited_by]).toEqual([11 * H, 0, 'owner1']);
    expect(db.query("SELECT opened_at FROM shifts WHERE id = 's2'").get().opened_at).toBe('2020-01-05 01:00:00');
    expect((await call('DELETE', '/admin/shifts/s2/time', owner)).status).toBe(200);
    expect((await hours('&role=staff')).staff[0].review).toBe(1);
  });

  test('ปฏิเสธเวลาที่ผิด', async () => {
    for (const bad of [
      { reason: ' ' }, { opened_at: '2020-02-31 10:00:00' }, { closed_at: '2020-01-05 14:00:00' },
      { closed_at: '2020-01-06 15:00:01' }, { opened_at: '2999-01-01 08:00:00', closed_at: '2999-01-01 09:00:00' },
    ]) expect((await edit('s2', { ...good, ...bad })).status).toBe(400);
    expect((await edit('nope', good)).status).toBe(404);
  });

  test('แก้กะที่กำลังทำงานอยู่ไม่ได้', async () => {
    const local = new Date(Date.now() + 6 * H * 1000).toISOString().slice(0, 19).replace('T', ' ');
    await call('POST', '/push', dev, { changes: { shifts: [row('live', 'staffa', local, null)] } });
    expect((await edit('live', good)).status).toBe(409);
  });

  test('ร้านอื่นและเครื่องหน้าร้านดูหรือแก้ไม่ได้', async () => {
    expect((await hours('', other)).staff).toEqual([]);
    expect((await edit('s2', good, other)).status).toBe(403);
    expect((await call('DELETE', '/admin/shifts/s2/time', other)).status).toBe(403);
    expect((await edit('s2', good, dev)).status).toBe(401);
  });

  test('ฐานข้อมูลเดิมที่รัน 015 แล้วแก้เวลาได้', async () => {
    db.exec('DROP TABLE shift_time_edits');
    db.exec(readSql('migrations/015-shift-time-edits.sql'));
    expect((await edit('s2', good)).status).toBe(200);
  });
});

describe('หน้าเว็บ', () => {
  test('ข้อความชั่วโมง', () => {
    expect([hoursText(33466), hoursText(0), hoursText(59 * 60)]).toEqual(['9 ชม. 17 นาที', '0 นาที', '59 นาที']);
  });

  test('CSV มียอดรวม และข้อความที่ขึ้นต้นด้วย = ไม่กลายเป็นสูตร', () => {
    const [p] = calc([sh('1', '2026-12-10 08:00:00', '2026-12-10 09:30:00')], {
      edits: [{ shift_id: '1', opened_at: '2026-12-10 08:00:00', closed_at: '2026-12-10 09:30:00', reason: '=1+1,"x"', edited_by: 'o', edited_at: 't' }],
    });
    const lines = hoursCsv([p]).split('\r\n');
    expect(lines[1]).toContain('1.50');
    expect(lines[1]).toContain(`"'=1+1,""x"""`);
    expect(lines[2]).toContain('รวม 1 วัน');
  });
});
