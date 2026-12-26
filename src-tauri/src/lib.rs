mod backup;
mod db;
mod license;
mod printer;
mod rounds;
mod sync;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

use db::{
    AddMovementInput, CloseShiftInput, CreateSaleInput, Db, Movement, MovementFilter,
    OpenShiftInput, Product, ProductPatch, RoundSummary, Sale, SalesFilter, SalesItemSummaryRow, SalesSummary,
    SaveProductInput, Shift,
};
use license::LicenseStatus;
use sync::{ConnectInput, ConnectResult, LoginCreds, SyncStatus};

struct AppState {
    db: Arc<Mutex<Db>>,
    sync_lock: Arc<tokio::sync::Mutex<()>>,
    /// ข้อผิดพลาดล่าสุดของการสำรองอัตโนมัติ (ว่าง = ปกติ)
    backup_error: Arc<Mutex<String>>,
}

/// เลือกโฟลเดอร์ฐานข้อมูล:
/// - บน Mobile (Android/iOS): ใช้ app_data_dir()/stock.db
/// - บน Desktop: ใช้ packpos/stock.db ก่อน แต่ถ้าเครื่องเดิมมี box-stock/Box Stock ที่มี stock.db จะใช้ต่อให้อัตโนมัติ
fn resolve_db_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("PACKPOS_DATA_DIR") {
        if !custom.trim().is_empty() {
            return Ok(PathBuf::from(custom).join("stock.db"));
        }
    }
    #[cfg(mobile)]
    {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("หาโฟลเดอร์ข้อมูลไม่ได้: {e}"))?;
        return Ok(data_dir.join("stock.db"));
    }
    #[cfg(not(mobile))]
    {
        let config_dir = app
            .path()
            .config_dir()
            .map_err(|e| format!("หาโฟลเดอร์ข้อมูลไม่ได้: {e}"))?;
        let candidates = ["packpos", "box-stock", "Box Stock"];
        for name in candidates {
            let candidate = config_dir.join(name).join("stock.db");
            if candidate.exists() {
                return Ok(candidate);
            }
        }
        Ok(config_dir.join("packpos").join("stock.db"))
    }
}

fn spawn_kick_sync(state: &AppState, app: AppHandle) {
    let db = state.db.clone();
    let lock = state.sync_lock.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if let Ok(_guard) = lock.try_lock() {
            sync::sync_now(&db, &app).await;
        }
    });
}

#[derive(Serialize)]
struct SyncConfigView {
    device_no: String,
    shop_code: String,
    shop_label: String,
    username: String,
    connected: bool,
}

#[derive(Serialize)]
struct DailyReportData {
    summary: SalesSummary,
    items: Vec<SalesItemSummaryRow>,
    rounds: Vec<RoundSummary>,
    printed_at: String,
}

// ---------- Products ----------
#[tauri::command(async)]
fn list_products(state: State<'_, AppState>, all: bool) -> Result<Vec<Product>, String> {
    state.db.lock().map_err(|_| "DB lock error")?.list_products(all)
}

#[tauri::command(async)]
fn product_images(
    state: State<'_, AppState>,
    ids: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    state.db.lock().map_err(|_| "DB lock error")?.product_images(&ids)
}

#[tauri::command(async)]
fn save_product(
    state: State<'_, AppState>,
    app: AppHandle,
    product: SaveProductInput,
) -> Result<String, String> {
    let id = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.save_product(product)?
    };
    spawn_kick_sync(&state, app);
    Ok(id)
}

#[tauri::command(async)]
fn update_products(
    state: State<'_, AppState>,
    app: AppHandle,
    patches: Vec<ProductPatch>,
) -> Result<(), String> {
    {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.update_products(patches)?;
    }
    spawn_kick_sync(&state, app);
    Ok(())
}

#[tauri::command(async)]
fn set_product_active(
    state: State<'_, AppState>,
    app: AppHandle,
    id: String,
    active: bool,
) -> Result<(), String> {
    {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.set_product_active(&id, active)?;
    }
    spawn_kick_sync(&state, app);
    Ok(())
}

#[tauri::command(async)]
fn delete_product(state: State<'_, AppState>, app: AppHandle, id: String) -> Result<(), String> {
    {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.delete_product(&id)?;
    }
    spawn_kick_sync(&state, app);
    Ok(())
}

// ---------- Movements ----------
#[tauri::command(async)]
fn delete_movement(state: State<'_, AppState>, app: AppHandle, id: String) -> Result<(), String> {
    {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.delete_movement(&id)?;
    }
    spawn_kick_sync(&state, app);
    Ok(())
}

#[tauri::command(async)]
fn add_movement(
    state: State<'_, AppState>,
    app: AppHandle,
    movement: AddMovementInput,
) -> Result<Movement, String> {
    let mv = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.add_movement(movement)?
    };
    spawn_kick_sync(&state, app);
    Ok(mv)
}

#[tauri::command(async)]
fn list_movements(
    state: State<'_, AppState>,
    filter: Option<MovementFilter>,
) -> Result<Vec<Movement>, String> {
    state
        .db
        .lock()
        .map_err(|_| "DB lock error")?
        .list_movements(filter.unwrap_or_default())
}

// ---------- Sales ----------
#[tauri::command(async)]
fn create_sale(
    state: State<'_, AppState>,
    app: AppHandle,
    sale: CreateSaleInput,
) -> Result<Sale, String> {
    let created = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.create_sale(sale)?
    };
    spawn_kick_sync(&state, app);
    Ok(created)
}

fn clamp_staff_sales_filter(db: &Db, mut filter: SalesFilter) -> SalesFilter {
    if db.get_sync_config().account_role == "staff" {
        let min_day = (chrono::Local::now().date_naive() - chrono::Duration::days(2))
            .format("%Y-%m-%d")
            .to_string();
        let needs_clamp = match filter.from.as_deref() {
            Some(f) if !f.trim().is_empty() => f < min_day.as_str(),
            _ => true,
        };
        if needs_clamp {
            filter.from = Some(min_day);
        }
    }
    filter
}

#[tauri::command(async)]
fn list_sales(
    state: State<'_, AppState>,
    filter: Option<SalesFilter>,
) -> Result<Vec<Sale>, String> {
    let guard = state.db.lock().map_err(|_| "DB lock error")?;
    let f = clamp_staff_sales_filter(&guard, filter.unwrap_or_default());
    guard.list_sales(&f)
}

#[tauri::command(async)]
fn get_sale(state: State<'_, AppState>, id: String) -> Result<Option<Sale>, String> {
    state.db.lock().map_err(|_| "DB lock error")?.get_sale(&id)
}

#[tauri::command(async)]
fn sales_summary(
    state: State<'_, AppState>,
    filter: Option<SalesFilter>,
) -> Result<SalesSummary, String> {
    let guard = state.db.lock().map_err(|_| "DB lock error")?;
    let f = clamp_staff_sales_filter(&guard, filter.unwrap_or_default());
    guard.sales_summary(&f)
}

#[tauri::command(async)]
fn business_day(state: State<'_, AppState>) -> Result<String, String> {
    state.db.lock().map_err(|_| "DB lock error")?.business_day()
}

#[tauri::command(async)]
fn daily_report(
    state: State<'_, AppState>,
    from: Option<String>,
    to: Option<String>,
) -> Result<DailyReportData, String> {
    let guard = state.db.lock().map_err(|_| "DB lock error")?;
    let f = clamp_staff_sales_filter(
        &guard,
        SalesFilter {
            from,
            to,
            status: None,
            q: None,
        },
    );
    let summary = guard.sales_summary(&f)?;
    let items = guard.sales_item_summary(f.from.as_deref(), f.to.as_deref())?;
    let rounds = guard.round_summary(&f)?;
    let printed_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    Ok(DailyReportData {
        summary,
        items,
        rounds,
        printed_at,
    })
}

#[tauri::command(async)]
fn void_sale(
    state: State<'_, AppState>,
    app: AppHandle,
    id: String,
    reason: String,
) -> Result<Sale, String> {
    let voided = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.void_sale(&id, &reason)?
    };
    spawn_kick_sync(&state, app);
    Ok(voided)
}

// ---------- Settings & Staff ----------
#[tauri::command(async)]
fn get_settings(state: State<'_, AppState>) -> Result<HashMap<String, String>, String> {
    Ok(state.db.lock().map_err(|_| "DB lock error")?.get_settings())
}

#[tauri::command(async)]
fn save_settings(
    state: State<'_, AppState>,
    app: AppHandle,
    settings: HashMap<String, String>,
) -> Result<(), String> {
    {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        guard.save_settings(&settings)?;
    }
    spawn_kick_sync(&state, app);
    Ok(())
}

#[tauri::command(async)]
fn list_staff(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    Ok(state.db.lock().map_err(|_| "DB lock error")?.list_staff())
}

#[tauri::command(async)]
fn save_staff(
    state: State<'_, AppState>,
    app: AppHandle,
    names: Vec<String>,
) -> Result<Vec<String>, String> {
    let clean = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        guard.save_staff(names)?
    };
    spawn_kick_sync(&state, app);
    Ok(clean)
}

#[tauri::command(async)]
fn list_categories(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    Ok(state.db.lock().map_err(|_| "DB lock error")?.list_categories())
}

#[tauri::command(async)]
fn save_categories(
    state: State<'_, AppState>,
    app: AppHandle,
    names: Vec<String>,
) -> Result<Vec<String>, String> {
    let clean = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.save_categories(names)?
    };
    spawn_kick_sync(&state, app);
    Ok(clean)
}

#[tauri::command(async)]
fn rename_category(
    state: State<'_, AppState>,
    app: AppHandle,
    old_name: String,
    new_name: String,
) -> Result<Vec<String>, String> {
    let clean = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.rename_category(&old_name, &new_name)?
    };
    spawn_kick_sync(&state, app);
    Ok(clean)
}

#[tauri::command(async)]
fn delete_category(
    state: State<'_, AppState>,
    app: AppHandle,
    name: String,
) -> Result<Vec<String>, String> {
    let clean = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.delete_category(&name)?
    };
    spawn_kick_sync(&state, app);
    Ok(clean)
}

#[tauri::command(async)]
fn set_category_products(
    state: State<'_, AppState>,
    app: AppHandle,
    category: String,
    product_ids: Vec<String>,
) -> Result<(), String> {
    {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.set_category_products(&category, product_ids)?;
    }
    spawn_kick_sync(&state, app);
    Ok(())
}

// ---------- Shifts ----------
#[tauri::command(async)]
fn get_active_shift(state: State<'_, AppState>) -> Result<Option<Shift>, String> {
    state.db.lock().map_err(|_| "DB lock error")?.get_active_shift()
}

#[tauri::command(async)]
fn open_shift(
    state: State<'_, AppState>,
    app: AppHandle,
    input: OpenShiftInput,
) -> Result<Shift, String> {
    let sh = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.open_shift(input)?
    };
    spawn_kick_sync(&state, app);
    Ok(sh)
}

#[tauri::command(async)]
fn update_shift_opening_cash(
    state: State<'_, AppState>,
    app: AppHandle,
    shift_id: String,
    opening_cash: f64,
) -> Result<Shift, String> {
    let sh = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.update_shift_opening_cash(&shift_id, opening_cash)?
    };
    spawn_kick_sync(&state, app);
    Ok(sh)
}

#[tauri::command(async)]
fn close_shift(
    state: State<'_, AppState>,
    app: AppHandle,
    input: CloseShiftInput,
) -> Result<Shift, String> {
    let sh = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        license::assert_writable(&guard)?;
        guard.close_shift_by_user(input)?
    };
    spawn_kick_sync(&state, app);
    Ok(sh)
}

#[tauri::command(async)]
fn list_shifts(state: State<'_, AppState>, limit: Option<i64>) -> Result<Vec<Shift>, String> {
    state
        .db
        .lock()
        .map_err(|_| "DB lock error")?
        .list_shifts(limit.unwrap_or(50))
}

// ---------- Sync & License ----------
#[tauri::command(async)]
fn sync_config(state: State<'_, AppState>) -> Result<SyncConfigView, String> {
    let c = state.db.lock().map_err(|_| "DB lock error")?.get_sync_config();
    Ok(SyncConfigView {
        device_no: c.device_no,
        shop_code: c.shop_code.clone(),
        shop_label: c.shop_label,
        username: c.logged_in_user,
        connected: !c.token.is_empty() && !c.shop_code.is_empty(),
    })
}

#[tauri::command(async)]
fn sync_status(state: State<'_, AppState>) -> Result<SyncStatus, String> {
    let guard = state.db.lock().map_err(|_| "DB lock error")?;
    let cfg = guard.get_sync_config();
    let st = if !cfg.last_error.is_empty() {
        "error"
    } else if !cfg.last_sync.is_empty() {
        "ok"
    } else {
        "off"
    };
    Ok(sync::build_status(&guard, st, &cfg.last_error, false))
}

#[tauri::command]
async fn sync_shops(creds: LoginCreds) -> Result<Vec<db::ShopInfo>, String> {
    sync::list_shops(creds).await
}

#[tauri::command]
async fn sync_connect(
    state: State<'_, AppState>,
    app: AppHandle,
    input: ConnectInput,
) -> Result<ConnectResult, String> {
    // กันรอบ sync เบื้องหลังที่ถือ token เก่าทำงานซ้อนกับการเข้าสู่ระบบ
    let _lock = state.sync_lock.lock().await;
    sync::connect(&state.db, &app, input).await
}

#[tauri::command]
async fn sync_now(state: State<'_, AppState>, app: AppHandle) -> Result<SyncStatus, String> {
    let _lock = state.sync_lock.lock().await;
    Ok(sync::sync_now(&state.db, &app).await)
}

#[tauri::command]
async fn sync_logout(state: State<'_, AppState>, app: AppHandle) -> Result<bool, String> {
    let pending_before = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        let is_staff = guard.get_sync_config().account_role == "staff";
        // ถ้า server ไม่รับเครื่องนี้แล้ว สรุปยอดก็ส่งขึ้นไปไม่ได้ จึงไม่บังคับ
        if is_staff && guard.get_local("auth_required", "") != "1" {
            if let Some(sh) = guard.get_active_shift()? {
                return Err(format!(
                    "ยังมีรอบการทำงานของ \"{}\" เปิดอยู่ กรุณากดสรุปยอดก่อนออกจากระบบ",
                    sh.staff
                ));
            }
        }
        guard.pending_count()
    };

    let _sync_lock = state.sync_lock.lock().await;
    if pending_before > 0 {
        let _ = sync::sync_now(&state.db, &app).await;
    }

    let mut guard = state.db.lock().map_err(|_| "DB lock error")?;
    let remaining = guard.pending_count();
    if remaining > 0 {
        return Err(format!(
            "ยังมีข้อมูลรอส่งขึ้นเซิร์ฟเวอร์อยู่ {remaining} รายการ กรุณาเชื่อมต่ออินเทอร์เน็ตแล้วซิงค์ให้เสร็จก่อนออกจากระบบ"
        ));
    }
    let settings = guard.get_settings();
    let printer_name = settings.get("printer").cloned().unwrap_or_default();
    let paper_width = settings.get("paper_width").cloned().unwrap_or_default();
    let auto_print = settings.get("auto_print").cloned().unwrap_or_default();
    let device_id = guard.get_sync_config().device_id;
    let file = guard.path.clone();
    let backup_path = PathBuf::from(format!("{}.before-logout", file.display()));
    let _ = guard.backup(&backup_path);
    guard.close_file()?;
    for ext in ["", "-wal", "-shm"] {
        let p = PathBuf::from(format!("{}{ext}", file.display()));
        if let Err(e) = std::fs::remove_file(&p) {
            if e.kind() != std::io::ErrorKind::NotFound {
                let _ = guard.reopen();
                return Err(format!("ล้างฐานข้อมูลเก่าไม่สำเร็จ: {e}"));
            }
        }
    }
    guard.reopen()?;
    if !printer_name.is_empty() {
        let _ = guard.set_local("printer", &printer_name);
    }
    if !paper_width.is_empty() {
        let _ = guard.set_local("paper_width", &paper_width);
    }
    if !auto_print.is_empty() {
        let _ = guard.set_local("auto_print", &auto_print);
    }
    if !device_id.is_empty() {
        let _ = guard.set_local("device_id", &device_id);
    }
    let st = sync::build_status(&guard, "off", "", false);
    sync::emit_status(&app, &st);
    Ok(true)
}

#[tauri::command(async)]
fn license_status(state: State<'_, AppState>) -> Result<LicenseStatus, String> {
    let guard = state.db.lock().map_err(|_| "DB lock error")?;
    Ok(license::get_license_status(&guard))
}

#[tauri::command]
async fn license_check(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<LicenseStatus, String> {
    sync::refresh_license(&state.db, &app).await
}

#[tauri::command]
async fn license_redeem(
    state: State<'_, AppState>,
    app: AppHandle,
    code: String,
) -> Result<LicenseStatus, String> {
    sync::redeem_license(&state.db, &app, code).await
}

// ---------- Print, CSV, Backup/Restore ----------
#[tauri::command(async)]
fn list_printers() -> Vec<String> {
    printer::list_printers()
}

#[tauri::command]
async fn print_html(
    state: State<'_, AppState>,
    app: AppHandle,
    html: String,
    title: String,
) -> Result<(), String> {
    let (printer_name, paper_width) = {
        let settings = state.db.lock().map_err(|_| "DB lock error")?.get_settings();
        let printer_name = settings.get("printer").cloned().unwrap_or_default();
        let paper_width = settings
            .get("paper_width")
            .cloned()
            .unwrap_or_else(|| "58".to_string());
        (printer_name, paper_width)
    };
    printer::print_html(&app, &html, &title, &printer_name, &paper_width).await
}

// path ของไฟล์มาจากหน้าต่างที่ฝั่ง Rust เปิดเท่านั้น หน้าเว็บส่ง path เองไม่ได้
fn file_dialog(window: &WebviewWindow, label: &str, ext: &str) -> FileDialogBuilder<tauri::Wry> {
    let dialog = window.dialog().file().add_filter(label, &[ext]);
    #[cfg(desktop)]
    let dialog = dialog.set_parent(window);
    dialog
}

fn chosen_path(file: FilePath) -> Result<PathBuf, String> {
    file.into_path().map_err(|e| format!("ใช้ไฟล์นี้ไม่ได้: {e}"))
}

#[tauri::command(async)]
fn save_csv(
    window: WebviewWindow,
    default_name: String,
    content: String,
) -> Result<Option<String>, String> {
    let dialog = file_dialog(&window, "CSV (Excel)", "csv").set_file_name(default_name);
    let Some(file) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = chosen_path(file)?;
    std::fs::write(&path, content).map_err(|e| format!("บันทึกไฟล์ไม่สำเร็จ: {e}"))?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command(async)]
fn db_backup(
    state: State<'_, AppState>,
    window: WebviewWindow,
    default_name: String,
) -> Result<Option<String>, String> {
    let dialog = file_dialog(&window, "SQLite", "db").set_file_name(default_name);
    let Some(file) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let dest = chosen_path(file)?;
    state.db.lock().map_err(|_| "DB lock error")?.backup(&dest)?;
    Ok(Some(dest.display().to_string()))
}

/// สำรองวันละครั้ง ข้ามเมื่อยังไม่ได้เข้าสู่ระบบ เพราะฐานข้อมูลว่างจะไปแทนที่ไฟล์ที่มีข้อมูล
async fn daily_backup(db: &Arc<Mutex<Db>>) -> Result<(), String> {
    let (path, cfg) = {
        let guard = db.lock().map_err(|_| "DB lock error")?;
        (guard.path.clone(), guard.get_sync_config())
    };
    if cfg.shop_id.is_empty() {
        return Ok(());
    }
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    tauri::async_runtime::spawn_blocking(move || backup::run_daily(&path, &cfg.shop_code, &today))
        .await
        .map_err(|e| e.to_string())?
        .map(|_| ())
}

#[derive(Serialize)]
struct AutoBackupStatus {
    #[serde(flatten)]
    info: backup::BackupInfo,
    error: String,
}

#[tauri::command(async)]
fn auto_backup_status(state: State<'_, AppState>) -> Result<AutoBackupStatus, String> {
    let info = {
        let guard = state.db.lock().map_err(|_| "DB lock error")?;
        backup::info(&guard.path, &guard.get_sync_config().shop_code)
    };
    let error = state.backup_error.lock().map_err(|_| "lock error")?.clone();
    Ok(AutoBackupStatus { info, error })
}

#[tauri::command]
async fn db_restore(
    state: State<'_, AppState>,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<String>, String> {
    let mut dialog = file_dialog(&window, "SQLite", "db");
    let dir = backup::backup_dir(&state.db.lock().map_err(|_| "DB lock error")?.path);
    if dir.is_dir() {
        dialog = dialog.set_directory(dir);
    }
    let Some(file) = dialog.blocking_pick_file() else {
        return Ok(None);
    };
    let src = chosen_path(file)?;
    {
        let _sync_lock = state.sync_lock.lock().await;
        let mut guard = state.db.lock().map_err(|_| "DB lock error")?;
        guard.restore_from(&src)?;
    }
    spawn_kick_sync(&state, app);
    Ok(Some(src.display().to_string()))
}

#[tauri::command(async)]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let db_path = resolve_db_path(app.handle())?;
            let database = Db::open(db_path)?;
            let db_arc = Arc::new(Mutex::new(database));
            let sync_lock = Arc::new(tokio::sync::Mutex::new(()));
            let backup_error = Arc::new(Mutex::new(String::new()));

            app.manage(AppState {
                db: db_arc.clone(),
                sync_lock: sync_lock.clone(),
                backup_error: backup_error.clone(),
            });

            // Background sync loop (every 30s)
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let mut backup_after = Instant::now();
                loop {
                    {
                        let _g = sync_lock.lock().await;
                        sync::sync_now(&db_arc, &handle).await;
                        if Instant::now() >= backup_after {
                            let result = daily_backup(&db_arc).await;
                            if result.is_err() {
                                // เช่นดิสก์เต็ม ไม่ต้องลองซ้ำทุก 30 วินาที
                                backup_after = Instant::now() + Duration::from_secs(3600);
                            }
                            if let Ok(mut e) = backup_error.lock() {
                                *e = result.err().unwrap_or_default();
                            }
                        }
                    }
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_products,
            product_images,
            save_product,
            set_product_active,
            update_products,
            delete_product,
            add_movement,
            delete_movement,
            list_movements,
            create_sale,
            list_sales,
            get_sale,
            sales_summary,
            business_day,
            daily_report,
            void_sale,
            get_settings,
            save_settings,
            list_staff,
            save_staff,
            list_categories,
            save_categories,
            rename_category,
            delete_category,
            set_category_products,
            get_active_shift,
            open_shift,
            update_shift_opening_cash,
            close_shift,
            list_shifts,
            sync_config,
            sync_status,
            sync_shops,
            sync_connect,
            sync_now,
            sync_logout,
            license_status,
            license_check,
            license_redeem,
            list_printers,
            print_html,
            save_csv,
            db_backup,
            auto_backup_status,
            db_restore,
            app_version,
        ])
        .run(tauri::generate_context!())
        .expect("error while running PackPOS");
}

#[cfg(test)]
mod tests {
    /// command แบบ sync ที่ไม่มี `(async)` จะรันบน main thread และทำให้หน้าจอค้างระหว่างรอฐานข้อมูล
    #[test]
    fn no_command_blocks_the_main_thread() {
        let blocking: Vec<&str> = include_str!("lib.rs")
            .split("\n#[tauri::command]\n")
            .skip(1)
            .filter_map(|rest| rest.lines().next())
            .filter(|line| line.starts_with("fn "))
            .collect();
        assert!(blocking.is_empty(), "{blocking:#?}");
    }
}
