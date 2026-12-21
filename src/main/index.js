const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const db = require('./db');
const { buildSlip, buildReceipt, buildDailySummary } = require('./slip');
const sync = require('./sync');
const license = require('./license');
const updater = require('./updater');

// ใช้โฟลเดอร์ packpos เป็นหลัก แต่ยังคงรองรับโฟลเดอร์เดิม (box-stock / Box Stock)
// หากเครื่องเดิมมี stock.db อยู่แล้ว เพื่อให้ติดตั้งทับแล้วข้อมูลไม่หาย
if (app.isPackaged) {
  const appData = app.getPath('appData');
  const dirs = ['packpos', 'box-stock', 'Box Stock'].map((d) => path.join(appData, d));
  app.setPath('userData', dirs.find((d) => fs.existsSync(path.join(d, 'stock.db'))) || dirs[0]);
}
// ใช้ตอนทดสอบ: แยกโฟลเดอร์ข้อมูลไม่ให้ปนกับข้อมูลเดิม
if (process.env.PACKPOS_DATA_DIR) app.setPath('userData', process.env.PACKPOS_DATA_DIR);
const dbFile = () => path.join(app.getPath('userData'), 'stock.db');
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 760,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'PackPOS',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
  // ปิดหน้าต่างหลักแล้วปิดโปรเซสทั้งหมดทันที กันหน้าต่างซ่อนสำหรับพิมพ์ค้างใน Task Manager
  win.on('closed', () => {
    win = null;
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.destroy();
    }
    app.quit();
  });
}

// ---------- print ----------
async function printHtml(html, { title = 'ตัวอย่าง', preview = false } = {}) {
  const settings = db.getSettings();
  const is80 = settings.paper_width === '80';
  const pw = new BrowserWindow({
    show: preview,
    width: is80 ? 350 : 260,
    height: 600,
    title,
    autoHideMenuBar: true,
    webPreferences: { sandbox: true },
  });
  await pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  if (preview) return { ok: true };

  // ความสูงกระดาษตามเนื้อหา (px → micron)
  const heightPx = await pw.webContents.executeJavaScript('document.body.scrollHeight');
  const height = Math.max(Math.ceil((heightPx * 25400) / 96), 30000);

  return new Promise((resolve) => {
    pw.webContents.print(
      {
        silent: Boolean(settings.printer),
        deviceName: settings.printer || undefined,
        printBackground: false,
        margins: { marginType: 'none' },
        pageSize: { width: is80 ? 80000 : 58000, height },
      },
      (ok, reason) => {
        if (!pw.isDestroyed()) pw.close();
        resolve(ok ? { ok: true } : { ok: false, error: reason });
      }
    );
  });
}

const printSlip = (m, opts = {}) =>
  printHtml(buildSlip(m, db.getSettings(), opts), { title: m.doc_no, preview: opts.preview });
const printReceipt = (sale, opts = {}) =>
  printHtml(buildReceipt(sale, db.getSettings(), opts), { title: sale.receipt_no, preview: opts.preview });

// ---------- IPC ----------
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

// งานที่เขียนข้อมูล → แจ้ง sync ให้ส่งขึ้น server
const write = (fn) => async (...args) => {
  const out = await fn(...args);
  sync.kick();
  return out;
};

handle('products:list', (all) => db.listProducts(all));
handle('products:save', write((p) => db.saveProduct(p)));
handle('products:active', write((id, active) => db.setProductActive(id, active)));

handle('movements:add', async (m, print) => {
  license.assertWritable();
  const mv = db.addMovement(m);
  sync.kick();
  let printResult = null;
  if (print) printResult = await printSlip(mv);
  return { movement: mv, print: printResult };
});
handle('movements:list', (filter) => db.listMovements(filter));
handle('movements:print', (id, preview) => {
  const mv = db.getMovement(id);
  if (!mv) throw new Error('ไม่พบรายการ');
  return printSlip(mv, { reprint: !preview, preview });
});

handle('sales:create', async (sale, print) => {
  license.assertWritable();
  const created = db.createSale(sale);
  sync.kick();
  const printResult = print ? await printReceipt(created) : null;
  return { sale: created, print: printResult };
});
handle('sales:list', (filter) => db.listSales(filter));
handle('sales:summary', (filter) => db.salesSummary(filter));
handle('sales:void', write((id, reason) => db.voidSale(id, reason)));
handle('sales:print', (id, preview) => {
  const sale = db.getSale(id);
  if (!sale) throw new Error('ไม่พบบิล');
  return printReceipt(sale, { reprint: !preview, preview });
});
handle('sales:printSummary', ({ from, to, preview } = {}) => {
  const summary = db.salesSummary({ from, to });
  const items = db.salesItemSummary({ from, to });
  const printed_at = new Date().toLocaleString('sv-SE').slice(0, 19);
  const html = buildDailySummary({ from, to, summary, items, printed_at }, db.getSettings());
  return printHtml(html, { title: `สรุปยอด ${from || ''}`, preview: Boolean(preview) });
});

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
handle('export:csv', async ({ kind, filter } = {}) => {
  const stamp = new Date().toLocaleString('sv-SE').slice(0, 10);
  let defaultName, headers, rows;
  if (kind === 'sales') {
    defaultName = `packpos-sales-${filter?.from || stamp}.csv`;
    headers = ['เลขที่บิล', 'วันเวลา', 'รายการ', 'ส่วนลด', 'ยอดสุทธิ', 'ชำระโดย', 'พนักงาน', 'หมายเหตุ', 'สถานะ', 'เหตุผลที่ยกเลิก'];
    rows = db.listSales(filter).map((s) => [
      s.receipt_no, s.created_at, s.items_text || '', s.discount || 0, s.total,
      s.payment === 'TRANSFER' ? 'โอนเงิน' : 'เงินสด', s.staff, s.note || '',
      s.status === 'VOID' ? 'ยกเลิก' : 'ชำระแล้ว', s.void_reason || '',
    ]);
  } else if (kind === 'moves') {
    const typeTh = { IN: 'รับเข้า', OUT: 'เบิกใช้ในร้าน', ADJUST: 'ปรับยอด', SALE: 'ขาย', VOID: 'ยกเลิกบิล' };
    defaultName = `packpos-stock-moves-${filter?.from || stamp}.csv`;
    headers = ['เลขที่เอกสาร', 'วันเวลา', 'ประเภท', 'สินค้า', 'ขนาด', 'จำนวน', 'หน่วย', 'คงเหลือ', 'ผู้ทำรายการ', 'หมายเหตุ'];
    rows = db.listMovements(filter).map((m) => [
      m.doc_no, m.created_at, typeTh[m.type] || m.type, m.name, m.size, m.qty, m.unit, m.balance_after, m.person, m.note,
    ]);
  } else if (kind === 'stock') {
    defaultName = `packpos-stock-${stamp}.csv`;
    headers = ['สินค้า', 'ขนาด', 'หน่วย', 'ราคาขาย', 'คงเหลือ', 'แจ้งเตือนเมื่อ <=', 'สถานะ'];
    rows = db.listProducts(true).map((p) => [
      p.name, p.size, p.unit, p.price, p.stock_qty, p.min_qty, p.active ? 'ใช้งาน' : 'ปิดใช้งาน',
    ]);
  } else {
    throw new Error('ประเภทรายงานไม่ถูกต้อง');
  }
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: defaultName,
    filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }],
  });
  if (canceled) return null;
  const body = [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  fs.writeFileSync(filePath, '\uFEFF' + body, 'utf8');
  return filePath;
});

handle('app:version', () => require('../../package.json').version);
handle('update:status', () => updater.status());
handle('update:check', () => updater.check());
handle('update:install', () => updater.install());
handle('settings:get', () => db.getSettings());
handle('staff:list', () => db.listStaff());
handle('staff:save', write((names) => db.saveStaff(names)));
handle('settings:save', write((s) => db.saveSettings(s)));

handle('sync:status', () => sync.getStatus());
handle('sync:config', () => {
  const { device_no, shop_code, shop_label, token } = db.getSyncConfig();
  return { device_no, shop_code, shop_label, connected: Boolean(token && shop_code) };
});
handle('sync:shops', (cred) => sync.listShops(cred));
handle('sync:connect', (req) => sync.connect(req));
handle('sync:now', () => sync.syncNow());
handle('license:status', () => license.getLicenseStatus());
handle('license:check', () => sync.refreshLicense());
handle('license:redeem', (code) => sync.redeemLicense(code));
handle('sync:logout', async () => {
  const file = dbFile();
  const printer = db.getSettings().printer;
  await db.backup(`${file}.before-logout`); // สำรองข้อมูลเดิมไว้กันพลาด
  sync.stop();
  db.close();
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(file + ext, { force: true });
  db.open(file);
  if (printer) db.saveSettings({ printer });
  sync.init();
  return true;
});
handle('printers:list', async () => (await win.webContents.getPrintersAsync()).map((p) => p.name));
handle('print:test', (preview = false) => {
  const s = db.getSettings();
  const afterDisc = 24;
  const total = s.vat_mode === 'EXCLUDED' ? Math.round(afterDisc * 107) / 100 : afterDisc;
  return printReceipt(
    {
      receipt_no: 'TEST-000001', payment: 'CASH', status: 'PAID', total, discount: 5, note: 'ตัวอย่างหมายเหตุ', paid: 50, change: Math.round((50 - total) * 100) / 100,
      created_at: new Date().toLocaleString('sv-SE').slice(0, 19),
      staff: 'พนักงาน',
      items: [
        { name: 'กล่องไปรษณีย์', size: '2B', unit: 'ใบ', price: 12, qty: 2, subtotal: 24 },
        { name: 'ถุงไปรษณีย์', size: '25x35', unit: 'ใบ', price: 5, qty: 1, subtotal: 5 },
      ],
    },
    { preview: Boolean(preview) }
  );
});

handle('db:backup', async () => {
  const stamp = new Date().toLocaleString('sv-SE').slice(0, 16).replace(/[: ]/g, '-');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: `packpos-backup-${stamp}.db`,
    filters: [{ name: 'SQLite', extensions: ['db'] }],
  });
  if (canceled) return null;
  await db.backup(filePath);
  return filePath;
});

handle('db:restore', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    filters: [{ name: 'SQLite', extensions: ['db'] }],
    properties: ['openFile'],
  });
  if (canceled) return null;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['ยกเลิก', 'กู้คืน'],
    defaultId: 0,
    message: 'ข้อมูลปัจจุบันจะถูกแทนที่ด้วยไฟล์สำรอง ต้องการกู้คืนหรือไม่?',
  });
  if (response !== 1) return null;
  const file = dbFile();
  await db.backup(`${file}.before-restore`); // กันพลาด เก็บของเดิมไว้ 1 ชุด
  sync.stop();
  db.close();
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(file + ext, { force: true });
  fs.copyFileSync(filePaths[0], file);
  db.open(file);
  sync.init();
  return filePaths[0];
});

app.whenReady().then(() => {
  db.open(dbFile());
  createWindow();
  sync.init((st) => win && !win.isDestroyed() && win.webContents.send('sync:status', st));
  updater.init((st) => win && !win.isDestroyed() && win.webContents.send('update:status', st));
});

let cleanedUp = false;
function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  updater.stop();
  sync.stop();
  db.close();
}

app.on('before-quit', cleanup);

app.on('window-all-closed', () => {
  cleanup();
  app.quit();
});
