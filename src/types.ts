export type DesktopPage = 'pos' | 'stock' | 'products' | 'categories' | 'history' | 'settings';

export type VatMode = 'NONE' | 'INCLUDED' | 'EXCLUDED';

export interface Product {
  id: string;
  name: string;
  size: string;
  unit: string;
  price: number;
  sort_order: number;
  min_qty: number;
  active: number;
  stock_qty: number;
  barcode: string;
  category: string;
  has_image: boolean;
  /** เติมโดย `api.listProducts` */
  image?: string;
  updated_at: string;
}

/** ช่องที่ไม่ส่งจะคงค่าเดิม */
export interface ProductPatch {
  id: string;
  price?: number;
  unit?: string;
  min_qty?: number;
  category?: string;
  active?: boolean;
}

export interface SaveProductInput {
  id?: string;
  name: string;
  size?: string;
  unit?: string;
  price?: number;
  min_qty?: number;
  sort_order?: number;
  barcode?: string;
  category?: string;
  image?: string;
}

export interface Movement {
  id: string;
  shop_id: string;
  doc_no: string;
  type: 'IN' | 'OUT' | 'ADJUST' | 'SALE' | 'VOID';
  product_id: string;
  qty: number;
  balance_after: number;
  person: string;
  note: string;
  sale_id: string | null;
  created_at: string;
  name: string;
  size: string;
  unit: string;
  can_reverse: boolean;
}

export interface SaleItem {
  id: string;
  shop_id: string;
  sale_id: string;
  product_id: string;
  name: string;
  size: string;
  unit: string;
  price: number;
  qty: number;
  subtotal: number;
  created_at: string;
}

export interface Sale {
  id: string;
  shop_id: string;
  receipt_no: string;
  total: number;
  discount: number;
  note: string;
  paid: number;
  change: number;
  payment: 'CASH' | 'TRANSFER' | 'MIXED';
  cash_amount?: number;
  transfer_amount?: number;
  status: 'PAID' | 'VOID';
  void_reason: string;
  voided_at: string | null;
  staff: string;
  created_at: string;
  updated_at: string;
  items?: SaleItem[];
  items_text?: string | null;
}

export interface SalesSummary {
  bills: number;
  total: number;
  discount: number;
  cash: number;
  transfer: number;
  voided: number;
}

export interface SalesItemSummaryRow {
  name: string;
  size: string;
  unit: string;
  qty: number;
  subtotal: number;
}

/** กะที่เลือกดูได้ในหน้าประวัติบิล (id ว่าง = บิลที่ไม่มีกะของวันนั้น) */
export interface HistoryShift {
  id: string;
  staff: string;
  device_no: number;
  opened_at: string;
  closed_at: string | null;
  bills: number;
}

export interface HistoryDay {
  day: string;
  shifts: HistoryShift[];
}

export interface SalesFilter {
  shift_id?: string;
  from?: string;
  to?: string;
  status?: string;
  q?: string;
}

export interface DailyReportData {
  summary: SalesSummary;
  items: SalesItemSummaryRow[];
  printed_at: string;
}

export interface ShopInfo {
  id: string;
  code: string;
  name: string;
}

export interface Shift {
  id: string;
  shop_id: string;
  device_no: number;
  staff: string;
  status: 'OPEN' | 'CLOSED';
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
}

export interface LicenseStatus {
  loaded: boolean;
  state: 'active' | 'expiring' | 'grace' | 'expired' | 'suspended' | 'clock_tampered';
  plan: string;
  expires_at: string | null;
  max_devices: number;
  days_left: number | null;
  grace_left: number | null;
  read_only: boolean;
}

export interface SyncStatus {
  state: 'off' | 'syncing' | 'ok' | 'offline' | 'error';
  pending: number;
  last_sync: string;
  error: string;
  username: string;
  names?: Record<string, string>;
  account_role: string;
  auth_required: boolean;
  shop: ShopInfo | null;
  license: LicenseStatus;
  changed: boolean;
}

export interface AutoBackupStatus {
  dir: string;
  latest: string | null;
  count: number;
  error: string;
}

export interface SyncConfigView {
  device_no: string;
  shop_code: string;
  shop_label: string;
  username: string;
  connected: boolean;
}

export interface SettingsMap {
  shop_name: string;
  address: string;
  phone: string;
  tax_id: string;
  vat_mode: VatMode;
  footer: string;
  logo: string;
  qr_image: string;
  qr_label: string;
  promptpay_id: string;
  show_qr: string;
  printer: string;
  paper_width: '58' | '80';
  auto_print: string;
  [key: string]: string;
}
