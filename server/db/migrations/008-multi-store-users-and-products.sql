-- แยกสิทธิ์บัญชีลูกค้าผูกได้หลายร้าน (many-to-many) + แยกสินค้าตามร้าน (shop_id)

CREATE TABLE IF NOT EXISTS user_shops (
  username TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (username, shop_id)
);
CREATE INDEX IF NOT EXISTS idx_user_shops_shop ON user_shops(shop_id);

-- ย้ายข้อมูลบัญชีสาขาเดิมจาก admin_users.shop_id เข้า user_shops
INSERT OR IGNORE INTO user_shops (username, shop_id)
SELECT username, shop_id FROM admin_users WHERE shop_id IS NOT NULL AND shop_id != '';

-- แยกสินค้าตามแต่ละร้าน (Flash / ร้านกระท่อม ฯลฯ ไม่ปนกัน)
ALTER TABLE products ADD COLUMN shop_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_products_shop_seq ON products(shop_id, seq);

-- ผูกสินค้าเก่าที่มีอยู่เดิมเข้ากับร้านที่มี movement ของสินค้านั้น (หรือร้านแรกในระบบ)
UPDATE products
SET shop_id = COALESCE(
  (SELECT m.shop_id FROM movements m WHERE m.product_id = products.id LIMIT 1),
  (SELECT s.id FROM shops s ORDER BY s.created_at ASC LIMIT 1),
  ''
)
WHERE shop_id = '';
