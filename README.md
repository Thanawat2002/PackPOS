# PackPOS

**Offline-first Point of Sale (POS) & Inventory Management System for Packaging & Parcel Supply Shops**  
**ระบบขายหน้าร้าน (POS) และจัดการสต๊อกแบบ Offline-First สำหรับร้านขายกล่องและอุปกรณ์แพ็กพัสดุ**

[English](#english) · [ภาษาไทย](#ภาษาไทย)

---

## English

### Overview

**PackPOS** is a lightweight desktop POS and inventory management application built with **Electron** and **SQLite**, paired with an optional **Cloudflare Workers + D1** backend for multi-branch synchronization and an owner web dashboard.

It is designed for fast counter sales (boxes, poly mailers, packing supplies, etc.) with **58mm thermal receipt printing**. All data is stored locally first so stores can keep selling even when the internet goes down, then automatically sync when reconnected.

### Key Features

- **Point of Sale (POS)**
  - Fast product selection by category or search (name/size) with live daily sales summary.
  - Supports **Cash** (quick-cash buttons & automatic change calculation) and **Bank Transfer**.
  - Keyboard shortcuts for speed: `F12` to pay, `Esc` to clear cart, `Enter` in cash input to complete sale.
  - Automatic stock deduction on checkout and **Void Receipt** support that restores stock while keeping the audit trail.
- **Inventory & Stock Management**
  - Real-time stock balance computed from movement history with low-stock warning badges.
  - Supports **Stock In**, **Internal Use (Stock Out)**, and **Stock Adjustment** with optional slip printing.
  - Shared product catalog across branches with enable/disable toggle.
- **58mm Thermal Receipt Printing**
  - Ready for 58mm thermal printers (e.g., Z58B / Xprinter) with auto-calculated paper height.
  - Prints customer receipts, reprints (marked as copy), voided receipts, and stock movement slips.
- **Offline-First Multi-Branch Sync**
  - Works 100% offline using local SQLite; syncs automatically every 30 seconds and after local changes.
  - One-time device sign-in using a branch account or owner account (no password stored on the device; uses a per-device token).
  - Collision-free document numbering per branch and terminal (e.g., `B11-R-000001`).
  - Live sync status indicator in the sidebar (Synced / Pending / Offline / Error).
- **Owner Web Dashboard**
  - Read-only web dashboard hosted on Cloudflare Workers for monitoring all branches.
  - Sales overview with KPIs, daily charts, top-selling products, and per-branch sync status.
  - Cross-branch stock table (highlighting low and negative stock), receipt search, and branch/account management.
- **Auto-Updates & Data Safety**
  - Automatic background updates via GitHub Releases (`electron-updater`) on startup and every 4 hours.
  - One-click SQLite database **Backup** and **Restore** (automatically saves a safety copy `stock.db.before-restore` before overwriting).

### Tech Stack

| Layer | Technology |
|---|---|
| Desktop App | Electron, HTML / CSS / Vanilla JS, `better-sqlite3`, `electron-updater` |
| Sync API & Owner Dashboard | Cloudflare Workers, Cloudflare D1 (SQLite) |
| Packaging & Distribution | `electron-builder` (Windows NSIS installer), GitHub Releases |

### Project Structure

```text
PackPOS/
├── main.js          # Electron main process, IPC handlers, printing, backup/restore
├── preload.js       # Context bridge exposing safe APIs to the renderer
├── db.js            # Local SQLite schema, migrations, POS/stock queries, sync outbox
├── slip.js          # 58mm thermal receipt & stock slip HTML templates
├── sync.js          # Offline-first push/pull sync client
├── updater.js       # Auto-updater via GitHub Releases
├── renderer/        # Desktop UI (HTML, CSS, JS, bundled Thai fonts)
├── scripts/         # Release automation script (GitHub Releases)
└── server/          # Cloudflare Worker + D1 sync server & Owner Web Dashboard
```

### Getting Started (Development)

**Prerequisites:** Node.js (LTS recommended)

```bash
npm install
npm start
```

### Building Windows Installer

Can be built on Windows or macOS (cross-build):

```bash
npm install
npm run dist:win
```

Output files are generated in `dist/` (e.g., `PackPOS-Setup-x.x.x.exe` and `latest.yml`).

### Releasing a New Version (Auto-Update)

1. Bump `version` in `package.json` (e.g., `1.3.3` → `1.3.4`), then commit and push.
2. Run the release command (requires authenticated GitHub CLI `gh`):

```bash
npm run release -- "Release notes describing what changed"
```

This builds the installer and publishes a GitHub Release with `.exe`, `.blockmap`, and `latest.yml`. Installed clients (v1.3.0+) check for updates on launch and every 4 hours, download in the background, and show an update button in the sidebar (or install automatically on exit).

### 58mm Thermal Printer Setup

1. Install the Windows driver for your 58mm thermal printer (e.g., Z58B / Xprinter 58mm).
2. In Windows **Printer Properties**, set the paper size to **58mm** (e.g., `58 x 297` or `58 x 3276` if available).
3. Open PackPOS → **Settings** → select the printer → click **Test Print**.

### Multi-Branch Sync Setup

- To deploy the Cloudflare Worker + D1 sync server and create branches/accounts, see [server/README.md](server/README.md).
- On each POS terminal: on first launch, sign in on the login screen with a branch account (or owner account and select the branch). Existing local records are automatically linked to that branch and uploaded.

### Data Storage & Backup

- Local database path on Windows: `%APPDATA%\box-stock\stock.db` (kept for backward compatibility with earlier versions).
- Every restore creates a backup of the current database at `stock.db.before-restore`.

---

## ภาษาไทย

### ภาพรวม

**PackPOS** เป็นโปรแกรมขายหน้าร้าน (POS) และจัดการสต๊อกสำหรับร้านขายกล่อง ซอง และอุปกรณ์แพ็กพัสดุ พัฒนาด้วย **Electron** และ **SQLite** พร้อมระบบ **Cloudflare Workers + D1** สำหรับ sync ข้อมูลหลายสาขาและหน้าเว็บสำหรับเจ้าของร้าน

โปรแกรมออกแบบมาให้ทำงานแบบ **Offline-First** เก็บข้อมูลในเครื่องเสมอ แม้เน็ตหลุดก็ยังขายและพิมพ์ใบเสร็จได้ตามปกติ และจะ sync ข้อมูลขึ้นเซิร์ฟเวอร์อัตโนมัติเมื่อกลับมาออนไลน์

### ความสามารถหลัก

- **ระบบขายหน้าร้าน (POS)**
  - เลือกสินค้าตามหมวดหมู่หรือค้นหาจากชื่อ/ขนาด พร้อมแสดงยอดขายวันนี้
  - รองรับการชำระเงินทั้ง **เงินสด** (มีปุ่มลัดรับเงินและคำนวณเงินทอนอัตโนมัติ) และ **โอนเงิน**
  - รองรับคีย์ลัดทำงานไว: `F12` ชำระเงิน, `Esc` ล้างตะกร้า, กด `Enter` ในช่องรับเงินเพื่อปิดบิลทันที
  - ตัดสต๊อกอัตโนมัติเมื่อออกบิล และสามารถ **ยกเลิกบิล** เพื่อคืนสต๊อกอัตโนมัติโดยยังเก็บประวัติไว้ตรวจสอบได้
- **ระบบสต๊อกและการเคลื่อนไหวสินค้า**
  - แสดงสต๊อกคงเหลือแบบเรียลไทม์ พร้อมแจ้งเตือนเมื่อสินค้าต่ำกว่าหรือเท่ากับจุดสั่งซื้อ
  - รองรับ **รับเข้า**, **เบิกใช้ในร้าน**, และ **ปรับยอด** พร้อมพิมพ์ใบเอกสารประกอบได้
  - จัดการรายการสินค้ากลางที่ใช้ร่วมกันทุกสาขา และเปิด/ปิดการใช้งานสินค้าได้
- **ระบบพิมพ์ใบเสร็จความร้อน 58mm**
  - ออกแบบสำหรับเครื่องพิมพ์ความร้อนหน้ากว้าง 58mm (เช่น Z58B / Xprinter) ปรับความยาวกระดาษตามเนื้อหาอัตโนมัติ
  - พิมพ์ได้ทั้งใบเสร็จรับเงิน, สำเนาใบเสร็จ, ใบเสร็จที่ยกเลิกแล้ว และใบรับเข้า/เบิก/ปรับยอด
- **ระบบ Sync หลายสาขา (Offline-First)**
  - ข้อมูลหลักอยู่ใน SQLite ในเครื่องเสมอ เมื่อมีอินเทอร์เน็ตจะ sync กับเซิร์ฟเวอร์ทุก 30 วินาที และหลังบันทึกข้อมูล
  - เชื่อมต่อเครื่องครั้งเดียวด้วย **บัญชีสาขา** หรือ **บัญชีเจ้าของ** (โปรแกรมไม่เก็บรหัสผ่าน เก็บเฉพาะกุญแจประจำเครื่อง)
  - รันเลขที่เอกสารแยกตามรหัสสาขาและเลขเครื่อง (เช่น `B11-R-000001`) ป้องกันเลขบิลซ้ำระหว่างเครื่อง
  - แสดงสถานะ sync ที่มุมล่างซ้าย (sync แล้ว / รอส่ง / ออฟไลน์ / ผิดพลาด)
- **หน้าเว็บสำหรับเจ้าของร้าน (Owner Dashboard)**
  - ดูยอดขาย, จำนวนบิล, เงินสด/โอน, บิลยกเลิก, กราฟยอดขายรายวัน และสินค้าขายดีแบบแยกสาขาหรือรวมทุกสาขา
  - ตรวจสอบสต๊อกคงเหลือทุกสาขา (ไฮไลต์สินค้าใกล้หมดและติดลบ), ค้นหาประวัติบิล และจัดการสาขา/บัญชีสาขาได้จากหน้าเว็บ
- **อัปเดตอัตโนมัติและสำรองข้อมูล**
  - เช็คเวอร์ชันใหม่จาก GitHub Releases ตอนเปิดโปรแกรมและทุก 4 ชั่วโมง ดาวน์โหลดเบื้องหลังและติดตั้งได้โดยไม่กระทบข้อมูลเดิม
  - รองรับการ **Backup** และ **กู้คืนข้อมูล** ไฟล์ฐานข้อมูล SQLite จากหน้าตั้งค่า (สำรองไฟล์เดิมไว้ให้ก่อนกู้คืนทุกครั้ง)

### โครงสร้างโปรเจกต์

```text
PackPOS/
├── main.js          # Electron main process, IPC, ระบบพิมพ์, Backup/Restore
├── preload.js       # ตัวเชื่อม API ระหว่าง Main และ Renderer อย่างปลอดภัย
├── db.js            # ฐานข้อมูล SQLite, migration, ขาย/สต๊อก, คิว outbox สำหรับ sync
├── slip.js          # เทมเพลตใบเสร็จรับเงินและใบสต๊อกขนาด 58mm
├── sync.js          # ตัวส่ง/รับข้อมูล sync แบบ offline-first
├── updater.js       # ระบบเช็คและดาวน์โหลดอัปเดตอัตโนมัติ
├── renderer/        # หน้าจอโปรแกรมหน้าร้าน (HTML, CSS, JS, ฟอนต์ภาษาไทย)
├── scripts/         # สคริปต์ช่วยปล่อยเวอร์ชันขึ้น GitHub Releases
└── server/          # Cloudflare Worker + D1 สำหรับ sync และหน้าเว็บเจ้าของร้าน
```

### เริ่มต้นใช้งาน (สำหรับนักพัฒนา)

ต้องติดตั้ง Node.js (แนะนำเวอร์ชัน LTS) ก่อน จากนั้นรัน:

```bash
npm install
npm start
```

### สร้างตัวติดตั้งสำหรับ Windows

สามารถ build ได้ทั้งบน Windows และ macOS:

```bash
npm install
npm run dist:win
```

จะได้ไฟล์ติดตั้งที่ `dist/PackPOS-Setup-x.x.x.exe` และ `dist/latest.yml`

### ปล่อยเวอร์ชันใหม่ (อัปเดตอัตโนมัติ)

1. แก้เลข `version` ใน `package.json` (เช่น `1.3.3` → `1.3.4`) แล้ว commit + push
2. รันคำสั่งปล่อยเวอร์ชัน (ต้อง login `gh` CLI ไว้แล้ว):

```bash
npm run release -- "สรุปสิ่งที่เปลี่ยนแปลงในเวอร์ชันนี้"
```

คำสั่งนี้จะ build และสร้าง GitHub Release พร้อมไฟล์ `.exe`, `.blockmap` และ `latest.yml` เครื่องหน้าร้านที่ติดตั้งเวอร์ชัน `1.3.0` ขึ้นไปจะดาวน์โหลดเบื้องหลังและขึ้นปุ่มอัปเดตที่เมนูซ้าย (หรือติดตั้งอัตโนมัติเมื่อปิดโปรแกรม)

### ตั้งค่าเครื่องพิมพ์ความร้อน 58mm

1. ติดตั้ง driver ของเครื่องพิมพ์ 58mm (เช่น Z58B / Xprinter 58mm) บน Windows
2. ใน **Printer Properties** ให้ตั้งค่าขนาดกระดาษ (Paper Size) เป็น **58mm** (ถ้ามีตัวเลือก `58 x 297` หรือ `58 x 3276` ให้เลือกตัวนั้น)
3. เปิดโปรแกรม PackPOS → **ตั้งค่า** → เลือกเครื่องพิมพ์ → กด **ทดสอบปริ้น**

### การตั้งค่า Sync หลายสาขา

- วิธี deploy เซิร์ฟเวอร์ (Cloudflare Worker + D1) และสร้างสาขา ดูรายละเอียดที่ [server/README.md](server/README.md)
- ที่เครื่องหน้าร้าน: เมื่อเปิดโปรแกรมครั้งแรก ให้เข้าสู่ระบบในหน้า Login ด้วยบัญชีสาขา (หรือบัญชีเจ้าของแล้วเลือกสาขา) ข้อมูลเดิมในเครื่องจะถูกผูกกับสาขานั้นและส่งขึ้นเซิร์ฟเวอร์ให้อัตโนมัติ

### ที่เก็บข้อมูลและการสำรองข้อมูล

- ไฟล์ฐานข้อมูลบน Windows: `%APPDATA%\box-stock\stock.db` (คงชื่อโฟลเดอร์เดิมเพื่อให้ติดตั้งทับแล้วข้อมูลยังอยู่ครบ)
- ทุกครั้งที่กู้คืนข้อมูล ระบบจะสำรองฐานข้อมูลเดิมไว้ที่ `stock.db.before-restore` อัตโนมัติ
