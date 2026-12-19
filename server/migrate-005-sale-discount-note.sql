-- เพิ่มคอลัมน์ส่วนลดท้ายบิลและหมายเหตุในตาราง sales
ALTER TABLE sales ADD COLUMN discount REAL NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN note TEXT NOT NULL DEFAULT '';
