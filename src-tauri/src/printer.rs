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
/// - บน Windows: ใช้ WebView2 `ICoreWebView2_16::Print` แบบ Silent Print แท้ (ไม่เด้ง dialog, ส่งตรงเข้าเครื่องพิมพ์ที่ตั้งไว้)
/// - บน Mobile (Android/iOS): ให้ฝั่ง UI แสดงหน้าตัวอย่างและสั่งพิมพ์ผ่าน OS Print / AirPrint (`window.print()`)
/// - บน macOS/Linux: เปิดหน้าต่างแล้วเรียก `window.print()`
pub fn print_html(
    app: &AppHandle,
    html: &str,
    title: &str,
    printer_name: &str,
    paper_width: &str,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        return print_html_windows_silent(app, html, title, printer_name, paper_width);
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
fn print_html_windows_silent(
    app: &AppHandle,
    html: &str,
    title: &str,
    printer_name: &str,
    paper_width: &str,
) -> Result<(), String> {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tauri::webview::PageLoadEvent;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2PrintSettings2, ICoreWebView2_16, ICoreWebView2_2,
    };
    use webview2_com::PrintCompletedHandler;
    use windows::core::{Interface, HSTRING, PCWSTR};

    let label = format!("print-{}", uuid::Uuid::new_v4().simple());
    let data_url = format!("data:text/html;charset=utf-8,{}", urlencoding::encode(html));
    let url = data_url
        .parse()
        .map_err(|e| format!("สร้างหน้าพิมพ์ไม่สำเร็จ: {e}"))?;

    let printer = printer_name.trim().to_string();
    let width_inches = if paper_width == "80" {
        80.0 / 25.4
    } else {
        58.0 / 25.4
    };
    let printed = Arc::new(AtomicBool::new(false));
    let printed_flag = printed.clone();

    WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title(title)
        .inner_size(340.0, 620.0)
        .visible(false)
        .skip_taskbar(true)
        .on_page_load(move |window, payload| {
            if !matches!(payload.event(), PageLoadEvent::Finished) {
                return;
            }
            if printed_flag.swap(true, Ordering::SeqCst) {
                return;
            }
            let win_for_close = window.clone();
            let printer_clone = printer.clone();
            let _ = window.with_webview(move |wv| unsafe {
                let Ok(core) = wv.controller().CoreWebView2() else {
                    let _ = win_for_close.close();
                    return;
                };
                let Ok(core2) = core.cast::<ICoreWebView2_2>() else {
                    let _ = win_for_close.close();
                    return;
                };
                let Ok(core16) = core.cast::<ICoreWebView2_16>() else {
                    let _ = win_for_close.close();
                    return;
                };
                let Ok(env) = core2.Environment() else {
                    let _ = win_for_close.close();
                    return;
                };
                let Ok(env6) = env.cast::<ICoreWebView2Environment6>() else {
                    let _ = win_for_close.close();
                    return;
                };
                let Ok(settings) = env6.CreatePrintSettings() else {
                    let _ = win_for_close.close();
                    return;
                };

                let _ = settings.SetShouldPrintBackgrounds(true);
                let _ = settings.SetShouldPrintHeaderAndFooter(false);
                let _ = settings.SetMarginTop(0.0);
                let _ = settings.SetMarginBottom(0.0);
                let _ = settings.SetMarginLeft(0.0);
                let _ = settings.SetMarginRight(0.0);
                let _ = settings.SetPageWidth(width_inches);

                if !printer_clone.is_empty() {
                    if let Ok(settings2) = settings.cast::<ICoreWebView2PrintSettings2>() {
                        let wname = HSTRING::from(&printer_clone);
                        let _ = settings2.SetPrinterName(PCWSTR(wname.as_ptr()));
                    }
                }

                let win_done = win_for_close.clone();
                let handler = PrintCompletedHandler::create(Box::new(move |_hr, _status| {
                    let _ = win_done.close();
                    Ok(())
                }));

                if core16.Print(&settings, &handler).is_err() {
                    let _ = win_for_close.close();
                }
            });
        })
        .build()
        .map_err(|e| format!("สร้างหน้าต่างพิมพ์ไม่สำเร็จ: {e}"))?;

    Ok(())
}
