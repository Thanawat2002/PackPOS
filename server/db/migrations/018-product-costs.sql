-- ต้นทุนต่อหน่วยของสินค้า มีผลตั้งแต่ effective_from จนกว่าจะมีต้นทุนใหม่กว่า
-- แยกจาก products เพราะข้อมูลสินค้าถูก sync ไปทุกเครื่อง รวมถึงเครื่องพนักงาน
-- ต้องรันก่อน deploy Worker รุ่นนี้ (Worker รุ่นเดิมใช้งานต่อได้หลังรัน)
CREATE TABLE IF NOT EXISTS product_costs (
  product_id TEXT NOT NULL,
  effective_from TEXT NOT NULL,     -- YYYY-MM-DD
  shop_id TEXT NOT NULL,
  cost REAL NOT NULL,
  edited_by TEXT NOT NULL,
  edited_at TEXT NOT NULL,
  PRIMARY KEY (product_id, effective_from)
);
CREATE INDEX IF NOT EXISTS idx_product_costs_shop ON product_costs(shop_id);
