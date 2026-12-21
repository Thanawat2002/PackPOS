; PackPOS Tauri NSIS Hooks (รองรับการอัปเดตข้ามจาก Electron 1.3.x → Tauri v2 อัตโนมัติ)
; - ไม่แตะ %APPDATA%\packpos หรือ %APPDATA%\box-stock (stock.db อยู่ครบ 100%)

!macro NSIS_HOOK_PREINSTALL
  ; บังคับปิด PackPOS (Electron/Tauri) และ Box Stock รุ่นเก่า (รวมโปรเซสลูก)
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "PackPOS.exe"'
  Pop $0
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "Box Stock.exe"'
  Pop $0
  Sleep 500

  ; ลบรายการ Uninstall ของ Electron เก่า (ถ้ามี) เพื่อไม่ให้ซ้ำใน Apps & Features
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\local.boxstock"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\local.packpos"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\local.boxstock"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\local.packpos"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; ถ้าติดตั้งแบบเงียบ (/S จาก electron-updater) ให้เปิด PackPOS (Tauri) ขึ้นมาเองอัตโนมัติ
  IfSilent 0 +2
    Exec '"$INSTDIR\PackPOS.exe"'
!macroend
