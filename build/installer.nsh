; ส่วนเสริมตัวติดตั้ง PackPOS (electron-builder จะ include ไฟล์นี้เอง)
;
; ปัญหา: Box Stock รุ่นเก่า (1.0.0 / 1.1.0) บางเครื่องมีตัวถอนการติดตั้งที่เสีย
; (ขึ้น "Installer integrity check has failed") ทำให้ตัวติดตั้งใหม่ถอนของเก่าไม่ได้และติดตั้งต่อไม่ได้
; วิธีแก้: ก่อนติดตั้ง ลบไฟล์โปรแกรมและรายการ "Box Stock" เก่าออกเอง โดยไม่เรียกตัวถอนตัวเก่า
; ข้อมูลร้าน (%APPDATA%\box-stock) ไม่ถูกแตะ

!ifndef BUILD_UNINSTALLER ; ใช้เฉพาะตัวติดตั้ง (ตัวถอนไม่ต้องใช้ กันเตือนตัวแปรไม่ได้ใช้)

!define PP_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall"

Var ppIdx
Var ppKey
Var ppName
Var ppDir
Var ppTail

; ลบรายการที่ DisplayName ขึ้นต้นด้วย "Box Stock" ใต้ ROOT (HKCU หรือ HKLM)
!macro ppRemoveOldBoxStock ROOT
  StrCpy $ppIdx 0
  ${Do}
    ClearErrors
    EnumRegKey $ppKey ${ROOT} "${PP_UNINSTALL_KEY}" $ppIdx
    ${If} ${Errors}
    ${OrIf} $ppKey == ""
      ${Break}
    ${EndIf}
    ReadRegStr $ppName ${ROOT} "${PP_UNINSTALL_KEY}\$ppKey" "DisplayName"
    StrCpy $ppName $ppName 9
    ${If} $ppName == "Box Stock"
      ReadRegStr $ppDir ${ROOT} "${PP_UNINSTALL_KEY}\$ppKey" "InstallLocation"
      ; ลบโฟลเดอร์เฉพาะเมื่อชื่อโฟลเดอร์ลงท้ายด้วย box-stock / Box Stock เท่านั้น (กันลบผิดที่)
      StrCpy $ppTail $ppDir "" -9
      ${If} $ppDir != ""
      ${AndIf} $ppTail == "box-stock"
      ${OrIf} $ppTail == "Box Stock"
        RMDir /r "$ppDir"
      ${EndIf}
      ClearErrors
      DeleteRegKey ${ROOT} "${PP_UNINSTALL_KEY}\$ppKey"
      ${If} ${Errors}
        ; ลบไม่ได้ (เช่น HKLM แต่ไม่ได้รันแบบ admin) ข้ามไปตัวถัดไป
        IntOp $ppIdx $ppIdx + 1
      ${EndIf}
    ${Else}
      IntOp $ppIdx $ppIdx + 1
    ${EndIf}
  ${Loop}
!macroend

!macro customInit
  ; บังคับปิด PackPOS และ Box Stock รุ่นเก่า (รวมโปรเซสลูกทั้งหมด) กันค้างขึ้น "cannot be closed"
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "PackPOS.exe"'
  Pop $0
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "Box Stock.exe"'
  Pop $0
  Sleep 500

  !insertmacro ppRemoveOldBoxStock HKCU
  !insertmacro ppRemoveOldBoxStock HKLM

  ; shortcut เก่า (ใช้ path ตรงๆ ไม่เปลี่ยน SetShellVarContext ของตัวติดตั้ง)
  ReadEnvStr $0 APPDATA
  ${If} $0 != ""
    Delete "$0\Microsoft\Windows\Start Menu\Programs\Box Stock.lnk"
  ${EndIf}
  Delete "$PROFILE\Desktop\Box Stock.lnk"
  ReadEnvStr $0 ProgramData
  ${If} $0 != ""
    Delete "$0\Microsoft\Windows\Start Menu\Programs\Box Stock.lnk"
  ${EndIf}
  ReadEnvStr $0 PUBLIC
  ${If} $0 != ""
    Delete "$0\Desktop\Box Stock.lnk"
  ${EndIf}
!macroend

; ถ้าถอนรุ่นเก่าไม่สำเร็จด้วยเหตุผลอื่น ให้ติดตั้งต่อแทนที่จะหยุด
!macro customUnInstallCheck
  ClearErrors
!macroend
!macro customUnInstallCheckCurrentUser
  ClearErrors
!macroend

!endif
