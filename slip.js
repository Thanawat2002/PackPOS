// HTML สำหรับกระดาษ 58mm (พื้นที่พิมพ์จริง ~48mm)
const TITLE = { IN: 'ใบรับเข้า', OUT: 'ใบเบิกใช้ในร้าน', ADJUST: 'ใบปรับยอด' };

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const money = (n) => Number(n).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtDate(s) {
  // s = 'YYYY-MM-DD HH:MM:SS'
  const [d, t] = s.split(' ');
  const [y, m, day] = d.split('-');
  return `${day}/${m}/${y} ${t.slice(0, 5)}`;
}

function fmtDay(d) {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return `${day}/${m}/${y}`;
}

const row = (label, value, cls = '') => `<tr class="${cls}"><td>${esc(label)}</td><td class="r">${esc(value)}</td></tr>`;

const STYLE = `
  @page { size: 58mm auto; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { width: 48mm; margin: 0 auto; padding: 1mm 0 6mm;
    font-family: Tahoma, "Leelawadee UI", "Leelawadee", sans-serif;
    font-size: 10.5pt; line-height: 1.35; color: #000; }
  .c { text-align: center; }
  .shop { font-size: 13pt; font-weight: bold; }
  .title { font-size: 11.5pt; font-weight: bold; margin-top: 1mm; }
  .small { font-size: 8.5pt; }
  hr { border: 0; border-top: 1px dashed #000; margin: 1.5mm 0; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 0; vertical-align: top; }
  .r { text-align: right; white-space: nowrap; }
  .b { font-weight: bold; }
  .total td { font-size: 12pt; font-weight: bold; }
  .item-name { padding-top: .5mm; }
  .item-qty { padding-left: 3mm; }
  .note { word-break: break-word; }
  .void { border: 2px solid #000; text-align: center; font-size: 14pt; font-weight: bold; margin: 1.5mm 0; padding: .5mm; }
`;

function page(settings, title, sub, body) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>
    <div class="c shop">${esc(settings.shop_name)}</div>
    ${settings.address ? `<div class="c small">${esc(settings.address)}</div>` : ''}
    ${settings.phone ? `<div class="c small">โทร ${esc(settings.phone)}</div>` : ''}
    <div class="c title">${esc(title)}</div>
    <div class="c small">${sub}</div>
    <hr>
    ${body}
    ${settings.footer ? `<div class="c small">${esc(settings.footer)}</div>` : ''}
  </body></html>`;
}

/** ใบเสร็จขายให้ลูกค้า */
function buildReceipt(sale, settings, { reprint = false } = {}) {
  const items = sale.items
    .map(
      (it) => `
      <tr><td colspan="2" class="item-name">${esc([it.name, it.size && `เบอร์ ${it.size}`].filter(Boolean).join(' '))}</td></tr>
      <tr><td class="item-qty">${it.qty} x ${money(it.price)}</td><td class="r">${money(it.subtotal)}</td></tr>`
    )
    .join('');
  const count = sale.items.reduce((s, it) => s + it.qty, 0);
  const discount = Number(sale.discount) || 0;
  const subtotalSum = sale.items.reduce((s, it) => s + Number(it.subtotal || 0), 0);
  const pay =
    sale.payment === 'CASH'
      ? row('เงินสด', money(sale.paid)) + row('เงินทอน', money(sale.change))
      : row('ชำระโดย', 'โอนเงิน');

  const body = `
    ${sale.status === 'VOID' ? `<div class="void">ยกเลิกแล้ว</div>` : ''}
    <table>${items}</table>
    <hr>
    <table>
      ${discount > 0 ? row('ยอดสินค้า', money(subtotalSum)) + row('ส่วนลด', `-${money(discount)}`) : ''}
      ${row(`รวม ${count} ชิ้น`, money(sale.total), 'total')}
      ${pay}
    </table>
    ${sale.note ? `<div class="note small">หมายเหตุ: ${esc(sale.note)}</div>` : ''}
    ${sale.status === 'VOID' && sale.void_reason ? `<div class="note small">เหตุผลที่ยกเลิก: ${esc(sale.void_reason)}</div>` : ''}
    <hr>`;
  return page(
    settings,
    `ใบเสร็จรับเงิน${reprint ? ' (สำเนา)' : ''}`,
    `#${esc(sale.receipt_no)} &nbsp; ${esc(fmtDate(sale.created_at))}${sale.staff ? `<br>พนักงาน: ${esc(sale.staff)}` : ''}`,
    body
  );
}

/** ใบรับเข้า / เบิกใช้ในร้าน / ปรับยอด */
function buildSlip(m, settings, { reprint = false } = {}) {
  const sign = m.qty > 0 ? '+' : '';
  const product = [m.name, m.size && `เบอร์ ${m.size}`].filter(Boolean).join(' ');
  const rows = [
    row(m.type === 'ADJUST' ? 'ปรับ' : 'จำนวน', `${sign}${m.qty} ${m.unit}`),
    row('คงเหลือ', `${m.balance_after} ${m.unit}`),
    m.person && row(m.type === 'IN' ? 'ผู้รับ' : m.type === 'OUT' ? 'ผู้เบิก' : 'ผู้นับ', m.person),
  ]
    .filter(Boolean)
    .join('');
  const body = `
    <div class="b">${esc(product)}</div>
    <table>${rows}</table>
    ${m.note ? `<div class="note small">หมายเหตุ: ${esc(m.note)}</div>` : ''}
    <hr>`;
  return page(
    { ...settings, footer: '' },
    `${TITLE[m.type]}${reprint ? ' (สำเนา)' : ''}`,
    `#${esc(m.doc_no)} &nbsp; ${esc(fmtDate(m.created_at))}`,
    body
  );
}

/** ใบสรุปยอดขายประจำวัน (ปิดกะ / ปิดร้าน) */
function buildDailySummary(report, settings) {
  const { from, to, summary, items, printed_at } = report;
  const period = from === to ? fmtDay(from) : `${fmtDay(from)} - ${fmtDay(to)}`;
  const itemRows = (items || [])
    .map(
      (it) => `
      <tr><td colspan="2" class="item-name">${esc([it.name, it.size && `เบอร์ ${it.size}`].filter(Boolean).join(' '))}</td></tr>
      <tr><td class="item-qty">${it.qty} ${esc(it.unit || '')}</td><td class="r">${money(it.subtotal)}</td></tr>`
    )
    .join('');
  const body = `
    <table>
      ${row('จำนวนบิล', `${summary.bills || 0} บิล`)}
      ${row('เงินสด', money(summary.cash || 0))}
      ${row('โอนเงิน', money(summary.transfer || 0))}
      ${Number(summary.discount) > 0 ? row('ส่วนลดรวม', `-${money(summary.discount)}`) : ''}
      ${row('ยอดขายรวม', money(summary.total || 0), 'total')}
      ${Number(summary.voided) > 0 ? row('บิลยกเลิก', `${summary.voided} บิล`) : ''}
    </table>
    ${itemRows ? `<hr><div class="b small">สรุปรายการขาย</div><table>${itemRows}</table>` : ''}
    <hr>`;
  return page(
    { ...settings, footer: '' },
    'สรุปยอดขาย',
    `วันที่ ${esc(period)}<br>พิมพ์เมื่อ ${esc(fmtDate(printed_at))}`,
    body
  );
}

module.exports = { buildReceipt, buildSlip, buildDailySummary };
