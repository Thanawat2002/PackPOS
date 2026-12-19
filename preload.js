const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('api', {
  listProducts: call('products:list'),
  saveProduct: call('products:save'),
  setProductActive: call('products:active'),
  addMovement: call('movements:add'),
  listMovements: call('movements:list'),
  printMovement: call('movements:print'),
  createSale: call('sales:create'),
  listSales: call('sales:list'),
  salesSummary: call('sales:summary'),
  voidSale: call('sales:void'),
  printSale: call('sales:print'),
  getVersion: call('app:version'),
  listStaff: call('staff:list'),
  saveStaff: call('staff:save'),
  syncStatus: call('sync:status'),
  syncConfig: call('sync:config'),
  syncConnect: call('sync:connect'),
  syncNow: call('sync:now'),
  onSyncStatus: (cb) => ipcRenderer.on('sync:status', (_e, st) => cb(st)),
  getSettings: call('settings:get'),
  saveSettings: call('settings:save'),
  listPrinters: call('printers:list'),
  testPrint: call('print:test'),
  backup: call('db:backup'),
  restore: call('db:restore'),
});
