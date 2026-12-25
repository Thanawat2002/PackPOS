# PackPOS

**Offline-first Multi-Store Point of Sale (POS) & Inventory Management System**  
**ระบบขายหน้าร้าน (POS) และจัดการสต๊อกแบบ Offline-First รองรับหลายร้านค้า (คอมพิวเตอร์ & มือถือ)**

[English](#english) · [ภาษาไทย](#ภาษาไทย)

---

## English

### Overview

**PackPOS v2** is a fast, lightweight, cross-platform POS and inventory management app built with **Tauri v2 + Rust** (`rusqlite`) and **React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui**, paired with a **Cloudflare Workers + D1** sync backend and responsive **Owner / Store Web Dashboard**.

Designed for counter sales on **Windows, macOS, Android, and iOS** with **58mm / 80mm thermal receipt printing**. All data is stored locally in SQLite first so stores can keep selling 100% offline, then automatically sync when online.

### Key Features

- **Point of Sale (POS)**
  - Fast product grid with search, **USB / Bluetooth barcode scanner** support, and stock filter pills (`All`, `In Stock`, `Low Stock`).
  - Responsive layout: split-screen workspace on desktop; floating cart bar + full-height checkout drawer on mobile.
  - Supports **Cash** (quick-cash chips & live change calculation) and **Bank Transfer** with offline **Dynamic PromptPay QR** (EMVCo/BOT locked-amount QR + enlarged customer scan modal).
  - Keyboard shortcuts: `F2` search/barcode, `F4` toggle Cash/Transfer, `F8` cash paid input, `F9` / `Ctrl+Enter` checkout, `Esc` clear.
  - VAT 7% modes (`NONE`, `INCLUDED`, `EXCLUDED`), discounts, receipt notes, automatic stock deduction, and **Void Receipt** with automatic stock restore.
- **Thermal Receipt Printing & Windows Silent Print**
  - Supports 58mm and 80mm thermal printers with custom logo, Tax ID, and footer.
  - **True Silent Print on Windows** via native WebView2 `ICoreWebView2_16::Print` (prints directly to the selected printer with zero print dialog).
  - Mobile receipt preview with native Android Print / iOS AirPrint support.
- **Inventory & Product Management**
  - Real-time stock balance computed from movement history with low-stock warning badges.
  - Supports **Stock In**, **Internal Use (Stock Out)**, and **Stock Adjustment**, plus CSV export and slip printing.
  - **Per-Store Product Catalog (`products.shop_id`)**: each store/business keeps its own separate products.
- **Offline-First Multi-Store Sync & 3-Tier Access Control**
  - Works 100% offline using local SQLite (`stock.db`); syncs automatically every 30 seconds and after local changes.
  - **Admin** → manages all stores, licenses, and customer accounts.
  - **Customer / Store Owner** → 1 account can own multiple stores (e.g., different businesses), choose **"All Stores"** or a single store on the web dashboard, and create/manage **Staff Accounts** for their own stores.
  - **Staff** → signs in on the PackPOS app only for their assigned store(s); blocked from the owner web dashboard.
- **Auto-Updates, Licensing & Data Safety**
  - Signed auto-updates via GitHub Releases (`tauri-plugin-updater` + `latest.json` + Electron→Tauri bridge `latest.yml`).
  - Offline-first license enforcement (Trial / Monthly / Yearly / Lifetime, grace period, max devices, redeemable License Keys).
  - One-click SQLite **Backup** & **Restore** (automatically saves `stock.db.before-restore`).

### Tech Stack

| Layer | Technology |
|---|---|
| Desktop & Mobile App | Tauri v2, Rust (`rusqlite` bundled, `reqwest`), React 19, TypeScript, Vite 6, Tailwind CSS v4, shadcn/ui, Bun |
| Sync API & Web Dashboard | Cloudflare Workers, Cloudflare D1 (SQLite), React + TypeScript + shadcn/ui |
| CI/CD & Distribution | GitHub Actions (`release-windows.yml` NSIS `.exe`, `build-android.yml` `.apk`), Xcode (iOS), GitHub Releases |

### Project Structure

```text
PackPOS/
├── src/                        # React + TypeScript + shadcn/ui POS app (Desktop & Mobile)
├── src-tauri/                  # Tauri v2 + Rust backend (db, sync, license, printer, windows/hooks.nsh)
├── server/
│   ├── src/index.js            # Cloudflare Worker API (sync, multi-store auth, staff & admin endpoints)
│   ├── db/                     # D1 schema.sql & SQL migrations (001–009)
│   └── web/                    # React + TypeScript Owner / Customer Web Dashboard
├── .github/workflows/          # Windows NSIS release & Android APK build workflows
└── ROADMAP.md                  # Feature checklist & product roadmap
```

### Getting Started (Development)

**Prerequisites:** [Bun](https://bun.sh), [Rust (`rustup`)](https://rustup.rs)

```bash
bun install
bun run tauri:dev
```

For **iOS** (macOS + Xcode):

```bash
bun run tauri:ios:dev --open --host
```

For **Android**:

```bash
bun run tauri:android:dev
```

### Building & Releasing

- **Windows (`.exe` NSIS) & Android (`.apk`):** Push a version tag (`v2.x.x` for production release, or `v2.x.x-rc.1` for Pre-release) to trigger `.github/workflows/release-windows.yml` and `.github/workflows/build-android.yml` on GitHub Actions. Both workflows run the full test suite first. The Android build needs the repository secrets `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD` (optional: `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) and fails without them; keep the same key forever, or installed apps cannot be updated.
- **Sync Server & Web Dashboard:** See [server/README.md](server/README.md) or run `bun run --cwd server deploy`.

### Data Storage & Backup

- Windows local database path: `%APPDATA%\packpos\stock.db` (automatically falls back to legacy `%APPDATA%\box-stock\stock.db` if present).
- Every restore saves a backup copy of the current database at `stock.db.before-restore`.

---

## ภาษาไทย

### ภาพรวม

**PackPOS v2** เป็นระบบขายหน้าร้าน (POS) และจัดการสต๊อกแบบ **Offline-First** ที่พัฒนาใหม่ด้วย **Tauri v2 + Rust** (`rusqlite`) และ **React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui** รองรับทั้ง **Windows, macOS, Android และ iOS** พร้อมระบบ **Cloudflare Workers + D1** สำหรับซิงค์ข้อมูลหลายร้านและหน้าเว็บดูยอดขายเรียลไทม์

เก็บข้อมูลใน SQLite ในเครื่องเสมอ แม้เน็ตหลุดก็ยังขายและพิมพ์สลิปได้ตามปกติ และจะซิงค์ขึ้นเซิร์ฟเวอร์อัตโนมัติเมื่อกลับมาออนไลน์

### ความสามารถหลัก

- **ระบบขายหน้าร้าน (POS)**
  - ค้นหาสินค้าและรองรับ **เครื่องสแกนบาร์โค้ด (USB / Bluetooth)** พร้อมตัวกรอง `ทั้งหมด / พร้อมขาย / ใกล้หมด`
  - ออกแบบใหม่ทั้งคอมและมือถือ: บนคอมแบ่งซ้าย-ขวาเลื่อนอิสระ, บนมือถือมี **แถบตะกร้าลอยด้านล่าง** กดเปิดหน้าชำระเงินเต็มจอได้ทันที
  - รองรับ **เงินสด** (ปุ่มลัดรับเงิน + คำนวณเงินทอน) และ **โอนเงิน** พร้อมสร้าง **Dynamic PromptPay QR ล็อกยอดอัตโนมัติแบบออฟไลน์** (ขยายเต็มจอให้ลูกค้าสแกนได้)
  - คีย์ลัดหน้าร้าน: `F2` ค้นหา/ยิงบาร์โค้ด, `F4` สลับเงินสด/โอน, `F8` ช่องรับเงิน, `F9` / `Ctrl+Enter` ชำระเงิน, `Esc` ล้าง
  - รองรับ VAT 7% (`ไม่มี / รวมในราคา / แยกนอกราคา`), ส่วนลด, หมายเหตุ, ตัดสต๊อกอัตโนมัติ และ **ยกเลิกบิลคืนสต๊อก**
- **ระบบพิมพ์สลิป & Silent Print บน Windows**
  - รองรับกระดาษความร้อน **58mm / 80mm**, โลโก้ร้าน, เลขผู้เสียภาษี และข้อความท้ายบิล
  - **Silent Print จริงบน Windows** ผ่าน WebView2 native print พิมพ์ออกเครื่องพิมพ์ทันทีโดยไม่เด้ง Dialog
  - บนมือถือรองรับการดูตัวอย่างและสั่งพิมพ์ผ่าน Android Print / AirPrint
- **ระบบสต๊อกและสินค้าแยกตามร้าน**
  - คำนวณสต๊อกคงเหลือแบบเรียลไทม์จากประวัติการเคลื่อนไหว พร้อมแจ้งเตือนสินค้าใกล้หมด
  - รองรับ **รับเข้า / เบิกใช้ / ปรับยอด**, พิมพ์ใบเอกสาร และส่งออก CSV
  - **แยกสินค้าตามแต่ละร้าน (`products.shop_id`)** ทำให้ 1 เจ้าของที่มีหลายธุรกิจ (เช่น ร้านพัสดุ + ร้านเครื่องดื่ม) สินค้าไม่ปนกัน
- **ระบบ Multi-Store และสิทธิ์ 3 ระดับ (Cloudflare Workers + D1)**
  - **แอดมินระบบ:** จัดการทุกร้านค้า, License Key, และบัญชีลูกค้า
  - **บัญชีลูกค้า (เจ้าของร้าน):** 1 บัญชีดูแลได้หลายร้าน ล็อกอินเข้าเว็บเลือกดู **รวมทุกร้าน** หรือแยกแต่ละร้านได้ และมีแท็บ **พนักงาน** สำหรับสร้าง/จัดการบัญชีลูกน้อง
  - **บัญชีพนักงาน:** ล็อกอินใช้งานในแอพ PackPOS ได้เฉพาะร้านที่รับผิดชอบ (ไม่สามารถเข้าหน้าเว็บดูยอดขายได้)
- **อัปเดตอัตโนมัติ & สำรองข้อมูล**
  - รองรับ Signed Auto-Update ผ่าน GitHub Releases (`tauri-plugin-updater`) และอัปเดตข้ามจาก `v1.3.6` (Electron) มาเป็น `v2.0.0` (Tauri) โดยข้อมูลเดิมอยู่ครบ
  - สำรองข้อมูล (`Backup`) และกู้คืน (`Restore`) ฐานข้อมูล SQLite ได้จากหน้าตั้งค่า

### โครงสร้างโปรเจกต์

```text
PackPOS/
├── src/                        # หน้าจอโปรแกรม POS (React + TypeScript + shadcn/ui)
├── src-tauri/                  # โค้ดฝั่ง Rust + Tauri v2 (db, sync, license, printer, windows/hooks.nsh)
├── server/
│   ├── src/index.js            # Cloudflare Worker API (sync, multi-store, บัญชีพนักงาน, แอดมิน)
│   ├── db/                     # schema.sql และ SQL migrations (001–009)
│   └── web/                    # หน้าเว็บ Dashboard สำหรับเจ้าของร้านและแอดมิน (React + TypeScript)
├── .github/workflows/          # GitHub Actions build Windows (.exe) และ Android (.apk)
└── ROADMAP.md                  # สรุปฟีเจอร์และแผนพัฒนา
```

### เริ่มต้นใช้งาน (สำหรับนักพัฒนา)

ต้องติดตั้ง [Bun](https://bun.sh) และ [Rust (`rustup`)](https://rustup.rs) ก่อน จากนั้นรัน:

```bash
bun install
bun run tauri:dev
```

รันบน **iPhone / iOS Simulator** (macOS + Xcode):

```bash
bun run tauri:ios:dev --open --host
```

### การ Build & ปล่อยเวอร์ชันใหม่

- **Windows (`.exe`) & Android (`.apk`):** สร้างและ push tag `v2.x.x` (หรือ `v2.x.x-rc.1` สำหรับ Pre-release) ระบบ GitHub Actions จะ build และอัปโหลดขึ้น GitHub Releases ให้อัตโนมัติ ทั้งสอง workflow จะรัน test ให้ผ่านก่อน build ส่วน Android ต้องตั้ง secret `ANDROID_KEYSTORE_BASE64` และ `ANDROID_KEYSTORE_PASSWORD` ก่อน (`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` ไม่บังคับ) และต้องใช้คีย์เดิมตลอด ไม่งั้นเครื่องที่ติดตั้งแล้วจะอัปเดตทับไม่ได้
- **Deploy Server & หน้าเว็บ:** ดูรายละเอียดที่ [server/README.md](server/README.md) หรือรัน `bun run --cwd server deploy`

### ที่เก็บข้อมูลและการสำรองข้อมูล

- ไฟล์ฐานข้อมูลบน Windows: `%APPDATA%\packpos\stock.db` (หากเครื่องเดิมมี `%APPDATA%\box-stock\stock.db` อยู่แล้วจะใช้งานต่อให้อัตโนมัติ)
- ทุกครั้งที่กู้คืนข้อมูล ระบบจะสำรองฐานข้อมูลเดิมไว้ที่ `stock.db.before-restore` อัตโนมัติ

---

*Built with ❤️ by Thanawat*
