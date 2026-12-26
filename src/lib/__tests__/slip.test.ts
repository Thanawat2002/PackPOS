import { describe, expect, test } from 'bun:test';
import { buildDailySummary, buildReceipt, buildShiftReport, buildSlip } from '@/lib/slip';
import type { Movement, Sale, SettingsMap, Shift } from '@/types';

const baseSettings: SettingsMap = {
  shop_name: 'ร้านตัวอย่าง',
  address: '123 ถ.สุขุมวิท',
  phone: '081-234-5678',
  tax_id: '',
  vat_mode: 'NONE',
  footer: 'ขอบคุณค่ะ',
  logo: '',
  qr_image: '',
  qr_label: '',
  promptpay_id: '',
  show_qr: '1',
  printer: '',
  paper_width: '58',
  auto_print: '1',
};

const baseSale: Sale = {
  id: 's1',
  shop_id: 'shop1',
  receipt_no: 'BP1-R-000001',
  total: 40,
  discount: 0,
  note: '',
  paid: 40,
  change: 0,
  payment: 'CASH',
  cash_amount: 40,
  transfer_amount: 0,
  status: 'PAID',
  void_reason: '',
  voided_at: null,
  staff: 'ep01',
  created_at: '2026-12-25 10:00:00',
  updated_at: '2026-12-25T03:00:00Z',
  items: [
    {
      id: 'i1',
      shop_id: 'shop1',
      sale_id: 's1',
      product_id: 'p1',
      name: 'Coke',
      size: '500 มล.',
      unit: 'ขวด',
      price: 20,
      qty: 2,
      subtotal: 40,
      created_at: '2026-12-25 10:00:00',
    },
  ],
};

describe('buildReceipt', () => {
  test('renders CASH receipt with paid and change', () => {
    const html = buildReceipt({ ...baseSale, paid: 50, change: 10 }, baseSettings);
    expect(html).toContain('ร้านตัวอย่าง');
    expect(html).toContain('#BP1-R-000001');
    expect(html).toContain('รับเงินสด');
    expect(html).toContain('50.00');
    expect(html).toContain('เงินทอน');
    expect(html).toContain('10.00');
  });

  test('renders MIXED receipt with both cash and transfer rows', () => {
    const html = buildReceipt(
      {
        ...baseSale,
        payment: 'MIXED',
        cash_amount: 20,
        transfer_amount: 20,
        paid: 40,
        change: 0,
      },
      baseSettings
    );
    expect(html).toContain('ชำระเงินสด');
    expect(html).toContain('โอนเงิน');
    expect(html).toContain('20.00');
  });

  test('renders VOID watermark and reason when voided', () => {
    const html = buildReceipt(
      { ...baseSale, status: 'VOID', void_reason: 'คีย์ผิด' },
      baseSettings
    );
    expect(html).toContain('ยกเลิกแล้ว');
    expect(html).toContain('คีย์ผิด');
  });

  test('renders 80mm paper CSS when paper_width is 80', () => {
    const html = buildReceipt(baseSale, { ...baseSettings, paper_width: '80' });
    expect(html).toContain('size: 80mm auto');
    expect(html).toContain('width: 72mm');
  });

  test('renders TRANSFER receipt and VAT INCLUDED / EXCLUDED rows', () => {
    const htmlTr = buildReceipt({ ...baseSale, payment: 'TRANSFER' }, baseSettings);
    expect(htmlTr).toContain('โอนเงิน');

    const htmlInc = buildReceipt(baseSale, { ...baseSettings, vat_mode: 'INCLUDED' });
    expect(htmlInc).toContain('ใบกำกับภาษีอย่างย่อ');
    expect(htmlInc).toContain('VAT INCLUDED');

    const htmlExc = buildReceipt(
      { ...baseSale, total: 42.8 },
      { ...baseSettings, vat_mode: 'EXCLUDED' }
    );
    expect(htmlExc).toContain('ภาษีมูลค่าเพิ่ม 7%');
    expect(htmlExc).toContain('2.80');
  });

  test('buildSlip, buildDailySummary, and buildShiftReport render expected details', () => {
    const mv: Movement = {
      id: 'm1',
      shop_id: 'shop1',
      doc_no: 'BP1-IN-000001',
      type: 'IN',
      product_id: 'p1',
      qty: 10,
      balance_after: 15,
      person: 'สมชาย',
      note: 'รับของรอบเช้า',
      sale_id: null,
      created_at: '2026-12-25 09:00:00',
      name: 'Coke',
      size: '500 มล.',
      unit: 'ขวด',
      can_reverse: true,
    };
    const slipHtml = buildSlip(mv, baseSettings);
    expect(slipHtml).toContain('ใบรับเข้า');
    expect(slipHtml).toContain('+10 ขวด');
    expect(slipHtml).toContain('15 ขวด');

    const dailyHtml = buildDailySummary(
      {
        from: '2026-12-25',
        to: '2026-12-25',
        summary: { bills: 5, total: 200, discount: 10, cash: 120, transfer: 80, voided: 1 },
        items: [{ name: 'Coke', size: '500 มล.', unit: 'ขวด', qty: 10, subtotal: 200 }],
        rounds: [
          { staff: 'staffa', device_no: 3, started_at: '2026-12-25 22:55:53', ended_at: '2026-12-26 08:18:29', bills: 65, total: 4097 },
          { staff: 'staffb', device_no: 3, started_at: '2026-12-26 08:19:14', ended_at: null, bills: 2, total: 160 },
          { staff: '', device_no: 0, started_at: '', ended_at: null, bills: 1, total: 35 },
        ],
        printed_at: '2026-12-25 20:00:00',
      },
      baseSettings
    );
    expect(dailyHtml).toContain('สรุปยอดขาย');
    expect(dailyHtml).toContain('staffa');
    expect(dailyHtml).toContain('25/12 22:55 - 26/12 08:18');
    expect(dailyHtml).toContain('4,097.00');
    expect(dailyHtml).toContain('26/12 08:19 - กำลังทำงาน');
    expect(dailyHtml).toContain('บิลที่ไม่อยู่ในรอบ');
    expect(dailyHtml).toContain('120.00');
    expect(dailyHtml).toContain('80.00');

    const shift: Shift = {
      id: 'sh1',
      shop_id: 'shop1',
      device_no: 1,
      staff: 'ep01',
      status: 'CLOSED',
      opened_at: '2026-12-25 08:00:00',
      closed_at: '2026-12-25 18:00:00',
      opening_cash: 500,
      cash_sales: 120,
      transfer_sales: 80,
      total_sales: 200,
      discount_total: 0,
      bill_count: 5,
      void_count: 0,
      expected_cash: 620,
      actual_cash: 620,
      actual_transfer: 70,
      cash_diff: 0,
      note: '',
      updated_at: '2026-12-25T11:00:00Z',
    };
    const shiftHtml = buildShiftReport(shift, baseSettings);
    expect(shiftHtml).toContain('ใบสรุปปิดกะ');
    expect(shiftHtml).toContain('ตรงยอด (0.00)');
    expect(shiftHtml).toContain('620.00');
    expect(shiftHtml).toContain('เงินโอนตรวจได้จริง');
    expect(shiftHtml).toContain('-10.00 (ขาด)');
    expect(buildShiftReport({ ...shift, actual_transfer: null }, baseSettings)).not.toContain('เงินโอนตรวจได้จริง');
  });
});
