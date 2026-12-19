-- สำหรับฐานข้อมูลที่สร้างก่อนมีหน้าเว็บเจ้าของ (รันครั้งเดียว)
ALTER TABLE shops ADD COLUMN last_seen TEXT;
