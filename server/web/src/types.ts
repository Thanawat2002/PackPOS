export type PlanType = 'TRIAL' | 'MONTHLY' | 'YEARLY' | 'LIFETIME' | 'SUSPENDED';

export type UserRole = 'admin' | 'shop';

export interface ShopBrief {
  id: string;
  code: string;
  name: string;
}

export interface MeResponse {
  ok: true;
  username: string;
  role: UserRole;
  shop_id: string | null;
  shop: ShopBrief | null;
  shops: ShopBrief[];
}

export type PageId = 'overview' | 'stock' | 'sales' | 'profit' | 'shifts' | 'hours' | 'staff' | 'shops';

export type RangeId = 'today' | 'yesterday' | '7' | '30' | 'month';

export type BadgeVariant = 'ok' | 'warn' | 'void' | 'off';

export interface Shop {
  id: string;
  code: string;
  name: string;
  plan?: PlanType;
  expires_at?: string | null;
  max_devices?: number;
  device_count?: number;
  last_seen?: string | null;
}

export interface DailyRow {
  day: string;
  shop_id: string;
  bills: number;
  total: number;
  cash: number;
  transfer: number;
  voided: number;
}

export interface TopProduct {
  name: string;
  size: string;
  unit: string;
  qty: number;
  revenue: number;
}

export interface SummaryResponse {
  ok: true;
  shops: Shop[];
  daily: DailyRow[];
  top: TopProduct[];
  chart_from: string;
}

export interface Product {
  id: string;
  shop_id?: string;
  name: string;
  size: string;
  unit: string;
  price: number;
  sort_order: number;
  min_qty: number;
  active: number;
}

export interface ProductCost {
  product_id: string;
  effective_from: string;
  cost: number;
  edited_by: string;
}

export interface CostsResponse {
  ok: true;
  products: Product[];
  costs: ProductCost[]; // ใหม่สุดก่อน
}

export interface ProfitDay {
  day: string;
  shop_id: string;
  revenue: number; // เฉพาะสินค้าที่มีต้นทุน
  cost: number;
  missing_revenue: number;
  estimated: boolean;
}

export interface ProfitProduct {
  shop_id: string;
  product_id: string;
  name: string;
  size: string;
  unit: string;
  qty: number;
  revenue: number;
  cost: number;
  missing: boolean;
  estimated: boolean;
}

export interface ProfitResponse {
  ok: true;
  daily: ProfitDay[];
  products: ProfitProduct[];
}

export interface StockRow {
  shop_id: string;
  product_id: string;
  qty: number;
}

export interface StockResponse {
  ok: true;
  products: Product[];
  stock: StockRow[];
}

export interface Sale {
  id: string;
  shop_id: string;
  receipt_no: string;
  total: number;
  discount: number;
  note: string | null;
  paid: number;
  change: number;
  payment: 'CASH' | 'TRANSFER' | 'MIXED' | string;
  cash_amount?: number;
  transfer_amount?: number;
  status: 'PAID' | 'VOID' | string;
  void_reason: string | null;
  voided_at: string | null;
  staff: string | null;
  created_at: string;
}

export interface SaleItem {
  name: string;
  size: string;
  unit: string;
  price: number;
  qty: number;
  subtotal: number;
}

export interface Shift {
  id: string;
  shop_id: string;
  shop_code?: string;
  shop_name?: string;
  device_no: number;
  staff: string;
  status: 'OPEN' | 'CLOSED' | string;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number;
  cash_sales: number;
  transfer_sales: number;
  total_sales: number;
  discount_total: number;
  bill_count: number;
  void_count: number;
  expected_cash: number;
  actual_cash: number | null;
  actual_transfer: number | null;
  cash_diff: number | null;
  note: string;
  updated_at: string;
  stock_in_count?: number;
  stock_in_qty?: number;
  stock_out_count?: number;
  stock_out_qty?: number;
  round_id: string;
  round_started_at: string;
  round_day: string;
}

export interface HoursShift {
  id: string;
  staff: string;
  shop_id: string;
  shop_code?: string;
  shop_name?: string;
  device_no: number;
  day: string;
  state: 'ok' | 'open' | 'review';
  seconds: number;
  opened_at: string;
  closed_at: string | null;
  raw_opened_at: string;
  raw_closed_at: string | null;
  edit: { reason: string; edited_by: string; edited_at: string } | null;
  bills?: number;
  last_bill_at?: string | null;
}

export interface StaffHours {
  staff: string;
  seconds: number;
  days: number;
  review: number;
  open: number;
  shifts: HoursShift[];
}

export interface ShiftMovement {
  id: string;
  doc_no: string;
  type: 'IN' | 'OUT' | 'ADJUST' | string;
  qty: number;
  balance_after: number;
  person: string;
  note: string;
  created_at: string;
  name: string;
  size: string;
  unit: string;
}

export interface BranchAccount {
  username: string;
  display_name?: string;
  shop_code: string;
  shop_name: string;
  shops?: ShopBrief[];
  allow_branch_switch?: boolean;
  device_count?: number;
  created_at: string;
  locked_until?: string | null;
}

export interface AccountDevice {
  id: string;
  shop_id: string;
  shop_code: string;
  shop_name: string;
  device_no: number;
  created_by: string;
  account_type: 'owner' | 'staff';
  device_name: string;
  platform: string;
  app_version: string;
  last_seen: string | null;
  created_at: string;
}

export interface LicenseKey {
  code: string;
  plan: PlanType;
  days: number | null;
  note: string | null;
  created_at: string;
  used_shop_id?: string | null;
  shop_code?: string | null;
}

export type ApiFn = <T = Record<string, unknown>>(path: string, opts?: RequestInit) => Promise<T>;
