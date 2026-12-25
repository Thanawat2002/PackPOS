-- หมวดหมู่และรูปสินค้า + ยอดแยกเงินสด/โอนของบิลที่จ่ายผสม (มากับแอป 2.0.7)
-- รันเฉพาะฐานข้อมูลที่ยังไม่มีคอลัมน์เหล่านี้ (ถ้ามีแล้วจะขึ้น duplicate column name)
-- ตรวจก่อนรัน: SELECT name FROM pragma_table_info('products');
ALTER TABLE products ADD COLUMN category TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN image TEXT NOT NULL DEFAULT '';
ALTER TABLE sales ADD COLUMN cash_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN transfer_amount REAL NOT NULL DEFAULT 0;
