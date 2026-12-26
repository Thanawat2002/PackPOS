import type { BadgeVariant, PlanType, Product, RangeId, Shop } from '@/types';

export const SIZE_ORDER = [
  '00', '0', '0+4', 'AA', 'A', '2A', 'B', '2B', 'C', 'C+8',
  'CD', 'D', 'D+11', 'E', 'F', 'G', 'H', 'I',
];

export const PLAN_TH: Record<PlanType, string> = {
  TRIAL: 'ทดลองใช้',
  MONTHLY: 'รายเดือน',
  YEARLY: 'รายปี',
  LIFETIME: 'ถาวร',
  SUSPENDED: 'ถูกระงับ',
};

export const money = (n: number | string | null | undefined): string =>
  Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const int = (n: number | string | null | undefined): string =>
  Number(n || 0).toLocaleString('th-TH');

export const bkkDay = (d: Date = new Date()): string =>
  d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });

export const bkkNow = (): string => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Bangkok' });

export const ROUND_DAY_HINT =
  'นับยอดตามวันที่เริ่มรอบทำงาน บิลหลังเที่ยงคืนของรอบเดิมอยู่ในวันก่อนหน้า';

export const addDays = (day: string, n: number): string => {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export const thDay = (day: string): string =>
  new Date(day + 'T00:00:00Z').toLocaleDateString('th-TH', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

export const RANGES: { id: RangeId; label: string }[] = [
  { id: 'today', label: 'วันนี้' },
  { id: 'yesterday', label: 'เมื่อวาน' },
  { id: '7', label: '7 วัน' },
  { id: '30', label: '30 วัน' },
  { id: 'month', label: 'เดือนนี้' },
];

export function rangeDays(r: RangeId): [string, string] {
  const today = bkkDay();
  if (r === 'yesterday') {
    const y = addDays(today, -1);
    return [y, y];
  }
  if (r === '7') return [addDays(today, -6), today];
  if (r === '30') return [addDays(today, -29), today];
  if (r === 'month') return [today.slice(0, 8) + '01', today];
  return [today, today];
}

export function relTimeInfo(iso?: string | null): {
  text: string;
  variant: BadgeVariant;
  title: string;
} {
  if (!iso) return { text: 'ยังไม่เคยเชื่อมต่อ', variant: 'off', title: '' };
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  const text =
    mins < 1
      ? 'เมื่อสักครู่'
      : mins < 60
      ? `${mins} นาทีที่แล้ว`
      : mins < 1440
      ? `${Math.floor(mins / 60)} ชม.ที่แล้ว`
      : `${Math.floor(mins / 1440)} วันที่แล้ว`;
  const variant: BadgeVariant = mins < 10 ? 'ok' : mins < 1440 ? 'warn' : 'off';
  return { text, variant, title: new Date(iso).toLocaleString('th-TH') };
}

export function licTagInfo(s: Shop): { text: string; variant: BadgeVariant } {
  const plan: PlanType = s.plan || 'LIFETIME';
  const label = PLAN_TH[plan] || plan;
  if (plan === 'SUSPENDED') return { text: label, variant: 'void' };
  if (plan === 'LIFETIME') return { text: label, variant: 'ok' };
  const exp = s.expires_at ? Date.parse(s.expires_at) : 0;
  const expired = Boolean(exp && exp < Date.now());
  const soon = Boolean(exp && !expired && exp - Date.now() <= 7 * 86400000);
  return {
    text: `${label}${expired ? ' (หมดอายุ)' : ''}`,
    variant: expired ? 'void' : soon ? 'warn' : 'ok',
  };
}

export function fmtExp(s: Shop): { text: string; muted: boolean } {
  if ((s.plan || 'LIFETIME') === 'LIFETIME') return { text: 'ไม่จำกัด', muted: true };
  if (s.plan === 'SUSPENDED' || !s.expires_at) return { text: '-', muted: true };
  return {
    text: new Date(s.expires_at).toLocaleDateString('th-TH', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }),
    muted: false,
  };
}

const sizeRank = (s: string): number => {
  const i = SIZE_ORDER.indexOf(String(s).toUpperCase());
  return i < 0 ? 999 : i;
};

export const byProduct = (a: Product, b: Product): number =>
  a.sort_order - b.sort_order ||
  a.name.localeCompare(b.name, 'th') ||
  sizeRank(a.size) - sizeRank(b.size) ||
  String(a.size).localeCompare(String(b.size), 'th', { numeric: true });
