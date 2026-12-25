import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { confirm, open, save } from '@tauri-apps/plugin-dialog';
import type {
  DailyReportData,
  LicenseStatus,
  Movement,
  Product,
  Sale,
  SalesSummary,
  SaveProductInput,
  SettingsMap,
  Shift,
  ShopInfo,
  SyncConfigView,
  SyncStatus,
} from '@/types';

export const api = {
  listProducts: (all = false) => invoke<Product[]>('list_products', { all }),
  saveProduct: (product: SaveProductInput) => invoke<string>('save_product', { product }),
  setProductActive: (id: string, active: boolean) =>
    invoke<void>('set_product_active', { id, active }),
  deleteProduct: (id: string) => invoke<void>('delete_product', { id }),

  addMovement: (movement: {
    type: 'IN' | 'OUT' | 'ADJUST';
    product_id: string;
    qty: number;
    person?: string;
    note?: string;
  }) => invoke<Movement>('add_movement', { movement }),
  deleteMovement: (id: string) => invoke<void>('delete_movement', { id }),
  listMovements: (filter?: { from?: string; to?: string; product_id?: string; type?: string }) =>
    invoke<Movement[]>('list_movements', { filter: filter || null }),

  createSale: (sale: {
    items: { product_id: string; qty: number }[];
    payment: 'CASH' | 'TRANSFER' | 'MIXED';
    paid: number;
    cash_amount?: number;
    transfer_amount?: number;
    discount: number;
    note: string;
    staff: string;
  }) => invoke<Sale>('create_sale', { sale }),
  listSales: (filter?: { from?: string; to?: string; status?: string; q?: string }) =>
    invoke<Sale[]>('list_sales', { filter: filter || null }),
  getSale: (id: string) => invoke<Sale | null>('get_sale', { id }),
  salesSummary: (filter?: { from?: string; to?: string; status?: string; q?: string }) =>
    invoke<SalesSummary>('sales_summary', { filter: filter || null }),
  dailyReport: (from?: string, to?: string) =>
    invoke<DailyReportData>('daily_report', { from: from || null, to: to || null }),
  voidSale: (id: string, reason: string) => invoke<Sale>('void_sale', { id, reason }),

  getSettings: () => invoke<SettingsMap>('get_settings'),
  saveSettings: (settings: Partial<SettingsMap>) => invoke<void>('save_settings', { settings }),
  listStaff: () => invoke<string[]>('list_staff'),
  saveStaff: (names: string[]) => invoke<string[]>('save_staff', { names }),

  listCategories: () => invoke<string[]>('list_categories'),
  saveCategories: (names: string[]) => invoke<string[]>('save_categories', { names }),
  renameCategory: (oldName: string, newName: string) =>
    invoke<string[]>('rename_category', { oldName, newName }),
  deleteCategory: (name: string) => invoke<string[]>('delete_category', { name }),
  setCategoryProducts: (category: string, productIds: string[]) =>
    invoke<void>('set_category_products', { category, productIds }),

  getActiveShift: () => invoke<Shift | null>('get_active_shift'),
  openShift: (input: { staff: string; opening_cash?: number; note?: string }) =>
    invoke<Shift>('open_shift', { input }),
  updateShiftOpeningCash: (shift_id: string, opening_cash: number) =>
    invoke<Shift>('update_shift_opening_cash', { shiftId: shift_id, openingCash: opening_cash }),
  closeShift: (input: { shift_id: string; actual_cash?: number | null; note?: string }) =>
    invoke<Shift>('close_shift', { input }),
  listShifts: (limit = 50) => invoke<Shift[]>('list_shifts', { limit }),

  syncConfig: () => invoke<SyncConfigView>('sync_config'),
  syncStatus: () => invoke<SyncStatus>('sync_status'),
  syncShops: (creds: { username: string; password: string }) =>
    invoke<ShopInfo[]>('sync_shops', { creds }),
  syncConnect: (input: { username: string; password: string; shop_code: string }) =>
    invoke<ShopInfo & { device_no: number }>('sync_connect', { input }),
  syncNow: () => invoke<SyncStatus>('sync_now'),
  syncLogout: () => invoke<boolean>('sync_logout'),
  onSyncStatus: (cb: (status: SyncStatus) => void): Promise<UnlistenFn> =>
    listen<SyncStatus>('sync:status', (e) => cb(e.payload)),

  licenseStatus: () => invoke<LicenseStatus>('license_status'),
  licenseCheck: () => invoke<LicenseStatus>('license_check'),
  licenseRedeem: (code: string) => invoke<LicenseStatus>('license_redeem', { code }),

  listPrinters: () => invoke<string[]>('list_printers'),
  printHtml: (html: string, title: string) => invoke<void>('print_html', { html, title }),
  appVersion: () => invoke<string>('app_version'),

  async confirm(message: string, title = 'ยืนยันการทำรายการ') {
    return confirm(message, {
      title,
      kind: 'warning',
      okLabel: 'ยืนยัน',
      cancelLabel: 'ยกเลิก',
    });
  },

  async exportCsv(defaultName: string, headers: string[], rows: (string | number | null | undefined)[][]) {
    const filePath = await save({
      defaultPath: defaultName,
      filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }],
    });
    if (!filePath) return null;
    const csvCell = (v: string | number | null | undefined) => {
      const s = String(v ?? '');
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const body = [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    return invoke<string>('write_text_file', { path: filePath, content: '\uFEFF' + body });
  },

  async backupDb() {
    const stamp = new Date().toLocaleString('sv-SE').slice(0, 16).replace(/[: ]/g, '-');
    const dest = await save({
      defaultPath: `packpos-backup-${stamp}.db`,
      filters: [{ name: 'SQLite', extensions: ['db'] }],
    });
    if (!dest) return null;
    return invoke<string>('db_backup', { dest });
  },

  async restoreDb() {
    const src = await open({
      multiple: false,
      filters: [{ name: 'SQLite', extensions: ['db'] }],
    });
    if (!src || Array.isArray(src)) return null;
    return invoke<string>('db_restore', { src });
  },
};
