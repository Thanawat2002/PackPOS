# Shift Rounds (นับยอดตามรอบทำงาน) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** รายงานยอดขายนับตามรอบทำงานของพนักงานแทนการตัดเที่ยงคืน และปิดกะโดยกรอกทั้งเงินสดและเงินโอนที่ตรวจได้

**Architecture:** คำนวณรอบตอนอ่านรายงานจากตาราง `shifts` เดิม ไม่เก็บรอบลงฐานข้อมูล จึงไม่ต้องแปลงข้อมูลเก่า Server (JS) และแอป (Rust) มีฟังก์ชันคำนวณรอบฝั่งละตัว ใช้ชุดทดสอบ JSON เดียวกันเพื่อให้ผลตรงกัน ส่วนเงินโอนที่ตรวจได้เป็น column ใหม่ที่ว่างได้

**Tech Stack:** Tauri 2 + Rust (`rusqlite` bundled), React 19, Cloudflare Worker + D1, `bun test`, `cargo test`

**Spec:** หัวข้อ Rules ในไฟล์นี้ (สรุปจากที่คุยกัน ไม่มี design doc แยก)

## Rules

1. กะถัดไปบน **ร้านและเครื่องเดียวกัน** รวมเป็นรอบเดิมเมื่อครบทุกข้อ:
   - ชื่อพนักงานเดียวกัน (ตัดช่องว่างหัวท้าย ไม่สนตัวพิมพ์เล็กใหญ่)
   - กะก่อนหน้าปิดแล้ว และเว้นไม่เกิน **2 ชม.** (`opened_at` ใหม่ − `closed_at` เดิม)
   - เปิดไม่เกิน **16 ชม.** หลังรอบเริ่ม
2. กะของคนอื่นคั่นกลาง = เริ่มรอบใหม่เสมอ แม้กะนั้นไม่มีบิล
3. **วันของรอบ** = วันที่ของ `opened_at` ในกะแรกของรอบ
4. **วันของบิล** = วันของรอบ ถ้าขายภายใน **24 ชม.** หลังรอบเริ่ม นอกนั้นใช้วันที่ของบิลเอง บิลที่ไม่มีกะก็ใช้วันที่ของบิล
5. กะที่เปิดเกิน **16 ชม.** ขึ้นคำเตือน แต่ระบบไม่ปิดกะให้เอง
6. ถ้ามีกะในรอบที่ไม่ได้กรอกเงิน ไม่แสดงส่วนต่างรวม แต่แสดง `กรอกไม่ครบ N กะ`
7. บัญชี `staff` ต้องกรอกเงินสดและเงินโอนก่อนปิดกะ (กรอก `0` ได้) เจ้าของร้านและแอดมินเว้นว่างได้

กฎ 24 ชม. กันกรณีลืมปิดกะ: ถ้าไม่มี บิลที่ขายวันนี้จะย้อนไปอยู่ในวันที่เปิดกะและหายจากยอดวันนี้ ตอนนี้ร้านตัวอย่างมีกะเปิดค้างแบบนี้ 2 กะ

### ผลที่ต้องได้จากข้อมูลร้านตัวอย่าง (ณ 26 ธ.ค. 2026 10:34)

| รอบ | กะ | วัน | ยอด |
|---|---|---|---|
| `staffa` | 22:55:53–01:44:35 และ 01:49:25–08:18:29 | 2026-12-25 | 3,572 + 525 = 4,097 |
| `staffb` | 08:19:14 – ยังเปิด | 2026-12-26 | 160 |

## Global Constraints

- ไม่แก้ `sales`, `created_at`, `shift_id` หรือข้อมูลกะเดิม และไม่ backfill
- รัน migration 014 **ก่อน** deploy Worker เสมอ ไม่งั้น push/pull ของทุกร้านจะล้ม
- แอปรุ่นเก่าที่ไม่ส่ง `actual_transfer` ต้อง sync ได้ และต้องไม่ลบค่าที่มีอยู่
- ไม่เปลี่ยน `MIN_APP_VERSION`
- เวลาในฐานข้อมูลเป็นเวลาท้องถิ่น `YYYY-MM-DD HH:MM:SS` ห้ามแปลง timezone
- หน้าสต๊อกยังใช้วันที่ตามปฏิทิน
- ข้อความบนจอเป็นภาษาไทย ปัดเงินเป็น 2 ตำแหน่ง
- ไม่เพิ่ม dependency

## Review Focus

1. กะเปิดค้างหลายวันแล้วขายวันนี้ → ยอดต้องอยู่ในวันนี้ (Task 2, 3, 6)
2. เปิดหน้าประวัติบิลตอนตี 1 → ต้องเห็นรอบปัจจุบัน ไม่ใช่หน้าว่าง (Task 6, 7)
3. แอปรุ่นเก่า push กะซ้ำ → `actual_transfer` เดิมต้องไม่หาย (Task 1)
4. ดูหลายวันรวมกัน → แต่ละบิลถูกนับครั้งเดียว (Task 3, 6)
5. ร้านมีหลายเครื่อง ใช้ชื่อเดียวกัน → ห้ามรวมกะข้ามเครื่อง (Task 2, 6)

## File Structure

| ไฟล์ | หน้าที่ |
|---|---|
| `shared/round-cases.json` (ใหม่) | ชุดทดสอบกลางของ JS และ Rust |
| `server/db/migrations/014-shift-actual-transfer.sql` (ใหม่), `server/db/schema.sql` | column ใหม่ |
| `server/src/rounds.js` (ใหม่) | คำนวณรอบและ SQL หาวันของบิล |
| `server/src/index.js` | sync และรายงานบนเว็บ |
| `server/web/src/lib/rounds.ts` (ใหม่) | รวมยอดของรอบเพื่อแสดงผล |
| `server/web/src/components/ShiftsPage.tsx`, `OverviewPage.tsx`, `SalesPage.tsx`, `types.ts` | หน้าจอเว็บ |
| `src-tauri/src/rounds.rs` (ใหม่) | คำนวณรอบฝั่งแอป |
| `src-tauri/src/db.rs`, `lib.rs` | schema 11, ปิดกะ, sync, รายงาน |
| `src/components/ShiftModal.tsx`, `HistoryPage.tsx`, `Sidebar.tsx`, `src/lib/*`, `src/types.ts` | หน้าจอแอป |

---

### Task 1: Server รับและส่ง `actual_transfer`

**Files:**
- Create: `server/db/migrations/014-shift-actual-transfer.sql`
- Modify: `server/db/schema.sql`, `server/src/index.js` (`TABLES.shifts`, `COL_DEFAULT_SQL`), `server/README.md`
- Test: `server/src/__tests__/rounds.test.js` (ใช้ helper แบบเดียวกับ `round1.test.js`)

**Interfaces:**
- Produces: `shifts.actual_transfer REAL` ว่างได้ ส่วนต่างเงินโอนคำนวณเป็น `actual_transfer - transfer_sales` ไม่เก็บแยก

- [ ] **Step 1: เขียน test** `actual_transfer sync และไม่หายเมื่อแอปเก่าส่งซ้ำ`

```js
await push(owner, { shifts: [shift({ actual_transfer: 1120, updated_at: T0 })] });
expect(row('SELECT actual_transfer AS v FROM shifts').v).toBe(1120);
const old = shift({ note: 'แก้จากแอปเก่า', updated_at: T1 }); // ไม่มี key actual_transfer
await push(owner, { shifts: [old] });
expect(row('SELECT actual_transfer AS v, note FROM shifts')).toEqual({ v: 1120, note: 'แก้จากแอปเก่า' });
expect((await pull(owner)).changes.shifts[0].actual_transfer).toBe(1120);
```

เพิ่ม test ว่าแอปเก่าสร้างกะใหม่แล้วค่าเป็น `null` และ test ว่าฐานเดิมที่ drop column แล้วรัน 014 ยัง push ได้ (แบบเดียวกับ PP-15)

- [ ] **Step 2: รันให้ fail** `bun test server/src/__tests__/rounds.test.js` → `no such column: actual_transfer`
- [ ] **Step 3: แก้ code**
  - migration: `ALTER TABLE shifts ADD COLUMN actual_transfer REAL;` พร้อม comment เรื่องลำดับ deploy แบบไฟล์ 013
  - เพิ่ม column ใน `schema.sql` และ `TABLES.shifts.cols`
  - เพิ่ม `actual_transfer: 'NULL'` ใน `COL_DEFAULT_SQL` เพื่อให้ `upsertStmts` ข้าม column ที่แอปเก่าไม่ได้ส่ง
  - เพิ่มคำสั่ง migration 014 ใน README
- [ ] **Step 4: รันให้ผ่าน** `bun test server` → ผ่านทั้งหมด
- [ ] **Step 5: Commit** `feat(server): sync counted transfer amount on shifts`

### Task 2: ฟังก์ชันคำนวณรอบฝั่ง server

**Files:**
- Create: `shared/round-cases.json`, `server/src/rounds.js`
- Test: `server/src/__tests__/rounds.test.js`

**Interfaces:**
- Produces:
  - `assignRounds(shifts) -> Map<shiftId, { round_id, round_started_at, round_day }>` โดย `round_id` คือ id ของกะแรก รับกะหลายร้านปนกันและไม่ต้องเรียงมาก่อน
  - `roundMapJson(map) -> string` เป็น JSON array ของ `{ id, r, s }` (กะ, รอบ, เวลาเริ่มรอบ)
  - `BILL_DAY_SQL` ใช้ alias `s` = sales และ `rm` = แผนที่รอบ

- [ ] **Step 1: สร้างชุดทดสอบกลาง** รูปแบบ `[{ name, shifts: [{ id, shop_id, device_no, staff, opened_at, closed_at }], expected: { shiftId: [round_id, round_day] } }]` มีกรณีต่อไปนี้

| กรณี | ผลที่ต้องได้ |
|---|---|
| ข้อมูลร้านตัวอย่าง 3 กะ | 2 กะแรกเป็นรอบเดียว วัน 25, กะที่สามวัน 26 |
| เว้น 2:00:00 พอดี | รวม |
| เว้น 2:00:01 | แยก |
| กะใหม่เปิด 16:00:00 หลังรอบเริ่ม | รวม |
| กะใหม่เปิด 16:00:01 หลังรอบเริ่ม | แยก |
| A → B (ไม่มีบิล) → A ภายใน 2 ชม. | 3 รอบ |
| ชื่อเดียวกัน คนละ `device_no` | แยก |
| ชื่อเดียวกัน คนละ `shop_id` | แยก |
| `Staffa ` กับ `staffa` | รวม |
| กะก่อนหน้ายังไม่ปิด | แยก |
| รอบเริ่ม 00:10 | วันใหม่ |

- [ ] **Step 2: เขียน test** วนทุกกรณีเทียบ `expected` แล้วรันให้ fail เพราะไม่มี `rounds.js`
- [ ] **Step 3: เขียน `rounds.js`** จัดกลุ่มตาม `shop_id` + `device_no`, เรียงตาม `opened_at` แล้ว `id`, เดินทีละกะตาม Rules 1–3 แปลงเวลาด้วย `Date.parse(s.replace(' ', 'T') + 'Z')` เพื่อหาผลต่างเท่านั้น ใช้ SQL นี้:

```sql
CASE WHEN rm.s IS NOT NULL AND s.created_at < datetime(rm.s, '+24 hours')
     THEN substr(rm.s, 1, 10) ELSE substr(s.created_at, 1, 10) END
```

- [ ] **Step 4: เพิ่ม test ของ SQL** กะเริ่ม `2026-12-24 23:20:31`: บิล `2026-12-25 23:20:30` → `2026-12-24`, บิล `2026-12-26 10:00:00` → `2026-12-26`, บิลที่ `shift_id = ''` → วันที่ของบิล
- [ ] **Step 5: รันให้ผ่านแล้ว commit** `feat(server): group shifts into work rounds`

### Task 3: รายงานบนเว็บใช้วันของรอบ

**Files:**
- Modify: `server/src/index.js` (`adminSummary`, `adminSales`, `adminShifts`)
- Test: `server/src/__tests__/rounds.test.js`

**Interfaces:**
- Consumes: ฟังก์ชันจาก Task 2
- Produces:
  - `/summary` และ `/sales` รูปแบบ response เดิม แต่ `day`, `from`, `to` หมายถึงวันของบิลตาม Rules 4
  - `/shifts` แต่ละแถวเพิ่ม `actual_transfer`, `round_id`, `round_started_at`, `round_day`

- [ ] **Step 1: เขียน test ด้วยยอดจริง** สร้างกะ 3 กะตามตาราง และบิลยอด 3220 (25 ธ.ค. 23:30), 352 (26 ธ.ค. 00:30), 525 (26 ธ.ค. 03:00), 160 (26 ธ.ค. 09:12)

| เรียก | ผลที่ต้องได้ |
|---|---|
| `/summary` วัน 25 | รวม 4097 |
| `/summary` วัน 26 | รวม 160 |
| `/summary` 25–26 | รวม 4257 และ `top` มีรายได้รวมเท่ากัน |
| `/sales` วัน 25 | 3 บิล |
| `/shifts` วัน 25 | 2 กะ `round_id` เดียวกัน |

เพิ่ม test: กะเปิดค้างตั้งแต่ 24 ธ.ค. มีบิล 26 ธ.ค. 10:00 → อยู่ใน `/summary` วัน 26, และ `/shifts?status=CLOSED` ไม่คืนรอบที่ยังมีกะเปิด

- [ ] **Step 2: รันให้ fail** วัน 25 ได้ 3220 แทน 4097
- [ ] **Step 3: แก้ query**
  - helper `loadRounds(env, scopeIds, from, to)` ดึงกะที่ `opened_at` อยู่ใน `[from − 8 วัน, to + 2 วัน)` หรือ `status = 'OPEN'` (8 วัน = 24 ชม. ตาม Rules 4 บวกย้อนหาต้นรอบอีก 7 วัน)
  - บิล: `LEFT JOIN` แผนที่รอบจาก `json_each(?)` กรองหยาบด้วย `created_at >= from AND created_at < to + 2 วัน` เพื่อให้ใช้ index ได้ แล้วกรองจริงด้วย `BILL_DAY_SQL BETWEEN from AND to`
  - `adminSummary` ใช้ `chartFrom` เป็นขอบล่างของกราฟเหมือนเดิม
  - `adminShifts`: กรองด้วย `round_day` ใน JS และคงกฎเดิมที่กะ `OPEN` แสดงเสมอ ตัวกรอง `status` และ `staff` ใช้กับทั้งรอบ (มีกะเปิดอย่างน้อย 1 กะ = `OPEN`) จำกัด 500 กะโดยไม่ตัดกลางรอบ
- [ ] **Step 4: รันให้ผ่าน** `bun test server`
- [ ] **Step 5: Commit** `feat(server): report sales by work round instead of midnight`

### Task 4: หน้าเว็บแสดงเป็นรอบ

**Files:**
- Create: `server/web/src/lib/rounds.ts`, `server/web/src/lib/rounds.test.ts`
- Modify: `server/web/src/types.ts`, `ShiftsPage.tsx`, `OverviewPage.tsx`, `SalesPage.tsx`

**Interfaces:**
- Produces: `groupRounds(shifts: Shift[]): Round[]` โดย `Round = { id, day, staff, started_at, ended_at: string | null, shifts: Shift[], total, cash, transfer, bills, voids, missingCash, missingTransfer, countedCash, countedTransfer, cashDiff: number | null, transferDiff: number | null }` และ `isLongShift(opened_at: string, now: string): boolean`

- [ ] **Step 1: เขียน test**
  - ข้อมูลตัวอย่าง 2 กะของ `staffa` → `total: 4097`, `missingCash: 1`, `missingTransfer: 2`, `cashDiff: null`, `transferDiff: null`
  - กรอกครบ: เงินสด 2452 และ 325, เงินโอน 1120 และ 200 → `cashDiff: -94`, `transferDiff: 94`
  - `isLongShift` ที่ 16:00:00 → `false`, 16:00:01 → `true`
- [ ] **Step 2: รันให้ fail** `bun test server/web/src/lib/rounds.test.ts`
- [ ] **Step 3: เขียน `rounds.ts`** `cashDiff` รวมจาก `cash_diff` ที่บันทึกไว้ เพราะหักเงินทอนตั้งต้นแล้ว กะที่ยังเปิดนับเป็นกรอกไม่ครบ
- [ ] **Step 4: แก้หน้าจอ**
  - `ShiftsPage`: แถวหลัก 1 แถวต่อรอบ มีกะย่อยอยู่ข้างใต้พร้อมปุ่มรายละเอียดเดิม การ์ดสรุปแสดงทั้งจำนวนรอบและจำนวนกะ
  - แสดงเงินสดและเงินโอนแยกกัน ถ้าไม่ครบขึ้น `กรอกไม่ครบ N กะ` และแสดงหมายเหตุของทุกกะ
  - ถ้าส่วนต่างทั้งสองไม่เป็น 0 แต่รวมกันได้ 0 ขึ้น `ยอดรวมตรง อาจเลือกวิธีจ่ายสลับกัน`
  - กะเปิดเกิน 16 ชม. ขึ้น badge `เปิดนานเกิน 16 ชม. อาจลืมสรุปยอด`
  - `OverviewPage` และ `SalesPage`: ข้อความใต้ตัวเลือกวันที่ `นับยอดตามวันที่เริ่มรอบทำงาน บิลหลังเที่ยงคืนของรอบเดิมอยู่ในวันก่อนหน้า`
- [ ] **Step 5: ตรวจ** `bun test server/web && bun run --cwd server/web build` ผ่าน แล้วเปิดดูด้วยฐานข้อมูล local
- [ ] **Step 6: Commit** `feat(web): show work rounds with counted cash and transfer`

### Task 5: แอปบันทึกเงินโอนที่ตรวจได้

**Files:**
- Modify: `src-tauri/src/db.rs`, `src-tauri/src/lib.rs`

**Interfaces:**
- Produces: `Shift.actual_transfer: Option<f64>` และ `CloseShiftInput.actual_transfer: Option<f64>` ทั้งสองใส่ `#[serde(default)]`, `SCHEMA_VERSION = 11`

- [ ] **Step 1: เขียน test**
  - ปิดกะด้วยเงินสด 325 และเงินโอน 200 → อ่านกลับได้ทั้งสองค่า และ `cash_diff` คิดแบบเดิม
  - เงินโอนติดลบ → `Err("ยอดเงินโอนที่ตรวจได้ต้องไม่ติดลบ")`
  - `staff` ไม่กรอกช่องใดช่องหนึ่ง → `Err("กรุณากรอกเงินสดและเงินโอนที่ตรวจได้ (ไม่มีให้ใส่ 0)")`, เจ้าของร้านไม่กรอก → ปิดได้
  - `ensure_shift` ปิดกะค้างของคนอื่นขณะ login เป็น `staff` → ยังสำเร็จและค่าเป็น `None`
  - push จากเครื่อง A แล้ว pull ที่เครื่อง B → ได้ 200
  - ขยาย test migration เดิม: ฐาน v4 และ v10 เปิดได้และมี column ใหม่
- [ ] **Step 2: รันให้ fail** `cargo test --manifest-path src-tauri/Cargo.toml`
- [ ] **Step 3: แก้ code**
  - เพิ่ม column ใน `CREATE TABLE` และ migration `version < 11` แบบเดียวกับ `version < 10`
  - เพิ่ม `actual_transfer` เป็น column **สุดท้าย** ของทุก `SELECT` ที่ใช้ `row_to_shift` และใน payload กับ `INSERT ... ON CONFLICT` ของ sync
  - กฎบังคับกรอกของ `staff` อยู่ใน `Db::close_shift_by_user(input)` ที่ command `close_shift` เรียก ส่วน `close_shift` เดิมใช้กับการปิดอัตโนมัติ
- [ ] **Step 4: รันให้ผ่าน แล้ว commit** `feat(app): record counted transfer when closing a shift`

### Task 6: รายงานในแอปใช้วันของรอบ

**Files:**
- Create: `src-tauri/src/rounds.rs`
- Modify: `src-tauri/src/db.rs` (`sales_where`, `list_sales`, `sales_summary`, `sales_item_summary`), `src-tauri/src/lib.rs` (`daily_report`)

**Interfaces:**
- Produces:
  - `assign_rounds(&[RoundShift]) -> HashMap<String, RoundInfo>` กติกาเดียวกับ `assignRounds`
  - `Db::business_day(&self) -> String` และ command `business_day`: วันของรอบที่เปิดอยู่ ถ้ารอบเริ่มไม่เกิน 24 ชม. นอกนั้นเป็นวันนี้
  - `DailyReportData.rounds: Vec<RoundSummary>` โดย `RoundSummary { staff, device_no, started_at, ended_at: Option<String>, bills, total }` รวมจากบิล `PAID` ในช่วงที่เลือก บิลที่ไม่ได้นับตามรอบรวมเป็นแถวที่ `staff` ว่าง

- [ ] **Step 1: เขียน test**
  - อ่าน `include_str!("../../shared/round-cases.json")` แล้วต้องผ่านทุกกรณีเหมือน server
  - ข้อมูลชุดเดียวกับ Task 3 → สรุปวัน 25 = 4097, วัน 26 = 160, สองวัน = 4257
  - `list_sales`, `sales_summary`, `sales_item_summary` และผลรวม `rounds` ให้ยอดเท่ากันในช่วงเดียวกัน
  - กะเปิดค้างหลายวัน → บิลวันนี้อยู่ในวันนี้ และ `business_day` เป็นวันนี้
  - ไม่ระบุ `from`/`to` → ได้ทุกบิลเหมือนเดิม
- [ ] **Step 2: รันให้ fail** `cargo test --manifest-path src-tauri/Cargo.toml`
- [ ] **Step 3: แก้ code** ใช้ `json_each` และนิพจน์ SQL เดียวกับ `BILL_DAY_SQL` ช่วงดึงกะเท่ากับ Task 3 ถ้าไม่มี `from` ให้ดึงกะตั้งแต่ต้น ส่วน `clamp_staff_sales_filter` คงเดิม และไม่แตะ `list_movements`
- [ ] **Step 4: รันให้ผ่าน แล้ว commit** `feat(app): report sales by work round instead of midnight`

### Task 7: หน้าจอแอป

**Files:**
- Modify: `src/types.ts`, `src/lib/api.ts`, `src/lib/format.ts`, `src/lib/slip.ts`, `src/components/ShiftModal.tsx`, `HistoryPage.tsx`, `Sidebar.tsx`, `TESTING.md`
- Test: `src/lib/__tests__/slip.test.ts`, `src/lib/__tests__/format.test.ts`

**Interfaces:**
- Consumes: Task 5 และ 6
- Produces: `api.businessDay(): Promise<string>`, `isLongShift(opened_at: string, now: string): boolean` ใน `format.ts`

- [ ] **Step 1: เขียน test**
  - `buildDailySummary` ที่มี `rounds` → มี `staffa`, ช่วงเวลา และ `4,097.00`
  - `buildShiftReport` → มี `เงินโอนตรวจได้จริง` เมื่อมีค่า และไม่มีบรรทัดนี้เมื่อเป็น `null`
  - `isLongShift` ที่ 16:00:00 → `false`, 16:00:01 → `true`
- [ ] **Step 2: รันให้ fail** `bun test src`
- [ ] **Step 3: แก้หน้าจอ**
  - `ShiftModal`: เพิ่มช่อง `ยอดเงินโอนที่ตรวจได้จริง (บาท)` พร้อมส่วนต่าง ถ้าเป็น `staff` ทั้งสองช่องบังคับและปุ่ม "สรุปยอด" กดไม่ได้จนกว่าจะกรอก
  - ถ้าส่วนต่างสองช่องหักกันเป็น 0 ใช้ข้อความเดียวกับ Task 4
  - `HistoryPage`: ค่าเริ่มต้นของ `from` และ `to` มาจาก `api.businessDay()` โหลดบิลหลังได้ค่านี้ และแสดงข้อความอธิบายเดียวกับเว็บ
  - `Sidebar` และ `ShiftModal`: แสดงคำเตือน 16 ชม.
- [ ] **Step 4: ตรวจ** `bun test && bun run typecheck && bun run build`
- [ ] **Step 5: เพิ่มใน `TESTING.md`** ขายข้ามเที่ยงคืน, สรุปยอดแล้วทำต่อ, เปลี่ยนคน, เปิดประวัติบิลหลังเที่ยงคืน, `staff` ไม่กรอกเงิน
- [ ] **Step 6: Commit** `feat(app): counted transfer field and round-based history`

### Task 8: ตรวจรวมและปล่อยรุ่น

ขั้นที่แตะ production ต้องให้เจ้าของโปรเจกต์ยืนยันก่อนทุกขั้น

- [ ] **Step 1:** รัน `bun test`, `bun run typecheck`, `bun run build`, `bun run --cwd server/web build` และ `cargo test --manifest-path src-tauri/Cargo.toml` ให้ผ่านทั้งหมด
- [ ] **Step 2:** สำรองฐาน production ด้วย `wrangler d1 export`
- [ ] **Step 3:** รัน migration 014 แล้วตรวจว่ามี column และแอปรุ่นปัจจุบันยัง sync ได้
- [ ] **Step 4:** deploy Worker แล้วเทียบหน้าเว็บของร้านตัวอย่าง: รอบ `staffa` วันที่ 25 ต้องได้ 4,097 บาท (ถ้าไม่มีการยกเลิกบิลภายหลัง)
- [ ] **Step 5:** ปล่อยแอปรุ่นใหม่ แล้วทดสอบมือตาม `TESTING.md`

ระหว่าง Step 4 และ 5 เว็บนับตามรอบแล้ว แต่แอปยังตัดเที่ยงคืน ยอดรายวันสองฝั่งจึงต่างกันชั่วคราว ควรทำต่อเนื่องกัน

**ถ้าต้องย้อนกลับ:** deploy Worker รุ่นเดิมได้เลย ไม่ต้องลบ column ใหม่ เพราะไม่มีข้อมูลเดิมถูกแก้

## Out of Scope

- แก้วิธีจ่ายของบิลย้อนหลัง
- ย้ายตัวเลขจากหมายเหตุเก่ามาใส่ช่องใหม่
- ปิดกะค้างอัตโนมัติตามเวลา
- ให้แต่ละร้านตั้งค่า 2/16/24 ชม. เอง
