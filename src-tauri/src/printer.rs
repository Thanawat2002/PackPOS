use std::process::Command;
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};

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

/// เปิดหน้าต่างพิมพ์ใบเสร็จ HTML แล้วสั่ง window.print()
pub fn print_html(app: &AppHandle, html: &str, title: &str) -> Result<(), String> {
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
