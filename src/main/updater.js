// อัปเดตโปรแกรมอัตโนมัติจาก GitHub Releases (electron-updater)
// 1. เปิดโปรแกรม → เช็ค แล้วเช็คซ้ำทุก 4 ชั่วโมง
// 2. มีเวอร์ชันใหม่ → ดาวน์โหลดเบื้องหลัง
// 3. โหลดเสร็จ → แจ้งหน้าจอ ไม่รีสตาร์ทเอง (กันปิดตอนกำลังขาย)
//    พนักงานกด "รีสตาร์ทเพื่ออัปเดต" หรือปล่อยไว้ก็ได้ จะติดตั้งตอนปิดโปรแกรมครั้งถัดไป
const { app } = require('electron');

const CHECK_EVERY = 4 * 60 * 60 * 1000;

let autoUpdater = null;
let timer = null;
let notify = () => {};
// state: dev | idle | checking | latest | downloading | ready | error
let status = { state: 'idle', version: null, percent: 0, error: null, checked_at: null };

function set(patch) {
  status = { ...status, ...patch };
  notify(status);
}

function init(onStatus) {
  notify = onStatus || (() => {});
  if (!app.isPackaged || process.platform !== 'win32') {
    // ตอนพัฒนาบน Mac ไม่มีไฟล์อัปเดตให้เช็ค
    status = { ...status, state: 'dev' };
    return;
  }
  ({ autoUpdater } = require('electron-updater'));
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;

  autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: null }));
  autoUpdater.on('update-not-available', () =>
    set({ state: 'latest', version: null, checked_at: new Date().toISOString() }));
  autoUpdater.on('update-available', (info) =>
    set({ state: 'downloading', version: info.version, percent: 0, checked_at: new Date().toISOString() }));
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.round(p.percent || 0) }));
  autoUpdater.on('update-downloaded', (info) => set({ state: 'ready', version: info.version, percent: 100 }));
  autoUpdater.on('error', (e) => {
    // โหลดเสร็จแล้วแต่ error ทีหลัง (เช่นเช็คซ้ำตอนเน็ตหลุด) ให้คงสถานะพร้อมติดตั้งไว้
    if (status.state === 'ready') return;
    set({ state: 'error', error: friendly(e) });
  });

  check();
  timer = setInterval(check, CHECK_EVERY);
}

function friendly(e) {
  const msg = String(e?.message || e || '');
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|net::ERR|network/i.test(msg)) return 'เชื่อมต่ออินเทอร์เน็ตไม่ได้';
  return msg.split('\n')[0].slice(0, 200);
}

function check() {
  if (!autoUpdater) return status;
  if (status.state === 'ready' || status.state === 'downloading') return status;
  autoUpdater.checkForUpdates().catch((e) => set({ state: 'error', error: friendly(e) }));
  return status;
}

function install() {
  if (!autoUpdater || status.state !== 'ready') throw new Error('ยังไม่มีอัปเดตที่พร้อมติดตั้ง');
  // isSilent = true: ติดตั้งแบบไม่ต้องกด Next, isForceRunAfter = true: เปิดโปรแกรมกลับมาเอง
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { init, check, install, stop, status: () => status };
