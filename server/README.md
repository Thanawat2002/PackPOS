# PackPOS Sync (Cloudflare Worker + D1)

ฐานข้อมูลกลางสำหรับ sync หลายสาขา โปรแกรมหน้าร้านแต่ละเครื่องเก็บข้อมูลใน SQLite ของตัวเอง (ใช้ได้แม้ออฟไลน์) แล้วเรียก Worker นี้เพื่อส่ง/ดึงข้อมูล

## Deploy ครั้งแรก

ทำในโฟลเดอร์ `server/`

```bash
npm install
npx wrangler login
npx wrangler d1 create box-stock
```

นำ `database_id` ที่ได้ไปใส่ใน `wrangler.toml` แล้วรัน:

```bash
npm run db:init
npx wrangler secret put ADMIN_TOKEN
npm run deploy
```

- `ADMIN_TOKEN` = กุญแจสำรองของเจ้าของระบบ ใช้เรียก `/api/admin/*` ตรงๆ (หน้าเว็บใช้ username/password) ตั้งให้ยาวและเดายาก
- หลัง deploy จะได้ URL เช่น `https://box-stock-sync.<ชื่อบัญชี>.workers.dev`

## หน้าเว็บเจ้าของ

เปิด URL ของ Worker (เช่น `https://box-stock-sync.<ชื่อบัญชี>.workers.dev/`) แล้วเข้าสู่ระบบด้วย username/password

สร้างบัญชี หรือตั้งรหัสผ่านใหม่เมื่อลืม (รันบน Mac ที่ login wrangler ไว้ ระบบจะถามรหัสผ่านแบบไม่แสดงบนจอ):

```bash
npm run add-admin -- owner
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
npx wrangler d1 execute box-stock --remote --file=migrate-001-last-seen.sql
npx wrangler d1 execute box-stock --remote --file=migrate-002-admin-users.sql
npx wrangler d1 execute box-stock --remote --file=migrate-003-devices.sql
npx wrangler d1 execute box-stock --remote --file=migrate-004-shop-accounts.sql
```

## สร้างสาขา (ได้ token ของสาขา)

สร้างจากหน้าเว็บเจ้าของ (แท็บ "สาขา") ได้เลย หรือใช้คำสั่ง:

```bash
curl -X POST https://box-stock-sync.<ชื่อบัญชี>.workers.dev/api/admin/shops \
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
npm run db:init:local
npm run dev
```

ได้ server ที่ `http://127.0.0.1:8787`

## หลักการ sync

| ตาราง | ขอบเขต | วิธีรวมข้อมูล |
|---|---|---|
| `products` | ใช้ร่วมทุกสาขา | แก้ล่าสุดชนะ (`updated_at`) |
| `shop_settings` | ต่อสาขา (ชื่อหัวใบ ที่อยู่ พนักงาน) | แก้ล่าสุดชนะ |
| `sales` | ต่อสาขา | แก้ล่าสุดชนะ (ใช้ตอนยกเลิกบิล) |
| `sale_items`, `movements` | ต่อสาขา | เพิ่มอย่างเดียว |

- สต๊อกของแต่ละสาขา = ผลรวม `movements` ของสาขานั้น จึงรวมจากหลายเครื่องได้โดยไม่ชนกัน
- ถ้าหลายเครื่องในสาขาเดียวกันขายพร้อมกันตอนออฟไลน์ สต๊อกอาจติดลบหลัง sync (ไม่ห้ามขาย)
