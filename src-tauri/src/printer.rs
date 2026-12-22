use std::process::Command;
use tauri::AppHandle;
#[cfg(not(mobile))]
use tauri::{WebviewUrl, WebviewWindowBuilder};

/// รายชื่อเครื่องพิมพ์ที่ติดตั้งในระบบ (Windows / macOS)
pub fn list_printers() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(out) = Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-NoProfile",
                "-Command",
                "Get-Printer | Select-Object -ExpandProperty Name",
            ])
            .output()
        {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
            }
        }
        return Vec::new();
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = Command::new("lpstat").args(["-p"]).output() {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .filter_map(|line| {
                        let rest = line.strip_prefix("printer ")?;
                        rest.split_whitespace().next().map(|s| s.to_string())
                    })
                    .collect();
            }
        }
        return Vec::new();
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Vec::new()
    }
}

/// พิมพ์ใบเสร็จ HTML:
/// - บน Windows: ใช้ WebView2 `NavigateToString` + `ICoreWebView2_16::Print` แบบ Silent Print แท้
///   (วัดความสูงเนื้อหาจริง ตั้ง MediaSize = Custom และ fallback เป็น Default หากไดรเวอร์ไม่รองรับ)
/// - บน Mobile (Android/iOS): ให้ฝั่ง UI แสดงหน้าตัวอย่างและสั่งพิมพ์ผ่าน OS Print / AirPrint (`window.print()`)
/// - บน macOS/Linux: เปิดหน้าต่างแล้วเรียก `window.print()`
pub async fn print_html(
    app: &AppHandle,
    html: &str,
    title: &str,
    printer_name: &str,
    paper_width: &str,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        return print_html_windows_silent(app, html, title, printer_name, paper_width).await;
    }

    #[cfg(mobile)]
    {
        let _ = (app, html, title, printer_name, paper_width);
        return Err("ใช้ปุ่มดูตัวอย่างแล้วพิมพ์ผ่านระบบพิมพ์ของเครื่อง".to_string());
    }

    #[cfg(not(any(target_os = "windows", mobile)))]
    {
        let _ = (printer_name, paper_width);
        let label = format!("print-{}", uuid::Uuid::new_v4().simple());
        let script = r#"<script>window.addEventListener('load',()=>{setTimeout(()=>{window.print();},150);window.addEventListener('afterprint',()=>{window.close();});});</script>"#;
        let full_html = if html.contains("</body>") {
            html.replacen("</body>", &format!("{script}</body>"), 1)
        } else {
            format!("{html}{script}")
        };
        let data_url = format!(
            "data:text/html;charset=utf-8,{}",
            urlencoding::encode(&full_html)
        );
        let url = data_url
            .parse()
            .map_err(|e| format!("สร้างหน้าพิมพ์ไม่สำเร็จ: {e}"))?;

        WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
            .title(title)
            .inner_size(340.0, 620.0)
            .resizable(true)
            .build()
            .map_err(|e| format!("เปิดหน้าต่างพิมพ์ไม่สำเร็จ: {e}"))?;

        Ok(())
    }
}

#[cfg(target_os = "windows")]
async fn print_html_windows_silent(
    app: &AppHandle,
    html: &str,
    title: &str,
    printer_name: &str,
    paper_width: &str,
) -> Result<(), String> {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    };
    use std::time::Duration;
    use tokio::sync::oneshot;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2PrintSettings, ICoreWebView2PrintSettings2,
        ICoreWebView2_16, ICoreWebView2_2, COREWEBVIEW2_PRINT_MEDIA_SIZE_CUSTOM,
        COREWEBVIEW2_PRINT_MEDIA_SIZE_DEFAULT, COREWEBVIEW2_PRINT_STATUS,
        COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE, COREWEBVIEW2_PRINT_STATUS_SUCCEEDED,
    };
    use webview2_com::{
        ExecuteScriptCompletedHandler, NavigationCompletedEventHandler, PrintCompletedHandler,
    };
    use windows::core::{Interface, BOOL, HSTRING, PCWSTR};

    fn finish(
        tx: &Arc<Mutex<Option<oneshot::Sender<Result<(), String>>>>>,
        win: &tauri::WebviewWindow,
        res: Result<(), String>,
    ) {
        if let Ok(mut guard) = tx.lock() {
            if let Some(sender) = guard.take() {
                let _ = sender.send(res);
            }
        }
        let _ = win.close();
    }

    unsafe fn build_print_settings(
        env6: &ICoreWebView2Environment6,
        printer: &str,
        width_inches: f64,
        height_inches: f64,
        use_custom_media: bool,
    ) -> Result<ICoreWebView2PrintSettings, String> {
        let settings = env6
            .CreatePrintSettings()
            .map_err(|e| format!("สร้างค่าตั้งต้นเครื่องพิมพ์ไม่สำเร็จ: {e}"))?;

        let _ = settings.SetShouldPrintBackgrounds(true);
        let _ = settings.SetShouldPrintHeaderAndFooter(false);
        let _ = settings.SetMarginTop(0.0);
        let _ = settings.SetMarginBottom(0.0);
        let _ = settings.SetMarginLeft(0.0);
        let _ = settings.SetMarginRight(0.0);

        if let Ok(settings2) = settings.cast::<ICoreWebView2PrintSettings2>() {
            if use_custom_media {
                let _ = settings2.SetMediaSize(COREWEBVIEW2_PRINT_MEDIA_SIZE_CUSTOM);
            } else {
                let _ = settings2.SetMediaSize(COREWEBVIEW2_PRINT_MEDIA_SIZE_DEFAULT);
            }
            if !printer.is_empty() {
                let wname = HSTRING::from(printer);
                let _ = settings2.SetPrinterName(PCWSTR(wname.as_ptr()));
            }
        }

        if use_custom_media {
            let _ = settings.SetPageWidth(width_inches);
            let _ = settings.SetPageHeight(height_inches);
        }

        Ok(settings)
    }

    let label = format!("print-{}", uuid::Uuid::new_v4().simple());
    let blank_url = "about:blank"
        .parse()
        .map_err(|e| format!("สร้างหน้าพิมพ์ไม่สำเร็จ: {e}"))?;

    let is80 = paper_width == "80";
    let width_inches = if is80 { 80.0 / 25.4 } else { 58.0 / 25.4 };
    let win_width = if is80 { 350.0 } else { 260.0 };

    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::External(blank_url))
        .title(title)
        .inner_size(win_width, 600.0)
        .visible(false)
        .skip_taskbar(true)
        .build()
        .map_err(|e| format!("สร้างหน้าต่างพิมพ์ไม่สำเร็จ: {e}"))?;

    let (tx, rx) = oneshot::channel::<Result<(), String>>();
    let tx = Arc::new(Mutex::new(Some(tx)));
    let printed = Arc::new(AtomicBool::new(false));
    let html_owned = html.to_string();
    let printer_owned = printer_name.trim().to_string();
    let win_handle = window.clone();
    let tx_outer = tx.clone();

    if let Err(e) = window.with_webview(move |wv| unsafe {
        let core = match wv.controller().CoreWebView2() {
            Ok(c) => c,
            Err(err) => {
                finish(&tx_outer, &win_handle, Err(format!("เข้าถึง WebView2 ไม่สำเร็จ: {err}")));
                return;
            }
        };

        let core_nav = core.clone();
        let win_nav = win_handle.clone();
        let tx_nav = tx_outer.clone();
        let printed_nav = printed.clone();
        let printer_nav = printer_owned.clone();

        let nav_handler = NavigationCompletedEventHandler::create(Box::new(move |_sender, args| {
            unsafe {
                if let Some(a) = args {
                    let mut ok = BOOL::default();
                    if a.IsSuccess(&mut ok).is_ok() && !ok.as_bool() {
                        return Ok(());
                    }
                }
            }
            if printed_nav.swap(true, Ordering::SeqCst) {
                return Ok(());
            }

            let core_exec = core_nav.clone();
            let win_exec = win_nav.clone();
            let tx_exec = tx_nav.clone();
            let printer_exec = printer_nav.clone();

            let script = HSTRING::from(
                "Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0)",
            );

            let exec_handler = ExecuteScriptCompletedHandler::create(Box::new(
                move |_hr, result_str| unsafe {
                    let height_px = result_str
                        .trim()
                        .trim_matches('"')
                        .parse::<f64>()
                        .unwrap_or(400.0);
                    let height_inches = ((height_px / 96.0) + 0.4).max(1.5);

                    let core2 = match core_exec.cast::<ICoreWebView2_2>() {
                        Ok(c) => c,
                        Err(e) => {
                            finish(&tx_exec, &win_exec, Err(format!("WebView2 ไม่รองรับการพิมพ์: {e}")));
                            return Ok(());
                        }
                    };
                    let core16 = match core_exec.cast::<ICoreWebView2_16>() {
                        Ok(c) => c,
                        Err(e) => {
                            finish(
                                &tx_exec,
                                &win_exec,
                                Err(format!("กรุณาอัปเดต Microsoft Edge WebView2 Runtime: {e}")),
                            );
                            return Ok(());
                        }
                    };
                    let env = match core2.Environment() {
                        Ok(e) => e,
                        Err(e) => {
                            finish(&tx_exec, &win_exec, Err(format!("อ่าน WebView2 Environment ไม่สำเร็จ: {e}")));
                            return Ok(());
                        }
                    };
                    let env6 = match env.cast::<ICoreWebView2Environment6>() {
                        Ok(e) => e,
                        Err(e) => {
                            finish(
                                &tx_exec,
                                &win_exec,
                                Err(format!("กรุณาอัปเดต Microsoft Edge WebView2 Runtime: {e}")),
                            );
                            return Ok(());
                        }
                    };

                    let settings_custom = match build_print_settings(
                        &env6,
                        &printer_exec,
                        width_inches,
                        height_inches,
                        true,
                    ) {
                        Ok(s) => s,
                        Err(e) => {
                            finish(&tx_exec, &win_exec, Err(e));
                            return Ok(());
                        }
                    };

                    let make_handler = |tx_done: Arc<Mutex<Option<oneshot::Sender<Result<(), String>>>>>,
                                        win_done: tauri::WebviewWindow| {
                        PrintCompletedHandler::create(Box::new(
                            move |hr: windows::core::Result<()>, status: COREWEBVIEW2_PRINT_STATUS| {
                                let res = if let Err(e) = hr {
                                    Err(format!("พิมพ์ไม่สำเร็จ: {e}"))
                                } else if status == COREWEBVIEW2_PRINT_STATUS_SUCCEEDED {
                                    Ok(())
                                } else if status == COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE {
                                    Err("ไม่พบเครื่องพิมพ์หรือเครื่องพิมพ์ไม่พร้อมใช้งาน กรุณาตรวจสอบในหน้าตั้งค่า".to_string())
                                } else {
                                    Err("ส่งคำสั่งพิมพ์ไม่สำเร็จ กรุณาตรวจสอบเครื่องพิมพ์และขนาดกระดาษ".to_string())
                                };
                                finish(&tx_done, &win_done, res);
                                Ok(())
                            },
                        ))
                    };

                    let handler = make_handler(tx_exec.clone(), win_exec.clone());
                    if let Err(_custom_err) = core16.Print(&settings_custom, &handler) {
                        // ไดรเวอร์เครื่องพิมพ์บางรุ่นไม่รองรับ Custom MediaSize → ลองใหม่ด้วยค่า Default ของเครื่องพิมพ์
                        match build_print_settings(
                            &env6,
                            &printer_exec,
                            width_inches,
                            height_inches,
                            false,
                        ) {
                            Ok(settings_default) => {
                                let fallback_handler =
                                    make_handler(tx_exec.clone(), win_exec.clone());
                                if let Err(e) = core16.Print(&settings_default, &fallback_handler) {
                                    finish(&tx_exec, &win_exec, Err(format!("สั่งพิมพ์ไม่สำเร็จ: {e}")));
                                }
                            }
                            Err(e) => finish(&tx_exec, &win_exec, Err(e)),
                        }
                    }

                    Ok(())
                },
            ));

            if let Err(e) = unsafe { core_nav.ExecuteScript(PCWSTR(script.as_ptr()), &exec_handler) } {
                finish(&tx_nav, &win_nav, Err(format!("วัดขนาดใบเสร็จไม่สำเร็จ: {e}")));
            }
            Ok(())
        }));

        let mut token: i64 = 0;
        if let Err(e) = core.add_NavigationCompleted(&nav_handler, &mut token) {
            finish(&tx_outer, &win_handle, Err(format!("เตรียมหน้าต่างพิมพ์ไม่สำเร็จ: {e}")));
            return;
        }

        let whtml = HSTRING::from(&html_owned);
        if let Err(e) = core.NavigateToString(PCWSTR(whtml.as_ptr())) {
            finish(&tx_outer, &win_handle, Err(format!("โหลดเนื้อหาใบเสร็จไม่สำเร็จ: {e}")));
        }
    }) {
        let _ = window.close();
        return Err(format!("เปิด WebView พิมพ์ไม่สำเร็จ: {e}"));
    }

    match tokio::time::timeout(Duration::from_secs(25), rx).await {
        Ok(Ok(res)) => res,
        Ok(Err(_)) => {
            let _ = window.close();
            Err("การพิมพ์ถูกยกเลิกกลางคัน".to_string())
        }
        Err(_) => {
            let _ = window.close();
            Err("หมดเวลารอเครื่องพิมพ์ (Timeout) กรุณาตรวจสอบสถานะเครื่องพิมพ์".to_string())
        }
    }
}
