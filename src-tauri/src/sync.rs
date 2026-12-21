use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::db::{Db, OpenShiftInput, ShopInfo, SyncConfig, SYNC_TABLE_NAMES};
use crate::license::{self, LicenseStatus};

const DEFAULT_SERVER_URL: &str = "https://packpos-sync.fippo.workers.dev";
const PUSH_BATCH: i64 = 200;

pub fn server_url() -> String {
    std::env::var("PACKPOS_SERVER")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_SERVER_URL.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncStatus {
    pub state: String, // off | syncing | ok | offline | error
    pub pending: i64,
    pub last_sync: String,
    pub error: String,
    pub username: String,
    pub account_role: String,
    pub shop: Option<ShopInfo>,
    pub license: LicenseStatus,
    pub changed: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoginCreds {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ConnectInput {
    pub username: String,
    pub password: String,
    pub shop_code: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConnectResult {
    pub id: String,
    pub code: String,
    pub name: String,
    pub device_no: i64,
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

async fn api_call(
    base_url: &str,
    token: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, (bool, String)> {
    let base = base_url.trim().trim_end_matches('/');
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err((false, "URL ต้องขึ้นต้นด้วย http:// หรือ https://".to_string()));
    }
    let client = http_client().map_err(|e| (false, e))?;
    let url = format!("{base}/api{path}");
    let mut req = if body.is_some() {
        client.post(&url)
    } else {
        client.get(&url)
    };
    req = req.header("x-app-version", env!("CARGO_PKG_VERSION"));
    if !token.is_empty() {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    if let Some(b) = body {
        req = req.json(&b);
    }
    let res = req
        .send()
        .await
        .map_err(|_| (true, "เชื่อมต่ออินเทอร์เน็ตไม่ได้".to_string()))?;
    let status = res.status();
    let data: Value = res.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() || !data.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let msg = data
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("ไม่สามารถเชื่อมต่อระบบได้")
            .to_string();
        return Err((false, msg));
    }
    Ok(data)
}

pub fn build_status(db: &Db, state: &str, error: &str, changed: bool) -> SyncStatus {
    let cfg = db.get_sync_config();
    let configured = !cfg.server_url.is_empty() && !cfg.token.is_empty() && !cfg.shop_id.is_empty();
    SyncStatus {
        state: if configured {
            state.to_string()
        } else {
            "off".to_string()
        },
        pending: db.pending_count(),
        last_sync: cfg.last_sync,
        error: error.to_string(),
        username: cfg.logged_in_user,
        account_role: cfg.account_role,
        shop: if cfg.shop_id.is_empty() {
            None
        } else {
            Some(ShopInfo {
                id: cfg.shop_id,
                code: cfg.shop_code,
                name: cfg.shop_label,
            })
        },
        license: license::get_license_status(db),
        changed,
    }
}

pub fn emit_status(app: &AppHandle, status: &SyncStatus) {
    let _ = app.emit("sync:status", status);
}

pub async fn list_shops(creds: LoginCreds) -> Result<Vec<ShopInfo>, String> {
    let data = api_call(
        &server_url(),
        "",
        "/device/login",
        Some(json!({ "username": creds.username, "password": creds.password })),
    )
    .await
    .map_err(|(_, msg)| msg)?;
    let shops: Vec<ShopInfo> = serde_json::from_value(data["shops"].clone())
        .map_err(|e| format!("อ่านรายชื่อสาขาไม่สำเร็จ: {e}"))?;
    Ok(shops)
}

fn device_info() -> (String, String) {
    let name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| std::env::consts::OS.to_string());
    let platform = format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH);
    (name, platform)
}

pub async fn connect(
    db: &Arc<Mutex<Db>>,
    app: &AppHandle,
    input: ConnectInput,
) -> Result<ConnectResult, String> {
    if input.username.trim().is_empty() || input.password.is_empty() {
        return Err("กรุณากรอกชื่อผู้ใช้และรหัสผ่าน".to_string());
    }
    if input.shop_code.trim().is_empty() {
        return Err("เลือกสาขา".to_string());
    }

    let (device_id, prev_shop_id, prev_shop_code) = {
        let guard = db.lock().map_err(|_| "DB lock error")?;
        let cur = guard.get_sync_config();
        let switching = !cur.shop_code.is_empty() && cur.shop_code != input.shop_code;
        if switching {
            let pending = guard.pending_count();
            if pending > 0 {
                return Err(format!(
                    "ยังมีข้อมูลของสาขา {} ({}) รอซิงค์อยู่ {} รายการ กรุณาเชื่อมต่อสาขาเดิมเพื่อซิงค์ให้เสร็จก่อนเปลี่ยนสาขา",
                    cur.shop_label, cur.shop_code, pending
                ));
            }
        }
        let id = if cur.device_id.is_empty() {
            let id = Uuid::new_v4().to_string();
            guard.set_local("device_id", &id)?;
            id
        } else {
            cur.device_id
        };
        (id, cur.shop_id, cur.shop_code)
    };

    let (device_name, platform) = device_info();
    let srv = server_url();
    let res = api_call(
        &srv,
        "",
        "/device/login",
        Some(json!({
            "username": input.username,
            "password": input.password,
            "shop_code": input.shop_code,
            "device_id": device_id,
            "device_name": device_name,
            "platform": platform,
        })),
    )
    .await
    .map_err(|(_, msg)| msg)?;

    let token = res["token"]
        .as_str()
        .ok_or_else(|| "ไม่ได้รับ token จากเซิร์ฟเวอร์".to_string())?;
    let device_no = res["device_no"].as_i64().unwrap_or(1);
    let shop: ShopInfo =
        serde_json::from_value(res["shop"].clone()).map_err(|e| e.to_string())?;

    let logged_user = res["username"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| input.username.trim().to_lowercase());
    let account_role = res["account_role"].as_str().unwrap_or("").to_string();

    {
        let guard = db.lock().map_err(|_| "DB lock error")?;
        let switching = (!prev_shop_id.is_empty() && prev_shop_id != shop.id)
            || (!prev_shop_code.is_empty() && prev_shop_code != shop.code);
        if switching {
            let backup_path = std::path::PathBuf::from(format!("{}.before-switch", guard.path.display()));
            let _ = guard.backup(&backup_path);
            guard.reset_for_branch_switch()?;
        }
        guard.set_local("server_url", &srv)?;
        guard.set_local("token", token)?;
        guard.set_local("device_no", &device_no.to_string())?;
        guard.set_local("logged_in_user", &logged_user)?;
        guard.set_local("account_role", &account_role)?;
        guard.set_local("last_error", "")?;
        if let Some(lic) = res.get("license") {
            license::save_license(&guard, lic);
        }
        guard.attach_shop(&shop)?;
    }

    let _ = sync_now(db, app).await;

    // เริ่มบันทึกเวลาเข้างาน (Work Log) อัตโนมัติทันทีตั้งแต่เข้าสู่ระบบ
    if !logged_user.is_empty() {
        let auto_opened = {
            if let Ok(guard) = db.lock() {
                if license::assert_writable(&guard).is_ok()
                    && guard.get_active_shift().ok().flatten().is_none()
                {
                    guard
                        .open_shift(OpenShiftInput {
                            staff: logged_user.clone(),
                            opening_cash: Some(0.0),
                            note: Some(String::new()),
                        })
                        .is_ok()
                } else {
                    false
                }
            } else {
                false
            }
        };
        if auto_opened {
            let _ = sync_now(db, app).await;
        }
    }

    Ok(ConnectResult {
        id: shop.id,
        code: shop.code,
        name: shop.name,
        device_no,
    })
}

pub async fn refresh_license(db: &Arc<Mutex<Db>>, app: &AppHandle) -> Result<LicenseStatus, String> {
    let cfg = {
        let guard = db.lock().map_err(|_| "DB lock error")?;
        let c = guard.get_sync_config();
        if c.server_url.is_empty() || c.token.is_empty() || c.shop_id.is_empty() {
            return Ok(license::get_license_status(&guard));
        }
        c
    };
    let res = api_call(&cfg.server_url, &cfg.token, "/me", None)
        .await
        .map_err(|(_, msg)| msg)?;
    let (st, sync_st) = {
        let guard = db.lock().map_err(|_| "DB lock error")?;
        if let Some(u) = res["username"].as_str().filter(|s| !s.trim().is_empty()) {
            let _ = guard.set_local("logged_in_user", u.trim());
        }
        if let Some(role) = res["account_role"].as_str().filter(|s| !s.trim().is_empty()) {
            let _ = guard.set_local("account_role", role.trim());
        }
        if let Some(lic) = res.get("license") {
            license::save_license(&guard, lic);
        }
        (
            license::get_license_status(&guard),
            build_status(&guard, "ok", "", false),
        )
    };
    emit_status(app, &sync_st);
    Ok(st)
}

pub async fn delete_movement_remote(db: &Arc<Mutex<Db>>, id: &str) -> Result<(), String> {
    let cfg = {
        let guard = db.lock().map_err(|_| "DB lock error")?;
        guard.get_sync_config()
    };
    if cfg.server_url.is_empty() || cfg.token.is_empty() || cfg.shop_id.is_empty() {
        return Ok(());
    }
    let base = cfg.server_url.trim().trim_end_matches('/');
    let client = http_client()?;
    let url = format!("{base}/api/movements/{id}");
    let res = client
        .delete(&url)
        .header("x-app-version", env!("CARGO_PKG_VERSION"))
        .header("authorization", format!("Bearer {}", cfg.token))
        .send()
        .await
        .map_err(|_| "เชื่อมต่ออินเทอร์เน็ตไม่ได้ (ต้องออนไลน์เพื่อลบข้อมูลบนเซิร์ฟเวอร์ด้วย)".to_string())?;
    let status = res.status();
    let data: Value = res.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() || !data.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let msg = data
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("ลบรายการบนเซิร์ฟเวอร์ไม่สำเร็จ")
            .to_string();
        return Err(msg);
    }
    Ok(())
}

pub async fn redeem_license(
    db: &Arc<Mutex<Db>>,
    app: &AppHandle,
    code: String,
) -> Result<LicenseStatus, String> {
    let cfg = {
        let guard = db.lock().map_err(|_| "DB lock error")?;
        let c = guard.get_sync_config();
        if c.server_url.is_empty() || c.token.is_empty() || c.shop_id.is_empty() {
            return Err("ยังไม่ได้เชื่อมต่อสาขา".to_string());
        }
        c
    };
    let res = api_call(
        &cfg.server_url,
        &cfg.token,
        "/license/redeem",
        Some(json!({ "code": code })),
    )
    .await
    .map_err(|(_, msg)| msg)?;
    let (st, sync_st) = {
        let guard = db.lock().map_err(|_| "DB lock error")?;
        if let Some(u) = res["username"].as_str().filter(|s| !s.trim().is_empty()) {
            let _ = guard.set_local("logged_in_user", u.trim());
        }
        if let Some(role) = res["account_role"].as_str().filter(|s| !s.trim().is_empty()) {
            let _ = guard.set_local("account_role", role.trim());
        }
        if let Some(lic) = res.get("license") {
            license::save_license(&guard, lic);
        }
        (
            license::get_license_status(&guard),
            build_status(&guard, "ok", "", false),
        )
    };
    emit_status(app, &sync_st);
    Ok(st)
}

async fn push_all(db: &Arc<Mutex<Db>>, cfg: &SyncConfig) -> Result<(), (bool, String)> {
    loop {
        let batch = {
            let guard = db.lock().map_err(|_| (false, "DB lock error".to_string()))?;
            guard.take_pending(PUSH_BATCH).map_err(|e| (false, e))?
        };
        if batch.count == 0 {
            return Ok(());
        }
        if !batch.changes.is_empty() {
            api_call(
                &cfg.server_url,
                &cfg.token,
                "/push",
                Some(json!({ "changes": batch.changes })),
            )
            .await?;
        }
        let guard = db.lock().map_err(|_| (false, "DB lock error".to_string()))?;
        guard.ack_pending(batch.max_seq).map_err(|e| (false, e))?;
    }
}

async fn pull_all(db: &Arc<Mutex<Db>>, cfg: &SyncConfig) -> Result<bool, (bool, String)> {
    let mut changed = false;
    loop {
        let cursors: Map<String, Value> = {
            let guard = db.lock().map_err(|_| (false, "DB lock error".to_string()))?;
            SYNC_TABLE_NAMES
                .iter()
                .map(|t| ((*t).to_string(), json!(guard.get_cursor(t))))
                .collect()
        };
        let res = api_call(
            &cfg.server_url,
            &cfg.token,
            "/pull",
            Some(json!({ "cursors": cursors })),
        )
        .await?;

        {
            let guard = db.lock().map_err(|_| (false, "DB lock error".to_string()))?;
            if let Some(u) = res["username"].as_str().filter(|s| !s.trim().is_empty()) {
                let _ = guard.set_local("logged_in_user", u.trim());
            }
            if let Some(lic) = res.get("license") {
                license::save_license(&guard, lic);
            }
            if let Some(ch) = res.get("changes").and_then(|v| v.as_object()) {
                if guard.apply_pulled(ch).map_err(|e| (false, e))? {
                    changed = true;
                }
            }
            if let Some(cs) = res.get("cursors").and_then(|v| v.as_object()) {
                for (t, v) in cs {
                    if let Some(n) = v.as_i64() {
                        guard.set_cursor(t, n).map_err(|e| (false, e))?;
                    }
                }
            }
        }
        if !res.get("more").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Ok(changed);
        }
    }
}

pub async fn sync_now(db: &Arc<Mutex<Db>>, app: &AppHandle) -> SyncStatus {
    let cfg = {
        let guard = match db.lock() {
            Ok(g) => g,
            Err(_) => {
                return SyncStatus {
                    state: "error".into(),
                    pending: 0,
                    last_sync: "".into(),
                    error: "DB lock error".into(),
                    username: "".into(),
                    account_role: "".into(),
                    shop: None,
                    license: LicenseStatus {
                        loaded: false,
                        state: "active".into(),
                        plan: "LIFETIME".into(),
                        expires_at: None,
                        max_devices: 5,
                        days_left: None,
                        grace_left: None,
                        read_only: false,
                    },
                    changed: false,
                };
            }
        };
        let c = guard.get_sync_config();
        if c.server_url.is_empty() || c.token.is_empty() || c.shop_id.is_empty() {
            let st = build_status(&guard, "off", "", false);
            emit_status(app, &st);
            return st;
        }
        let syncing = build_status(&guard, "syncing", "", false);
        emit_status(app, &syncing);
        c
    };

    let result = async {
        push_all(db, &cfg).await?;
        pull_all(db, &cfg).await
    }
    .await;

    let final_status = {
        let guard = db.lock().unwrap();
        match result {
            Ok(changed) => {
                let now = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                let _ = guard.set_local("last_sync", &now);
                let _ = guard.set_local("last_error", "");
                build_status(&guard, "ok", "", changed)
            }
            Err((offline, msg)) => {
                let _ = guard.set_local("last_error", &msg);
                build_status(&guard, if offline { "offline" } else { "error" }, &msg, false)
            }
        }
    };
    emit_status(app, &final_status);
    final_status
}
