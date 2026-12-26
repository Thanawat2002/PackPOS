//! สำรองฐานข้อมูลอัตโนมัติวันละไฟล์ เก็บไว้ในโฟลเดอร์ `backups` ข้างฐานข้อมูล

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

const KEEP: usize = 7;
const PREFIX: &str = "packpos-auto-";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BackupInfo {
    pub dir: String,
    /// วันที่ของไฟล์ล่าสุด "YYYY-MM-DD"
    pub latest: Option<String>,
    pub count: usize,
}

pub fn backup_dir(db_path: &Path) -> PathBuf {
    db_path.with_file_name("backups")
}

/// ชื่อไฟล์มีรหัสสาขา เพื่อไม่ให้การย้ายสาขาไปลบไฟล์ของสาขาเดิม
fn prefix_of(shop_code: &str) -> String {
    let code: String = shop_code.chars().filter(char::is_ascii_alphanumeric).collect();
    format!("{PREFIX}{code}-")
}

/// วันที่ในชื่อไฟล์ หรือ None ถ้าไม่ใช่ไฟล์สำรองอัตโนมัติของสาขานี้
fn day_of<'a>(name: &'a str, prefix: &str) -> Option<&'a str> {
    let day = name.strip_prefix(prefix)?.strip_suffix(".db")?;
    let shape = day.len() == 10
        && day.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() });
    shape.then_some(day)
}

/// วันที่ของไฟล์สำรองที่มี เรียงจากเก่าไปใหม่
fn days(dir: &Path, prefix: &str) -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| day_of(&e.file_name().to_string_lossy(), prefix).map(str::to_string))
        .collect();
    out.sort();
    out
}

pub fn info(db_path: &Path, shop_code: &str) -> BackupInfo {
    let dir = backup_dir(db_path);
    let found = days(&dir, &prefix_of(shop_code));
    BackupInfo { dir: dir.display().to_string(), latest: found.last().cloned(), count: found.len() }
}

/// สำรองถ้าวันนี้ยังไม่มีไฟล์ คืน true เมื่อสร้างไฟล์ใหม่
/// ใช้ connection แยก หน้าขายจึงไม่ต้องรอ ผู้เรียกต้องถือ sync_lock กันไฟล์ถูกลบตอนออกจากระบบหรือกู้คืน
pub fn run_daily(db_path: &Path, shop_code: &str, today: &str) -> Result<bool, String> {
    let dir = backup_dir(db_path);
    let prefix = prefix_of(shop_code);
    let dest = dir.join(format!("{prefix}{today}.db"));
    if dest.exists() {
        return Ok(false);
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("สร้างโฟลเดอร์สำรองไม่ได้: {e}"))?;

    // เขียนลงไฟล์ชั่วคราวก่อน ไฟดับกลางทางจะได้ไม่เหลือไฟล์ครึ่งเดียวที่ดูเหมือนสำรองเสร็จแล้ว
    let tmp = dir.join(format!("{prefix}{today}.tmp"));
    let made = write_copy(db_path, &tmp).and_then(|_| std::fs::rename(&tmp, &dest).map_err(|e| e.to_string()));
    if let Err(e) = made {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("สำรองข้อมูลอัตโนมัติไม่สำเร็จ: {e}"));
    }

    // ลบไฟล์เก่าหลังไฟล์ใหม่สำเร็จแล้วเท่านั้น
    let found = days(&dir, &prefix);
    for day in &found[..found.len().saturating_sub(KEEP)] {
        let _ = std::fs::remove_file(dir.join(format!("{prefix}{day}.db")));
    }
    Ok(true)
}

fn write_copy(src: &Path, tmp: &Path) -> Result<(), String> {
    if tmp.exists() {
        std::fs::remove_file(tmp).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open_with_flags(src, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(|e| e.to_string())?;
    conn.execute("VACUUM INTO ?1", [tmp.to_string_lossy().as_ref()]).map_err(|e| e.to_string())?;
    let copy = Connection::open_with_flags(tmp, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let check: String = copy.query_row("PRAGMA quick_check", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if check == "ok" { Ok(()) } else { Err(check) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn setup() -> (Temp, Db) {
        let dir = std::env::temp_dir().join(format!("packpos-backup-{}", uuid::Uuid::new_v4()));
        let db = Db::open(dir.join("stock.db")).unwrap();
        db.set_local("shop_id", "s1").unwrap();
        db.set_local("shop_code", "BP").unwrap();
        (Temp(dir), db)
    }

    #[test]
    fn makes_one_restorable_file_per_day() {
        let (_t, mut db) = setup();
        db.set_local("printer", "before").unwrap();
        db.save_staff(vec!["ก่อนสำรอง".into()]).unwrap();
        assert!(run_daily(&db.path, "BP", "2026-12-27").unwrap());
        assert!(!run_daily(&db.path, "BP", "2026-12-27").unwrap());
        assert_eq!(info(&db.path, "BP").latest.as_deref(), Some("2026-12-27"));

        let file = backup_dir(&db.path).join("packpos-auto-BP-2026-12-27.db");
        // ล้างคิวรอส่งเพื่อให้กู้คืนได้
        let batch = db.take_pending(100).unwrap();
        db.ack_pending(batch.max_seq).unwrap();
        db.save_staff(vec!["หลังสำรอง".into()]).unwrap();
        let batch = db.take_pending(100).unwrap();
        db.ack_pending(batch.max_seq).unwrap();
        db.restore_from(&file).unwrap();
        assert_eq!(db.list_staff(), vec!["ก่อนสำรอง".to_string()]);
        assert!(file.exists());
    }

    #[test]
    fn keeps_seven_days_and_never_touches_other_files() {
        let (_t, db) = setup();
        for d in 10..19 {
            run_daily(&db.path, "BP", &format!("2026-12-{d}")).unwrap();
        }
        let dir = backup_dir(&db.path);
        std::fs::write(dir.join("packpos-auto-BP-สำคัญ.db"), "x").unwrap();
        run_daily(&db.path, "SM", "2026-12-01").unwrap();
        run_daily(&db.path, "BP", "2026-12-19").unwrap();
        let i = info(&db.path, "BP");
        assert_eq!((i.count, i.latest.as_deref()), (7, Some("2026-12-19")));
        assert!(!dir.join("packpos-auto-BP-2026-12-12.db").exists());
        assert!(dir.join("packpos-auto-BP-2026-12-13.db").exists());
        assert!(dir.join("packpos-auto-BP-สำคัญ.db").exists());
        assert_eq!(info(&db.path, "SM").count, 1);
    }

    #[test]
    fn failure_keeps_old_files_and_leaves_no_partial_file() {
        let (_t, db) = setup();
        for d in 10..17 {
            run_daily(&db.path, "BP", &format!("2026-12-{d}")).unwrap();
        }
        let dir = backup_dir(&db.path);
        let broken = db.path.with_file_name("broken.db");
        std::fs::write(&broken, vec![b'x'; 8192]).unwrap();
        assert!(run_daily(&broken, "BP", "2026-12-17").is_err());
        assert_eq!(info(&db.path, "BP").count, 7);
        assert!(!dir.join("packpos-auto-BP-2026-12-17.tmp").exists());
    }

    #[test]
    fn sales_can_be_saved_while_a_copy_is_open() {
        let (_t, db) = setup();
        let reader = Connection::open(&db.path).unwrap();
        reader.execute_batch("BEGIN; SELECT COUNT(*) FROM settings;").unwrap();
        db.set_local("printer", "p").unwrap();
        assert_eq!(db.get_local("printer", ""), "p");
    }
}
