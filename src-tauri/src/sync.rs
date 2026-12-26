use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::db::{Db, ShopInfo, SyncConfig, SYNC_TABLE_NAMES};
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
    /// username → ชื่อที่แสดง ของคนในสาขานี้
    pub names: HashMap<String, String>,
    pub account_role: String,
    /// server ไม่รับกุญแจของเครื่องนี้แล้ว ต้อง login ใหม่ (ข้อมูลและบิลที่รอส่งยังอยู่)
    pub auth_required: bool,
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

#[derive(Debug, Clone, Copy, PartialEq)]
enum ErrKind {
    Offline,
    Unauthorized,
    Other,
}

async fn api_call(
    base_url: &str,
    token: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, (ErrKind, String)> {
    let base = base_url.trim().trim_end_matches('/');
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err((ErrKind::Other, "URL ต้องขึ้นต้นด้วย http:// หรือ https://".to_string()));
    }
    let client = http_client().map_err(|e| (ErrKind::Other, e))?;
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
        .map_err(|_| (ErrKind::Offline, "เชื่อมต่ออินเทอร์เน็ตไม่ได้".to_string()))?;
    let status = res.status();
    let data: Value = res.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() || !data.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let msg = data
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("ไม่สามารถเชื่อมต่อระบบได้")
            .to_string();
        let kind = if status == reqwest::StatusCode::UNAUTHORIZED {
            ErrKind::Unauthorized
        } else {
            ErrKind::Other
        };
        return Err((kind, msg));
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
        names: db.display_names(),
        account_role: cfg.account_role,
        auth_required: db.get_local("auth_required", "") == "1",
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
        } else if account_role == "staff" && !guard.is_staff() && guard.has_owner_only_pending()? {
            return Err(
                "เครื่องนี้มีรายการของเจ้าของร้านรอส่งอยู่ กรุณาให้เจ้าของร้านเข้าสู่ระบบก่อน 1 ครั้ง"
                    .to_string(),
            );
        }
        guard.tx(|| {
            if switching {
                guard.reset_for_branch_switch()?;
            }
            guard.set_local("server_url", &srv)?;
            guard.set_local("token", token)?;
            guard.set_local("device_no", &device_no.to_string())?;
            guard.set_local("logged_in_user", &logged_user)?;
            guard.set_local("account_role", &account_role)?;
            guard.set_local("auth_required", "")?;
            guard.set_local("last_error", "")?;
            if let Some(lic) = res.get("license") {
                license::save_license(&guard, lic);
            }
            guard.attach_shop(&shop)
        })?;
    }

    let _ = sync_now(db, app).await;

    // เริ่มบันทึกเวลาเข้างาน (Work Log) ทันทีตั้งแต่เข้าสู่ระบบ และปิดกะที่ผู้ใช้คนก่อนเปิดค้างไว้
    if !logged_user.is_empty() {
        let ready = db.lock().is_ok_and(|guard| {
            license::assert_writable(&guard).is_ok() && guard.ensure_shift("").is_ok()
        });
        if ready {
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

async fn push_all(db: &Arc<Mutex<Db>>, cfg: &SyncConfig) -> Result<(), (ErrKind, String)> {
    loop {
        let batch = {
            let guard = db.lock().map_err(|_| (ErrKind::Other, "DB lock error".to_string()))?;
            guard.take_pending(PUSH_BATCH).map_err(|e| (ErrKind::Other, e))?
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
        let guard = db.lock().map_err(|_| (ErrKind::Other, "DB lock error".to_string()))?;
        guard.ack_pending(batch.max_seq).map_err(|e| (ErrKind::Other, e))?;
    }
}

async fn pull_all(db: &Arc<Mutex<Db>>, cfg: &SyncConfig) -> Result<bool, (ErrKind, String)> {
    let mut changed = false;
    loop {
        let cursors: Map<String, Value> = {
            let guard = db.lock().map_err(|_| (ErrKind::Other, "DB lock error".to_string()))?;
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
            let guard = db.lock().map_err(|_| (ErrKind::Other, "DB lock error".to_string()))?;
            if let Some(u) = res["username"].as_str().filter(|s| !s.trim().is_empty()) {
                let _ = guard.set_local("logged_in_user", u.trim());
            }
            if let Some(role) = res["account_role"].as_str().filter(|s| !s.trim().is_empty()) {
                let _ = guard.set_local("account_role", role.trim());
            }
            if let Some(lic) = res.get("license") {
                license::save_license(&guard, lic);
            }
            // server รุ่นเก่าไม่ส่งมา ให้คงชื่อเดิมไว้
            if let Some(names) = res.get("names").filter(|v| v.is_object()) {
                let _ = guard.set_local("display_names", &names.to_string());
            }
            // ข้อมูลกับ cursor ต้องบันทึกพร้อมกัน ไม่งั้นแถวที่ยังไม่ได้เขียนจะถูกข้ามไปถาวร
            let applied = guard
                .tx(|| {
                    let applied = match res.get("changes").and_then(|v| v.as_object()) {
                        Some(ch) => guard.apply_pulled(ch)?,
                        None => false,
                    };
                    if let Some(cs) = res.get("cursors").and_then(|v| v.as_object()) {
                        for (t, v) in cs {
                            if let Some(n) = v.as_i64() {
                                guard.set_cursor(t, n)?;
                            }
                        }
                    }
                    Ok(applied)
                })
                .map_err(|e| (ErrKind::Other, e))?;
            changed = changed || applied;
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
                    names: HashMap::new(),
                    account_role: "".into(),
                    auth_required: false,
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
                let _ = guard.set_local("auth_required", "");
                build_status(&guard, "ok", "", changed)
            }
            Err((kind, msg)) => {
                let _ = guard.set_local("last_error", &msg);
                if kind == ErrKind::Unauthorized {
                    let _ = guard.set_local("auth_required", "1");
                }
                let state = if kind == ErrKind::Offline { "offline" } else { "error" };
                build_status(&guard, state, &msg, false)
            }
        }
    };
    emit_status(app, &final_status);
    final_status
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn call_server_answering(status: &str) -> (ErrKind, String) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let body = r#"{"ok":false,"error":"no"}"#;
        let reply = format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        );
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let _ = s.read(&mut [0u8; 4096]);
            s.write_all(reply.as_bytes()).unwrap();
        });
        let err = tauri::async_runtime::block_on(api_call(&url, "t", "/sync/pull", None)).unwrap_err();
        server.join().unwrap();
        err
    }

    #[test]
    fn only_401_asks_for_a_new_login() {
        assert_eq!(call_server_answering("401 Unauthorized"), (ErrKind::Unauthorized, "no".into()));
        assert_eq!(call_server_answering("403 Forbidden").0, ErrKind::Other);
        assert_eq!(call_server_answering("500 Internal Server Error").0, ErrKind::Other);
        let offline =
            tauri::async_runtime::block_on(api_call("http://127.0.0.1:1", "t", "/x", None)).unwrap_err();
        assert_eq!(offline.0, ErrKind::Offline);
    }
}
