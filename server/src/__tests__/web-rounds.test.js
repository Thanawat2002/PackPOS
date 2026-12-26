import { describe, expect, test } from 'bun:test';
import { groupRounds, isLongShift, isSwapped, spansOverDay } from '../../web/src/lib/rounds';

const R = { round_id: 'sh1', round_started_at: '2026-12-25 22:55:53', round_day: '2026-12-25' };
const sh1 = {
  ...R, id: 'sh1', staff: 'staffa', status: 'CLOSED', opened_at: '2026-12-25 22:55:53', closed_at: '2026-12-26 01:44:35',
  cash_sales: 2476, transfer_sales: 1096, total_sales: 3572, bill_count: 50, void_count: 0,
  actual_cash: null, cash_diff: null, actual_transfer: null, note: 'เงินโอน1120 เงินสด2452',
};
const sh2 = {
  ...R, id: 'sh2', staff: 'staffa', status: 'CLOSED', opened_at: '2026-12-26 01:49:25', closed_at: '2026-12-26 08:18:29',
  cash_sales: 395, transfer_sales: 130, total_sales: 525, bill_count: 15, void_count: 0,
  actual_cash: 325, cash_diff: -70, actual_transfer: null, note: 'เงินโอน200',
};

describe('groupRounds', () => {
  test('รวมยอดทั้งรอบ และไม่คำนวณส่วนต่างเมื่อกรอกไม่ครบ', () => {
    const [r, ...rest] = groupRounds([sh2, sh1]);
    expect(rest).toEqual([]);
    expect(r).toMatchObject({
      id: 'sh1', day: '2026-12-25', staff: 'staffa', started_at: sh1.opened_at, ended_at: sh2.closed_at,
      total: 4097, cash: 2871, transfer: 1226, bills: 65, missingCash: 1, missingTransfer: 2, cashDiff: null, transferDiff: null,
    });
    expect(r.shifts.map((s) => s.id)).toEqual(['sh1', 'sh2']);
  });

  test('กรอกครบ ได้ส่วนต่างรวม และเห็นว่าเลือกวิธีจ่ายสลับกัน', () => {
    const [r] = groupRounds([
      { ...sh1, actual_cash: 2452, cash_diff: -24, actual_transfer: 1120 },
      { ...sh2, actual_transfer: 200 },
    ]);
    expect(r).toMatchObject({ missingCash: 0, missingTransfer: 0, countedCash: 2777, countedTransfer: 1320, cashDiff: -94, transferDiff: 94 });
    expect(isSwapped(r.cashDiff, r.transferDiff)).toBe(true);
    expect(isSwapped(0, 0)).toBe(false);
    expect(isSwapped(-94, null)).toBe(false);
    expect(isSwapped(-94, 90)).toBe(false);
  });

  test('กะที่ยังเปิดอยู่นับเป็นยังไม่กรอก และรอบยังไม่จบ', () => {
    const [r] = groupRounds([{ ...sh2, status: 'OPEN', closed_at: null, actual_cash: null, cash_diff: null }, sh1]);
    expect(r).toMatchObject({ ended_at: null, missingCash: 2, cashDiff: null });
  });

  test('กะว่างที่ระบบเปิดและปิดเองไม่นับว่ากรอกไม่ครบ', () => {
    const empty = {
      ...sh2, id: 'sh9', opened_at: '2026-12-26 08:19:00', closed_at: '2026-12-26 08:30:00', cash_sales: 0, transfer_sales: 0,
      total_sales: 0, bill_count: 0, actual_cash: null, cash_diff: null, actual_transfer: null,
    };
    expect(groupRounds([{ ...sh2, actual_transfer: 200 }, empty])[0]).toMatchObject({ missingCash: 0, missingTransfer: 0, cashDiff: -70, transferDiff: 70 });
  });

  test('กะว่างที่ไม่ได้กรอกไม่ขึ้นว่าตรงยอด', () => {
    const empty = { ...sh2, cash_sales: 0, transfer_sales: 0, total_sales: 0, bill_count: 0, actual_cash: null, cash_diff: null, actual_transfer: null };
    expect(groupRounds([empty])[0]).toMatchObject({ missingCash: 0, missingTransfer: 0, cashDiff: null, transferDiff: null });
  });

  test('รอบที่ยาวเกิน 24 ชม. มีบิลที่นับเป็นวันอื่นได้', () => {
    const [closed] = groupRounds([sh1, sh2]);
    expect(spansOverDay(closed, '2027-01-01 00:00:00')).toBe(false);
    const [open] = groupRounds([{ ...sh1, status: 'OPEN', closed_at: null }]);
    expect(spansOverDay(open, '2026-12-26 22:55:53')).toBe(false);
    expect(spansOverDay(open, '2026-12-26 22:55:54')).toBe(true);
  });

  test('คงลำดับรอบตามที่ server ส่งมา', () => {
    const other = { ...sh2, id: 'sh3', round_id: 'sh3', round_started_at: '2026-12-26 08:19:14' };
    expect(groupRounds([other, sh2, sh1]).map((r) => r.id)).toEqual(['sh3', 'sh1']);
  });
});

test('เตือนกะที่เปิดเกิน 16 ชม.', () => {
  expect(isLongShift('2026-12-25 10:00:00', '2026-12-26 02:00:00')).toBe(false);
  expect(isLongShift('2026-12-25 10:00:00', '2026-12-26 02:00:01')).toBe(true);
});
