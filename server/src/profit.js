// กำไรขั้นต้น = ยอดขายหลังหักส่วนลดและ VAT − ต้นทุน ณ วันที่ขาย (คำนวณตอนอ่าน ไม่เก็บลงฐานข้อมูล)
import { BILL_DAY_SQL, ROUND_JOIN_SQL } from './rounds.js';

// ส่วนลดท้ายบิลเฉลี่ยเข้าทุกรายการตามสัดส่วนราคา
// บิลไม่ได้เก็บ vat_mode: VAT บวกเพิ่มดูจากยอดบิลที่เกินราคาสินค้า ส่วน VAT รวมในราคาใช้ค่าที่ร้านตั้งอยู่ตอนนี้
// ผูก roundMapJson() กับ ? ตัวแรก แล้วตามด้วยเงื่อนไขช่วงวันและสาขา
export const profitRowsSql = (where) => `WITH b AS (
  SELECT s.shop_id, ${BILL_DAY_SQL} AS day, s.total, s.discount, i.product_id, i.name, i.size, i.unit, i.qty, i.subtotal,
         SUM(i.subtotal) OVER (PARTITION BY s.id) AS gross
  FROM sales s ${ROUND_JOIN_SQL} JOIN sale_items i ON i.sale_id = s.id
  WHERE s.status = 'PAID' AND ${where}
)
SELECT b.shop_id, b.day, b.product_id, COALESCE(MAX(p.name), MAX(b.name)) AS name, COALESCE(MAX(p.size), MAX(b.size)) AS size,
       COALESCE(MAX(p.unit), MAX(b.unit)) AS unit, SUM(b.qty) AS qty,
       SUM(CASE WHEN b.gross > 0 THEN b.subtotal * (b.gross - b.discount) / b.gross
         / CASE WHEN v.value = 'INCLUDED' AND b.total <= (b.gross - b.discount) * 1.035 THEN 1.07 ELSE 1 END ELSE 0 END) AS revenue
FROM b LEFT JOIN products p ON p.id = b.product_id
LEFT JOIN shop_settings v ON v.shop_id = b.shop_id AND v.key = 'vat_mode'
GROUP BY b.shop_id, b.day, b.product_id`;

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// list เรียงตามวันที่เริ่มใช้ · ขายก่อนต้นทุนแรก = ใช้ต้นทุนแรกเป็นค่าประมาณ
export function costOn(list, day) {
  if (!list?.length) return null;
  let hit = null;
  for (const c of list) if (c.effective_from <= day) hit = c;
  return { cost: (hit || list[0]).cost, estimated: !hit };
}

export function buildProfit(rows, costs) {
  const costsOf = new Map();
  for (const c of [...costs].sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1))) {
    if (!costsOf.has(c.product_id)) costsOf.set(c.product_id, []);
    costsOf.get(c.product_id).push(c);
  }
  const daily = new Map();
  const products = new Map();
  for (const r of rows) {
    const c = costOn(costsOf.get(r.product_id), r.day);
    const dKey = `${r.day}|${r.shop_id}`;
    if (!daily.has(dKey)) daily.set(dKey, { day: r.day, shop_id: r.shop_id, revenue: 0, cost: 0, missing_revenue: 0, estimated: false });
    const pKey = `${r.shop_id}|${r.product_id}`;
    if (!products.has(pKey)) {
      products.set(pKey, { shop_id: r.shop_id, product_id: r.product_id, name: r.name, size: r.size, unit: r.unit, qty: 0, revenue: 0, cost: 0, missing: !c, estimated: false });
    }
    const d = daily.get(dKey);
    const p = products.get(pKey);
    p.qty += r.qty;
    p.revenue += r.revenue;
    if (!c) {
      d.missing_revenue += r.revenue;
      continue;
    }
    d.revenue += r.revenue;
    for (const x of [d, p]) {
      x.cost += c.cost * r.qty;
      x.estimated ||= c.estimated;
    }
  }
  const round = (x) => ({ ...x, revenue: r2(x.revenue), cost: r2(x.cost) });
  return {
    daily: [...daily.values()].map((d) => ({ ...round(d), missing_revenue: r2(d.missing_revenue) })).sort((a, b) => (a.day < b.day ? -1 : 1)),
    products: [...products.values()].map(round).sort((a, b) => (b.revenue - b.cost) - (a.revenue - a.cost)),
  };
}
