import { beforeEach, describe, expect, test } from 'bun:test';
import worker from '../index.js';
import { buildProfit, costOn } from '../profit.js';
import { createD1, readSql } from './d1.js';

const c = (effective_from, cost, product_id = 'p1') => ({ product_id, effective_from, cost });

test('ใช้ต้นทุน ณ วันที่ขาย ก่อนต้นทุนแรกเป็นค่าประมาณ', () => {
  const list = [c('2026-01-05', 7), c('2026-01-10', 8)];
  expect(['2026-01-01', '2026-01-05', '2026-01-09', '2026-01-10'].map((d) => costOn(list, d))).toEqual([
    { cost: 7, estimated: true }, { cost: 7, estimated: false }, { cost: 7, estimated: false }, { cost: 8, estimated: false },
  ]);
  expect(costOn(undefined, '2026-01-01')).toBe(null);
});

test('สินค้าที่ไม่มีต้นทุนไม่รวมในกำไร และต้นทุนที่ส่งมาไม่เรียงก็คิดถูก', () => {
  const row = (product_id, day, qty, revenue) => ({ shop_id: 's', product_id, day, name: product_id, size: '', unit: 'ใบ', qty, revenue });
  const got = buildProfit([row('p1', '2026-01-06', 1, 12), row('p1', '2026-01-11', 1, 12), row('p2', '2026-01-06', 2, 50)], [c('2026-01-10', 8), c('2026-01-05', 7)]);
  expect(got.daily.map((d) => [d.day, d.revenue, d.cost, d.missing_revenue])).toEqual([['2026-01-06', 12, 7, 50], ['2026-01-11', 12, 8, 0]]);
  expect(got.products.find((p) => p.product_id === 'p1')).toMatchObject({ qty: 2, revenue: 24, cost: 15, missing: false });
  expect(got.products.find((p) => p.product_id === 'p2')).toMatchObject({ revenue: 50, cost: 0, missing: true });
});

describe('API', () => {
  const PW = 'pass-1234';
  const T = '2020-01-01T00:00:00.000Z';
  let env, db, owner, other, dev;
  const call = async (method, path, token, body) => {
    const res = await worker.fetch(new Request(`https://example.com/api${path}`, {
      method, headers: { 'content-type': 'application/json', 'x-app-version': '2.0.11', authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    return { status: res.status, ...(await res.json()) };
  };
  const product = (id, price) => ({ id, name: id, size: '', unit: 'ใบ', price, sort_order: 0, min_qty: 0, active: 1, barcode: '', category: '', image: '', updated_at: T });
  const sell = (id, created_at, lines, { discount = 0, total, status = 'PAID', shift_id = '' } = {}) => {
    const items = lines.map(([product_id, qty, price], n) => ({ id: `${id}-${n}`, sale_id: id, product_id, name: product_id, size: '', unit: 'ใบ', price, qty, subtotal: qty * price, created_at }));
    const t = total ?? items.reduce((s, i) => s + i.subtotal, 0) - discount;
    return call('POST', '/push', dev, { changes: { sale_items: items, sales: [{ id, receipt_no: id, total: t, discount, note: '', paid: t, change: 0, payment: 'CASH', cash_amount: 0, transfer_amount: 0, status, void_reason: '', voided_at: null, staff: 'o', shift_id, void_shift_id: '', created_at, updated_at: T }] } });
  };
  const save = (items, effective_from = '2020-01-01', token = owner) =>
    call('POST', '/admin/costs', token, { effective_from, items: items.map(([product_id, cost]) => ({ product_id, cost })) });
  const profit = (q = 'from=2020-01-01&to=2020-01-31', token = owner) => call('GET', `/admin/profit?${q}`, token);
  const vat = (value) => db.exec(`INSERT INTO shop_settings SELECT id, 'vat_mode', '${value}', '', 1 FROM shops WHERE code = 'SM'`);

  beforeEach(async () => {
    const d1 = createD1();
    db = d1.raw;
    env = { MIN_APP_VERSION: '2.0.5', ADMIN_TOKEN: 'root', DB: d1 };
    for (const [code, username] of [['SM', 'owner1'], ['XX', 'owner2']]) {
      await call('POST', '/admin/shops', 'root', { code, name: code, plan: 'LIFETIME', username, password: PW });
    }
    owner = (await call('POST', '/admin/login', '', { username: 'owner1', password: PW })).token;
    other = (await call('POST', '/admin/login', '', { username: 'owner2', password: PW })).token;
    dev = (await call('POST', '/device/login', '', { username: 'owner1', password: PW, shop_code: 'SM', device_id: 'device-owner-0001' })).token;
    await call('POST', '/push', dev, { changes: { products: [product('p1', 12), product('p2', 30)] } });
  });

  test('ขาย 10 ใบ ใบละ 12 ลด 10 ทุน 7 = กำไร 40 และไม่นับบิลยกเลิก', async () => {
    await save([['p1', 7]]);
    await sell('a', '2020-01-04 10:00:00', [['p1', 10, 12]], { discount: 10 });
    await sell('b', '2020-01-04 11:00:00', [['p1', 5, 12]], { status: 'VOID' });
    const d = await profit();
    expect(d.daily).toHaveLength(1);
    expect(d.daily[0]).toMatchObject({ day: '2020-01-04', revenue: 110, cost: 70, missing_revenue: 0, estimated: false });
  });

  test('ส่วนลดเฉลี่ยตามราคา และแยกยอดสินค้าที่ยังไม่มีต้นทุน', async () => {
    await save([['p1', 7]]);
    await sell('a', '2020-01-04 10:00:00', [['p1', 5, 12], ['p2', 1, 30]], { discount: 9 });
    expect((await profit()).daily[0]).toMatchObject({ revenue: 54, cost: 35, missing_revenue: 27 });
  });

  test('ไม่นับ VAT เป็นรายได้ ทั้งแบบบวกเพิ่มและรวมในราคา', async () => {
    await save([['p1', 7]]);
    vat('INCLUDED');
    await sell('inc', '2020-01-04 10:00:00', [['p1', 10, 10.7]]);
    await sell('exc', '2020-01-05 10:00:00', [['p1', 10, 10]], { total: 107 });
    expect((await profit()).daily.map((d) => d.revenue)).toEqual([100, 100]);
  });

  test('บิลหลังเที่ยงคืนของรอบเดิมใช้ต้นทุนและวันที่ของวันที่เริ่มรอบ', async () => {
    await call('POST', '/push', dev, { changes: { shifts: [{ id: 'r', device_no: 1, staff: 'o', status: 'CLOSED', opened_at: '2020-01-04 20:00:00', closed_at: '2020-01-05 03:00:00', opening_cash: 0, cash_sales: 0, transfer_sales: 0, total_sales: 0, discount_total: 0, bill_count: 0, void_count: 0, expected_cash: 0, actual_cash: null, cash_diff: null, note: '', updated_at: T }] } });
    await save([['p1', 7]]);
    await save([['p1', 9]], '2020-01-05');
    await sell('a', '2020-01-05 01:00:00', [['p1', 1, 12]], { shift_id: 'r' });
    await sell('b', '2020-01-05 10:00:00', [['p1', 1, 12]]);
    expect((await profit()).daily.map((d) => [d.day, d.cost])).toEqual([['2020-01-04', 7], ['2020-01-05', 9]]);
  });

  test('บันทึกซ้ำวันเดิมทับค่าเดิม ลบได้ และไม่บันทึกเลยถ้ามีตัวใดผิด', async () => {
    await save([['p1', 7]]);
    expect((await save([['p1', 7.25], ['p2', 0]])).status).toBe(200);
    for (const bad of [[['p1', -1]], [['p1', '5']], [['p1', null]], [['p1', 1], ['p1', 2]], []]) expect((await save(bad)).status).toBe(400);
    expect((await save([['p1', 1]], '2020-02-31')).status).toBe(400);
    expect((await save([['p1', 1], ['nope', 1]])).status).toBe(403);
    expect((await call('GET', '/admin/costs', owner)).costs.map((x) => [x.product_id, x.cost, x.edited_by]).sort()).toEqual([['p1', 7.25, 'owner1'], ['p2', 0, 'owner1']]);
    expect((await call('DELETE', '/admin/costs/p1/2020-01-01', owner)).status).toBe(200);
    expect((await call('DELETE', '/admin/costs/p1/2020-01-01', owner)).status).toBe(404);
  });

  test('ร้านอื่นและเครื่องหน้าร้านไม่เห็นและแก้ต้นทุนไม่ได้', async () => {
    await save([['p1', 7]]);
    await sell('a', '2020-01-04 10:00:00', [['p1', 1, 12]]);
    const seen = await call('GET', '/admin/costs', other);
    expect([seen.products, seen.costs, (await profit(undefined, other)).daily]).toEqual([[], [], []]);
    expect((await save([['p1', 1]], '2020-01-01', other)).status).toBe(403);
    expect((await call('DELETE', '/admin/costs/p1/2020-01-01', other)).status).toBe(403);
    expect((await call('GET', '/admin/costs', dev)).status).toBe(401);
    const pulled = await call('POST', '/pull', dev, { cursors: {} });
    expect(pulled.status).toBe(200);
    expect(JSON.stringify(pulled)).toContain('p1');
    expect(JSON.stringify(pulled)).not.toContain('cost');
  });

  test('ฐานข้อมูลเดิมที่รัน 018 แล้วใช้ได้ และลบสาขาลบต้นทุนด้วย', async () => {
    db.exec('DROP TABLE product_costs');
    db.exec(readSql('migrations/018-product-costs.sql'));
    expect((await save([['p1', 7]])).status).toBe(200);
    expect((await call('DELETE', '/admin/shops/SM', 'root')).status).toBe(200);
    expect(db.query('SELECT COUNT(*) AS n FROM product_costs').get().n).toBe(0);
  });
});
