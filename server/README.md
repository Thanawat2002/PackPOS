# PackPOS Sync (Cloudflare Worker + D1)

ฐานข้อมูลกลางสำหรับ sync หลายสาขา โปรแกรมหน้าร้านแต่ละเครื่องเก็บข้อมูลใน SQLite ของตัวเอง (ใช้ได้แม้ออฟไลน์) แล้วเรียก Worker นี้เพื่อส่ง/ดึงข้อมูล

## Deploy ครั้งแรก

ทำในโฟลเดอร์ `server/`

```bash
bun install
bun install --cwd web
bunx wrangler login
bunx wrangler d1 create packpos
```

นำ `database_id` ที่ได้ไปใส่ใน `wrangler.toml` แล้วรัน:

```bash
bun run db:init
bunx wrangler secret put ADMIN_TOKEN
bun run deploy
```

- `ADMIN_TOKEN` = กุญแจสำรองของเจ้าของระบบ ใช้เรียก `/api/admin/*` ตรงๆ (หน้าเว็บใช้ username/password) ตั้งให้ยาวและเดายาก
- หลัง deploy จะได้ URL เช่น `https://packpos-sync.<ชื่อบัญชี>.workers.dev`

## หน้าเว็บเจ้าของ

เปิด URL ของ Worker (เช่น `https://packpos-sync.<ชื่อบัญชี>.workers.dev/`) แล้วเข้าสู่ระบบด้วย username/password

สร้างบัญชี หรือตั้งรหัสผ่านใหม่เมื่อลืม (รันบน Mac ที่ login wrangler ไว้ ระบบจะถามรหัสผ่านแบบไม่แสดงบนจอ):

```bash
bun run add-admin -- owner
```

- ถ้ามีชื่อนี้อยู่แล้ว = ตั้งรหัสใหม่ ปลดล็อก และออกจากระบบทุกเครื่อง
- login อยู่ได้ 30 วัน · ใส่รหัสผิด 5 ครั้ง ล็อกชื่อนั้น 15 นาที
- เปลี่ยนรหัสผ่านเองได้ที่ปุ่ม "เปลี่ยนรหัสผ่าน" มุมขวาบน

- **ภาพรวม:** ยอดขาย/บิล/เงินสด/โอน/บิลยกเลิก ตามช่วงวันที่, กราฟรายวัน, สินค้าขายดี, ยอดแยกสาขา และเวลาที่แต่ละสาขา sync ล่าสุด
- **สต๊อก:** ยอดคงเหลือทุกสินค้าแยกตามสาขา ไฮไลต์สินค้าใกล้หมดและติดลบ
- **บิล:** ค้นหาบิลตามสาขา/วันที่/สถานะ กดที่บิลเพื่อดูรายการสินค้า
- **สาขา:** สร้างสาขา และออก token ใหม่

หน้าเว็บนี้ใช้ดูข้อมูลอย่างเดียว ไม่แก้ราคาและไม่ยกเลิกบิล (ให้ทำที่เครื่องหน้าร้าน)

ถ้าฐานข้อมูลสร้างไว้ก่อนมีหน้าเว็บนี้ ให้รันคำสั่งนี้ครั้งเดียว:

```bash
bunx wrangler d1 execute packpos --remote --file=db/migrations/001-last-seen.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/002-admin-users.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/003-devices.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/004-shop-accounts.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/005-sale-discount-note.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/006-license.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/007-product-barcode.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/008-multi-store-users-and-products.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/009-staff-accounts.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/010-device-branch-switch.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/011-shifts.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/012-product-category-image-mixed-payment.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/013-refund-shift-and-indexes.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/014-shift-actual-transfer.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/015-shift-time-edits.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/016-display-name.sql
bunx wrangler d1 execute packpos --remote --file=db/migrations/018-product-costs.sql
```

**`013` ต้องรันก่อน deploy Worker รุ่น 2.0.9 และ `014` ต้องรันก่อน deploy Worker รุ่นที่นับยอดตามรอบทำงาน** ไม่งั้น push/pull ของทุกร้านจะล้ม

**`015` และ `016` ต้องรันก่อน deploy Worker รุ่นที่มีหน้าชั่วโมงและชื่อที่แสดง** ไม่งั้น pull ของทุกร้าน หน้าชั่วโมง และการลบสาขาจะล้ม

**`018` ต้องรันก่อน deploy Worker รุ่นที่มีหน้ากำไร** ไม่งั้นหน้ากำไรและการลบสาขาจะล้ม (`017` เป็นของระบบเงินเข้า-ออกลิ้นชัก อยู่คนละ branch)

รันเฉพาะไฟล์ที่ฐานข้อมูลนั้นยังไม่เคยรัน ตรวจคอลัมน์ที่มีอยู่ก่อนด้วย:

```bash
bunx wrangler d1 execute packpos --remote --command "SELECT name FROM pragma_table_info('products')"
```

## สร้างสาขา (ได้ token ของสาขา)

สร้างจากหน้าเว็บเจ้าของ (แท็บ "สาขา") ได้เลย หรือใช้คำสั่ง:

```bash
curl -X POST https://packpos-sync.<ชื่อบัญชี>.workers.dev/api/admin/shops \
  -H "Authorization: Bearer <ADMIN_TOKEN>" -H "content-type: application/json" \
  -d '{"code":"SM","name":"Flash สายไหม88"}'
```

- `code` = รหัสสาขา A-Z/0-9 ยาว 2-6 ตัว ใช้นำหน้าเลขบิล เช่น `SM1-R-000001`
- `name` = ชื่อสาขา ใช้เป็นชื่อหัวใบเสร็จเริ่มต้น
- **token แสดงครั้งเดียว** server เก็บแค่ hash ให้จดไว้ แล้วนำไปใส่ในโปรแกรม: ตั้งค่า → ฐานข้อมูลกลาง

คำสั่งอื่น:

```bash
# ดูรายชื่อสาขา
curl https://.../api/admin/shops -H "Authorization: Bearer <ADMIN_TOKEN>"
# ออก token ใหม่ให้สาขา (token เก่าใช้ไม่ได้ทันที)
curl -X POST https://.../api/admin/shops/SM/token -H "Authorization: Bearer <ADMIN_TOKEN>"
```

## ทดสอบในเครื่อง

```bash
echo "ADMIN_TOKEN=dev-admin-token" > .dev.vars
bun run db:init:local
bun run build:web
bun run dev
```

ได้ server ที่ `http://127.0.0.1:8787` (ถ้าแก้หน้าเว็บ React แบบ live reload ให้รัน `bun run dev:web` คู่กันที่ `http://localhost:5173`)

## หลักการ sync

| ตาราง | ขอบเขต | วิธีรวมข้อมูล |
|---|---|---|
| `products` | ใช้ร่วมทุกสาขา | แก้ล่าสุดชนะ (`updated_at`) |
| `shop_settings` | ต่อสาขา (ชื่อหัวใบ ที่อยู่ พนักงาน) | แก้ล่าสุดชนะ |
| `sales` | ต่อสาขา | แก้ล่าสุดชนะ (ใช้ตอนยกเลิกบิล) |
| `sale_items`, `movements` | ต่อสาขา | เพิ่มอย่างเดียว |

- เครื่องของพนักงาน (`staff`) เพิ่มบิล กะ รับเข้า และเบิกออกได้ แถวที่แก้สินค้า ตั้งค่าร้าน ยกเลิกบิล หรือปรับยอดจะถูกข้าม แล้ว pull ส่งค่าของ server กลับไปทับ
- ลบรายการสต๊อกจากหน้าเว็บ = เพิ่มรายการ `ADJUST` กลับยอด (`id` = `rev-<id เดิม>`) ทุกเครื่องจึงได้ยอดตรงกัน
- สต๊อกของแต่ละสาขา = ผลรวม `movements` ของสาขานั้น จึงรวมจากหลายเครื่องได้โดยไม่ชนกัน
- ถ้าหลายเครื่องในสาขาเดียวกันขายพร้อมกันตอนออฟไลน์ สต๊อกอาจติดลบหลัง sync (ไม่ห้ามขาย)
