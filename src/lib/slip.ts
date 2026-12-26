import { r2 } from '@/lib/format';
import { nameOf } from '@/lib/names';
import type { DailyReportData, Movement, Sale, SettingsMap, Shift } from '@/types';

const TITLE: Record<string, string> = {
  IN: 'ใบรับเข้า',
  OUT: 'ใบเบิกใช้ในร้าน',
  ADJUST: 'ใบปรับยอด',
};

const esc = (s: unknown) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c)
  );

const money = (n: number) =>
  Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtDate(s?: string | null) {
  const [d, t] = String(s || '').split(' ');
  const [y, m, day] = (d || '').split('-');
  return `${day || ''}/${m || ''}/${y || ''} ${(t || '').slice(0, 5)}`.trim();
}

function fmtDay(d?: string | null) {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return `${day}/${m}/${y}`;
}

const row = (label: string, value: string, cls = '') =>
  `<tr class="${cls}"><td>${esc(label)}</td><td class="r">${esc(value)}</td></tr>`;

function buildStyle(is80: boolean) {
  const paperMm = is80 ? 80 : 58;
  const bodyMm = is80 ? 72 : 48;
  const fontSize = is80 ? '11pt' : '10pt';
  return `
    @page { size: ${paperMm}mm auto; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body { width: ${bodyMm}mm; margin: 0 auto; padding: 1.5mm 0 6mm;
      font-family: 'IBM Plex Sans Thai', Tahoma, "Leelawadee UI", sans-serif;
      font-size: ${fontSize}; line-height: 1.38; color: #000;
      font-variant-numeric: tabular-nums; }
    .c { text-align: center; }
    .logo { display: block; max-width: ${is80 ? '44mm' : '34mm'}; max-height: 18mm; object-fit: contain; margin: 0 auto 1.5mm; }
    .shop { font-size: ${is80 ? '14pt' : '12.5pt'}; font-weight: bold; }
    .title { font-size: ${is80 ? '12pt' : '11pt'}; font-weight: bold; margin: 1.5mm 0 1mm; }
    .small { font-size: 8.5pt; }
    hr { border: 0; border-top: 1px dashed #000; margin: 1.6mm 0; }
    table { width: 100%; border-collapse: collapse; }
    td, th { padding: 0.3mm 0; vertical-align: top; }
    th { font-size: 8.5pt; font-weight: bold; text-align: left; border-bottom: 1px solid #000; padding-bottom: 0.8mm; }
    .r { text-align: right; white-space: nowrap; }
    .b { font-weight: bold; }
    .meta td { font-size: 8.5pt; padding: 0.15mm 0; }
    .total td { font-size: ${is80 ? '13pt' : '12pt'}; font-weight: bold; padding: 1mm 0; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; }
    .item-name { padding-top: 0.9mm; }
    .item-qty { padding-left: 2.5mm; font-size: 9pt; }
    .note { word-break: break-word; margin-top: 1mm; }
    .qr-wrap { text-align: center; margin-top: 2mm; }
    .qr { display: block; width: ${is80 ? '34mm' : '26mm'}; height: ${is80 ? '34mm' : '26mm'}; object-fit: contain; margin: 0 auto 0.8mm; }
    .footer { margin-top: 2mm; }
    .void { border: 2px solid #000; text-align: center; font-size: 13pt; font-weight: bold; margin: 1.5mm 0; padding: 0.6mm; }
  `;
}

function page(settings: SettingsMap, title: string, metaRows: (string | false | null | undefined)[], body: string) {
  const is80 = settings.paper_width === '80';
  const hasLogo =
    typeof settings.logo === 'string' &&
    /^data:image\/(png|jpeg|webp);base64,/.test(settings.logo);
  const metaHtml = metaRows.filter(Boolean).length
    ? `<table class="meta">${metaRows.filter(Boolean).join('')}</table>`
    : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${buildStyle(is80)}</style></head><body>
    ${hasLogo ? `<img class="logo" src="${settings.logo}" alt="">` : ''}
    <div class="c shop">${esc(settings.shop_name)}</div>
    ${settings.address ? `<div class="c small">${esc(settings.address)}</div>` : ''}
    ${settings.phone ? `<div class="c small">โทร ${esc(settings.phone)}</div>` : ''}
    ${settings.tax_id ? `<div class="c small">เลขประจำตัวผู้เสียภาษี ${esc(settings.tax_id)}</div>` : ''}
    <div class="c title">${esc(title)}</div>
    ${metaHtml}
    <hr>
    ${body}
    ${settings.footer ? `<div class="c small footer">${esc(settings.footer)}</div>` : ''}
  </body></html>`;
}

export function buildReceipt(sale: Sale, settings: SettingsMap, reprint = false) {
  const saleItems = sale.items || [];
  const items = saleItems
    .map((it) => {
      const unit = it.unit ? ` ${it.unit}` : '';
      return `
      <tr><td colspan="2" class="item-name">${esc([it.name, it.size && `เบอร์ ${it.size}`].filter(Boolean).join(' '))}</td></tr>
      <tr><td class="item-qty">${it.qty}${esc(unit)} × ${money(it.price)}</td><td class="r">${money(it.subtotal)}</td></tr>`;
    })
    .join('');
  const count = saleItems.reduce((s, it) => s + it.qty, 0);
  const discount = Number(sale.discount) || 0;
  const subtotalSum = Math.round(saleItems.reduce((s, it) => s + Number(it.subtotal || 0), 0) * 100) / 100;
  const afterDiscount = Math.round((subtotalSum - discount) * 100) / 100;
  const addedVat = Math.round((Number(sale.total) - afterDiscount) * 100) / 100;
  const isExcludedVat = addedVat > 0.005;
  const isIncludedVat = !isExcludedVat && settings.vat_mode === 'INCLUDED';
  const hasVat = isExcludedVat || isIncludedVat;
  const incVat = isIncludedVat ? Math.round(((Number(sale.total) * 7) / 107) * 100) / 100 : 0;
  const preVat = isIncludedVat ? Math.round((Number(sale.total) - incVat) * 100) / 100 : 0;
  const pay =
    sale.payment === 'MIXED'
      ? row('ชำระเงินสด', money(Number(sale.cash_amount) || 0)) +
        row('โอนเงิน', money(Number(sale.transfer_amount) || 0)) +
        (Number(sale.change) > 0 ? row('เงินทอน', money(sale.change), 'b') : '')
      : sale.payment === 'CASH'
        ? row('รับเงินสด', money(sale.paid)) + row('เงินทอน', money(sale.change), 'b')
        : row('ชำระโดย', 'โอนเงิน');

  const vatRows = isExcludedVat
    ? row('ยอดสินค้า', money(subtotalSum)) +
      (discount > 0 ? row('ส่วนลด', `-${money(discount)}`) : '') +
      row('ภาษีมูลค่าเพิ่ม 7%', money(addedVat))
    : isIncludedVat
    ? (discount > 0 ? row('ยอดสินค้า', money(subtotalSum)) + row('ส่วนลด', `-${money(discount)}`) : '') +
      row('มูลค่าก่อน VAT', money(preVat), 'small') +
      row('VAT 7% (รวมในราคา)', money(incVat), 'small')
    : discount > 0
    ? row('ยอดสินค้า', money(subtotalSum)) + row('ส่วนลด', `-${money(discount)}`)
    : '';

  const hasQr =
    typeof settings.qr_image === 'string' &&
    /^data:image\/(png|jpeg|webp);base64,/.test(settings.qr_image);
  const qrHtml = hasQr
    ? `<div class="qr-wrap"><img class="qr" src="${settings.qr_image}" alt="">${settings.qr_label ? `<div class="small">${esc(settings.qr_label)}</div>` : ''}</div>`
    : '';

  const body = `
    ${sale.status === 'VOID' ? '<div class="void">ยกเลิกแล้ว</div>' : ''}
    <table>
      <thead><tr><th>รายการ</th><th class="r">จำนวนเงิน</th></tr></thead>
      <tbody>${items}</tbody>
    </table>
    <hr>
    <table>
      ${vatRows}
      ${row(`รวมสุทธิ (${count} ชิ้น)`, money(sale.total), 'total')}
      ${pay}
    </table>
    ${isIncludedVat ? '<div class="c small" style="margin-top:0.8mm">VAT INCLUDED</div>' : ''}
    ${sale.note ? `<div class="note small">หมายเหตุ: ${esc(sale.note)}</div>` : ''}
    ${sale.status === 'VOID' && sale.void_reason ? `<div class="note small">เหตุผลที่ยกเลิก: ${esc(sale.void_reason)}</div>` : ''}
    <hr>
    ${qrHtml}`;
  const docTitle = hasVat ? 'ใบเสร็จรับเงิน/ใบกำกับภาษีอย่างย่อ' : 'ใบเสร็จรับเงิน';
  return page(
    settings,
    `${docTitle}${reprint ? ' (สำเนา)' : ''}`,
    [
      row('เลขที่', `#${sale.receipt_no}`),
      row('วันที่', fmtDate(sale.created_at)),
      sale.staff ? row('พนักงาน', nameOf(sale.staff)) : null,
    ],
    body
  );
}

export function buildSlip(m: Movement, settings: SettingsMap, reprint = false) {
  const sign = m.qty > 0 ? '+' : '';
  const product = [m.name, m.size && `เบอร์ ${m.size}`].filter(Boolean).join(' ');
  const rows = [
    row(m.type === 'ADJUST' ? 'ปรับ' : 'จำนวน', `${sign}${m.qty} ${m.unit}`),
    row('คงเหลือ', `${m.balance_after} ${m.unit}`, 'b'),
    m.person
      ? row(m.type === 'IN' ? 'ผู้รับ' : m.type === 'OUT' ? 'ผู้เบิก' : 'ผู้นับ', nameOf(m.person))
      : '',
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
    `${TITLE[m.type] || m.type}${reprint ? ' (สำเนา)' : ''}`,
    [row('เลขที่', `#${m.doc_no}`), row('วันที่', fmtDate(m.created_at))],
    body
  );
}

export function buildDailySummary(
  report: DailyReportData & { from?: string; to?: string },
  settings: SettingsMap
) {
  const { from, to, summary, items, rounds, printed_at } = report;
  const at = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}`;
  const roundRows = (rounds || [])
    .map((r) => {
      const time = r.started_at ? `${at(r.started_at)} - ${r.ended_at ? at(r.ended_at) : 'กำลังทำงาน'}` : '';
      return `
      <tr><td colspan="2" class="item-name">${esc(nameOf(r.staff) || 'บิลที่ไม่อยู่ในรอบ')}</td></tr>
      ${time ? `<tr><td colspan="2" class="small">${time}</td></tr>` : ''}
      <tr><td class="item-qty">${r.bills} บิล</td><td class="r">${money(r.total)}</td></tr>`;
    })
    .join('');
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
    ${roundRows ? `<hr><div class="b small">ยอดตามรอบทำงาน</div><table>${roundRows}</table>` : ''}
    ${itemRows ? `<hr><div class="b small">สรุปรายการขาย</div><table>${itemRows}</table>` : ''}
    <hr>`;
  return page(
    { ...settings, footer: '' },
    'สรุปยอดขาย',
    [row('ช่วงวันที่', period), row('พิมพ์เมื่อ', fmtDate(printed_at))],
    body
  );
}

export function buildShiftReport(shift: Shift, settings: SettingsMap) {
  const diffLabel = (diff: number) =>
    diff === 0
      ? 'ตรงยอด (0.00)'
      : `${diff > 0 ? '+' : ''}${money(diff)} (${diff > 0 ? 'เกิน' : 'ขาด'})`;
  const body = `
    <table>
      ${row('จำนวนบิล', `${shift.bill_count || 0} บิล`)}
      ${Number(shift.void_count) > 0 ? row('บิลยกเลิก', `${shift.void_count} บิล`) : ''}
      ${row('ยอดขายเงินสด', money(shift.cash_sales || 0))}
      ${row('ยอดขายโอนเงิน', money(shift.transfer_sales || 0))}
      ${Number(shift.discount_total) > 0 ? row('ส่วนลดรวม', `-${money(shift.discount_total)}`) : ''}
      ${row('ยอดขายรวม', money(shift.total_sales || 0), 'total')}
    </table>
    <hr>
    <div class="b small">สรุปเงินสดในลิ้นชัก</div>
    <table>
      ${row('เงินทอนตั้งต้น', money(shift.opening_cash || 0))}
      ${row('ยอดขายเงินสด', money(shift.cash_sales || 0))}
      ${row('เงินสดที่ควรมี', money(shift.expected_cash || 0), 'b')}
      ${shift.actual_cash != null ? row('เงินสดนับได้จริง', money(shift.actual_cash), 'b') : ''}
      ${shift.cash_diff != null ? row('ส่วนต่างเงินสด', diffLabel(shift.cash_diff), 'b') : ''}
    </table>
    ${
      shift.actual_transfer != null
        ? `<hr><div class="b small">สรุปเงินโอน</div><table>
      ${row('ยอดขายโอนเงิน', money(shift.transfer_sales || 0))}
      ${row('เงินโอนตรวจได้จริง', money(shift.actual_transfer), 'b')}
      ${row('ส่วนต่างเงินโอน', diffLabel(r2(shift.actual_transfer - shift.transfer_sales)), 'b')}
    </table>`
        : ''
    }
    ${shift.note ? `<div class="note small">หมายเหตุ: ${esc(shift.note)}</div>` : ''}
    <hr>`;
  return page(
    { ...settings, footer: '' },
    'ใบสรุปปิดกะ',
    [
      row('พนักงาน', nameOf(shift.staff) || '-'),
      row('เครื่องที่', `#${shift.device_no || 1}`),
      row('เปิดกะ', fmtDate(shift.opened_at)),
      shift.closed_at ? row('ปิดกะ', fmtDate(shift.closed_at)) : '',
    ].filter(Boolean),
    body
  );
}
