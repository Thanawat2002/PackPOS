use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::db::Db;

const DAY_MS: i64 = 86_400_000;
const WARN_DAYS: i64 = 7;
const GRACE_DAYS: i64 = 3;
const MAX_CLOCK_BACK_MS: i64 = DAY_MS;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerLicensePayload {
    pub plan: String,
    pub expires_at: Option<String>,
    pub max_devices: Option<i64>,
    pub server_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicenseStatus {
    pub loaded: bool,
    pub state: String, // active | expiring | grace | expired | suspended | clock_tampered
    pub plan: String,
    pub expires_at: Option<String>,
    pub max_devices: i64,
    pub days_left: Option<i64>,
    pub grace_left: Option<i64>,
    pub read_only: bool,
}

fn default_unloaded() -> LicenseStatus {
    LicenseStatus {
        loaded: false,
        state: "active".to_string(),
        plan: "LIFETIME".to_string(),
        expires_at: None,
        max_devices: 5,
        days_left: None,
        grace_left: None,
        read_only: false,
    }
}

pub fn save_license(db: &Db, lic: &serde_json::Value) {
    if lic.get("plan").and_then(|v| v.as_str()).is_none() {
        return;
    }
    if let Ok(raw) = serde_json::to_string(lic) {
        let _ = db.set_local("license_json", &raw);
    }
    let now = Utc::now().timestamp_millis();
    let srv = lic
        .get("server_time")
        .and_then(|v| v.as_str())
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let best = now.max(srv);
    let _ = db.set_local("license_last_time", &best.to_string());
}

pub fn get_license_status(db: &Db) -> LicenseStatus {
    let raw = db.get_local("license_json", "");
    if raw.is_empty() {
        return default_unloaded();
    }
    let lic: ServerLicensePayload = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return default_unloaded(),
    };

    let plan = if lic.plan.is_empty() {
        "LIFETIME".to_string()
    } else {
        lic.plan
    };
    let max_devices = lic.max_devices.unwrap_or(5).max(1);

    let mut base = LicenseStatus {
        loaded: true,
        state: "active".to_string(),
        plan: plan.clone(),
        expires_at: lic.expires_at.clone(),
        max_devices,
        days_left: None,
        grace_left: None,
        read_only: false,
    };

    if plan == "SUSPENDED" {
        base.state = "suspended".to_string();
        base.read_only = true;
        return base;
    }
    let exp_str = match &lic.expires_at {
        Some(s) if !s.is_empty() && plan != "LIFETIME" => s,
        _ => return base,
    };

    let now = Utc::now().timestamp_millis();
    let last = db
        .get_local("license_last_time", "0")
        .parse::<i64>()
        .unwrap_or(0);
    if last > 0 && now + MAX_CLOCK_BACK_MS < last {
        base.state = "clock_tampered".to_string();
        base.read_only = true;
        return base;
    }
    if now > last {
        let _ = db.set_local("license_last_time", &now.to_string());
    }

    let exp = match DateTime::parse_from_rfc3339(exp_str) {
        Ok(dt) => dt.timestamp_millis(),
        Err(_) => return base,
    };

    let ms_left = exp - now;
    if ms_left > WARN_DAYS * DAY_MS {
        base.state = "active".to_string();
        base.days_left = Some((ms_left as f64 / DAY_MS as f64).ceil() as i64);
        base.read_only = false;
    } else if ms_left >= 0 {
        base.state = "expiring".to_string();
        base.days_left = Some(((ms_left as f64 / DAY_MS as f64).ceil() as i64).max(1));
        base.read_only = false;
    } else if ms_left >= -GRACE_DAYS * DAY_MS {
        base.state = "grace".to_string();
        base.grace_left =
            Some((((GRACE_DAYS * DAY_MS + ms_left) as f64 / DAY_MS as f64).ceil() as i64).max(1));
        base.read_only = false;
    } else {
        base.state = "expired".to_string();
        base.read_only = true;
    }

    base
}

pub fn assert_writable(db: &Db) -> Result<(), String> {
    let st = get_license_status(db);
    if !st.read_only {
        return Ok(());
    }
    match st.state.as_str() {
        "suspended" => Err("สิทธิ์การใช้งานสาขานี้ถูกระงับชั่วคราว กรุณาติดต่อผู้ดูแล".to_string()),
        "clock_tampered" => Err(
            "เวลาในเครื่องไม่ถูกต้อง กรุณาปรับเวลาให้ตรงและเชื่อมต่ออินเทอร์เน็ตเพื่อตรวจสอบสิทธิ์"
                .to_string(),
        ),
        _ => Err("สิทธิ์การใช้งานหมดอายุแล้ว กรุณาต่ออายุก่อนทำรายการ".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;
    use serde_json::json;
    use std::path::PathBuf;
    use uuid::Uuid;

    fn temp_db() -> (Db, PathBuf) {
        let path = std::env::temp_dir().join(format!("packpos-lic-{}.db", Uuid::new_v4()));
        let db = Db::open(path.clone()).expect("open temp db");
        (db, path)
    }

    fn cleanup(path: &PathBuf) {
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", path.display()));
        }
    }

    #[test]
    fn test_license_states_and_write_guards() {
        let (db, path) = temp_db();

        // LIFETIME -> active & writable
        save_license(&db, &json!({ "plan": "LIFETIME", "max_devices": 5 }));
        let st = get_license_status(&db);
        assert_eq!(st.state, "active");
        assert!(!st.read_only);
        assert!(assert_writable(&db).is_ok());

        // MONTHLY active (20 days left)
        let future = (Utc::now() + Duration::days(20)).to_rfc3339();
        save_license(&db, &json!({ "plan": "MONTHLY", "expires_at": future }));
        let st = get_license_status(&db);
        assert_eq!(st.state, "active");
        assert!(!st.read_only);

        // Expiring soon (3 days left)
        let soon = (Utc::now() + Duration::days(3)).to_rfc3339();
        save_license(&db, &json!({ "plan": "MONTHLY", "expires_at": soon }));
        let st = get_license_status(&db);
        assert_eq!(st.state, "expiring");
        assert!(!st.read_only);

        // Grace period (1 day past expiry -> still writable)
        let grace = (Utc::now() - Duration::days(1)).to_rfc3339();
        save_license(&db, &json!({ "plan": "MONTHLY", "expires_at": grace }));
        let st = get_license_status(&db);
        assert_eq!(st.state, "grace");
        assert!(!st.read_only);
        assert!(assert_writable(&db).is_ok());

        // Expired (>3 days past expiry -> read_only)
        let expired = (Utc::now() - Duration::days(5)).to_rfc3339();
        save_license(&db, &json!({ "plan": "MONTHLY", "expires_at": expired }));
        let st = get_license_status(&db);
        assert_eq!(st.state, "expired");
        assert!(st.read_only);
        assert!(assert_writable(&db).is_err());

        // Suspended -> read_only
        save_license(&db, &json!({ "plan": "SUSPENDED" }));
        let st = get_license_status(&db);
        assert_eq!(st.state, "suspended");
        assert!(st.read_only);
        assert!(assert_writable(&db).is_err());

        // Clock tampered (last_time 3 days in the future -> read_only)
        save_license(&db, &json!({ "plan": "MONTHLY", "expires_at": future }));
        let far_future_ms = (Utc::now() + Duration::days(3)).timestamp_millis();
        db.set_local("license_last_time", &far_future_ms.to_string())
            .unwrap();
        let st = get_license_status(&db);
        assert_eq!(st.state, "clock_tampered");
        assert!(st.read_only);
        assert!(assert_writable(&db).is_err());

        cleanup(&path);
    }
}
