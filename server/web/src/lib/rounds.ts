import type { Shift } from '@/types';

export interface Round {
  id: string;
  day: string;
  staff: string;
  started_at: string;
  ended_at: string | null;
  shifts: Shift[];
  total: number;
  cash: number;
  transfer: number;
  bills: number;
  voids: number;
  /** จำนวนกะที่ยังไม่ได้กรอก ถ้ามากกว่า 0 หรือไม่มีกะไหนกรอกเลย ส่วนต่างรวมเป็น null */
  missingCash: number;
  missingTransfer: number;
  countedCash: number;
  countedTransfer: number;
  cashDiff: number | null;
  transferDiff: number | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const sum = (list: Shift[], pick: (s: Shift) => number | null | undefined) =>
  r2(list.reduce((n, s) => n + (Number(pick(s)) || 0), 0));

// แอปเปิดกะให้เองหลัง sync จึงมีกะว่างที่ไม่มีเงินให้นับ
const isEmpty = (s: Shift) => !s.bill_count && !s.void_count && !s.total_sales;
const notCounted = (s: Shift, counted: number | null | undefined) =>
  s.status === 'OPEN' || (counted == null && !isEmpty(s));

/** รวมกะที่ server จัดเป็นรอบเดียวกัน โดยคงลำดับรอบตามที่ได้รับ */
export function groupRounds(shifts: Shift[]): Round[] {
  const groups = new Map<string, Shift[]>();
  for (const s of shifts) groups.set(s.round_id, [...(groups.get(s.round_id) || []), s]);
  return [...groups.values()].map((group) => {
    const list = group.sort((a, b) => (a.opened_at < b.opened_at ? -1 : 1));
    const last = list[list.length - 1];
    const transfer = sum(list, (s) => s.transfer_sales);
    const countedTransfer = sum(list, (s) => s.actual_transfer);
    const missingCash = list.filter((s) => notCounted(s, s.actual_cash)).length;
    const missingTransfer = list.filter((s) => notCounted(s, s.actual_transfer)).length;
    return {
      id: list[0].round_id,
      day: list[0].round_day,
      staff: last.staff,
      started_at: list[0].round_started_at,
      ended_at: last.closed_at,
      shifts: list,
      total: sum(list, (s) => s.total_sales),
      cash: sum(list, (s) => s.cash_sales),
      transfer,
      bills: sum(list, (s) => s.bill_count),
      voids: sum(list, (s) => s.void_count),
      missingCash,
      missingTransfer,
      countedCash: sum(list, (s) => s.actual_cash),
      countedTransfer,
      // cash_diff หักเงินทอนตั้งต้นของแต่ละกะแล้ว
      cashDiff: missingCash || list.every((s) => s.actual_cash == null) ? null : sum(list, (s) => s.cash_diff),
      transferDiff: missingTransfer || list.every((s) => s.actual_transfer == null) ? null : r2(countedTransfer - transfer),
    };
  });
}

/** เงินสดขาดเท่ากับเงินโอนเกิน (หรือกลับกัน) = เงินรวมครบ แต่น่าจะเลือกวิธีจ่ายผิดบางบิล */
export const isSwapped = (cashDiff: number | null, transferDiff: number | null): boolean =>
  Boolean(cashDiff && transferDiff) && r2((cashDiff || 0) + (transferDiff || 0)) === 0;

const LONG_SHIFT_MS = 16 * 3600_000;
const ms = (s: string) => Date.parse(`${s.replace(' ', 'T')}Z`);

/** เวลาทั้งสองเป็นเวลาท้องถิ่นของร้าน "YYYY-MM-DD HH:MM:SS" */
export const isLongShift = (openedAt: string, now: string): boolean =>
  ms(now) - ms(openedAt) > LONG_SHIFT_MS;

/** รอบที่ยาวเกิน 24 ชม. (ลืมสรุปยอด) บิลหลังจากนั้นถูกนับเป็นวันที่ของบิลเอง ยอดในแถวจึงไม่ใช่ของวันเดียว */
export const spansOverDay = (r: Round, now: string): boolean =>
  ms(r.ended_at || now) - ms(r.started_at) > 24 * 3600_000;
