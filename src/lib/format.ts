import type { Product } from '@/types';

export const SIZE_ORDER = [
  '00', '0', '0+4', 'AA', 'A', '2A', 'B', '2B', 'C', 'C+8',
  'CD', 'D', 'D+11', 'E', 'F', 'G', 'H', 'I',
];

export const PLAN_TH: Record<string, string> = {
  TRIAL: 'ทดลองใช้',
  MONTHLY: 'รายเดือน',
  YEARLY: 'รายปี',
  LIFETIME: 'ถาวร',
  SUSPENDED: 'ถูกระงับ',
};

export const MOVE_TYPE_TH: Record<string, string> = {
  IN: 'รับเข้า',
  OUT: 'เบิกใช้ในร้าน',
  ADJUST: 'ปรับยอด',
  SALE: 'ขาย',
  VOID: 'ยกเลิกบิล',
};

export const money = (n: number | string | null | undefined): string =>
  Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const int = (n: number | string | null | undefined): string =>
  Number(n || 0).toLocaleString('th-TH');

export const todayStr = (): string =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });

/** เวลาท้องถิ่นของเครื่อง รูปแบบเดียวกับที่เก็บในฐานข้อมูล */
export const nowStr = (): string => new Date().toLocaleString('sv-SE');

const LONG_SHIFT_MS = 16 * 3600_000;
const ms = (s: string): number => Date.parse(`${s.replace(' ', 'T')}Z`);

export const LONG_SHIFT_TEXT = 'เปิดนานเกิน 16 ชม. อาจลืมสรุปยอด';

export const isLongShift = (openedAt: string, now: string): boolean =>
  ms(now) - ms(openedAt) > LONG_SHIFT_MS;

export const r2 = (n: number): number => Math.round(n * 100) / 100;

const sizeRank = (s: string): number => {
  const i = SIZE_ORDER.indexOf(String(s).toUpperCase());
  return i < 0 ? 999 : i;
};

export const sortProducts = (a: Product, b: Product): number =>
  a.sort_order - b.sort_order ||
  a.name.localeCompare(b.name, 'th') ||
  sizeRank(a.size) - sizeRank(b.size) ||
  String(a.size).localeCompare(String(b.size), 'th', { numeric: true });
