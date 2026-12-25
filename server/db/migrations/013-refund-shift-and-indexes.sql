-- กะที่คืนเงินบิลซึ่งยกเลิกหลังปิดกะ + index ที่ขาด (มากับแอป 2.0.9)
-- ต้องรันก่อน deploy Worker รุ่นนี้ ไม่งั้น push/pull ของทุกร้านจะล้ม (Worker รุ่นเดิมใช้งานต่อได้หลังรัน)
ALTER TABLE sales ADD COLUMN void_shift_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_sales_void_shift ON sales(void_shift_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_movements_created ON movements(shop_id, created_at);
