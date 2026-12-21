!macro customInstall
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${IfNot} ${FileExists} "$newStartMenuLink"
      !insertmacro createMenuDirectory
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${EndIf}
  !endif
  ; Some installs start the app from a hand-made %USERPROFILE%\.rubato\Launch-Rubato.vbs. One baked in a
  ; path an update replaced, and from then on it failed with "file not found" instead of opening the
  ; app. Every install and update rewrites that file, when it is there, to open this app.
  ${If} ${FileExists} "$PROFILE\.rubato\Launch-Rubato.vbs"
    Push $0
    FileOpen $0 "$PROFILE\.rubato\Launch-Rubato.vbs" w
    FileWrite $0 `CreateObject("WScript.Shell").Run """$appExe""", 1, False$\r$\n`
    FileClose $0
    Pop $0
  ${EndIf}
!macroend

; An update runs the old version's uninstaller, which first moves every installed file into its
; own temp folder, 13 characters deeper than the install folder. The engine bundle has paths within
; that margin of Windows' 260-character limit, so the move failed, the old uninstaller put every
; file back and the update was cancelled: Windows kept starting the old version. Legacy <=0.1.43
; installs also have ~28,000 loose files in resources\rubato, so synchronous RMDir /r blocked NSIS
; for ~5 minutes. Once the app is closed, rename the legacy folder out of $INSTDIR in O(1) on the
; same NTFS volume (falling back to RMDir /r if Rename errors); Rubato removes .rubato-old-bundle-*
; quietly in the background after startup. Defining this hook makes electron-builder skip what its
; own check needs, so those two lines come along.
!include "getProcessInfo.nsh"
Var pid
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  ; Also stop any lingering bundled pi-server running from $INSTDIR\resources\engine\node.exe so
  ; NSIS can overwrite node.exe cleanly and the updated app never races a stale engine on owner.lock.
  ${If} ${FileExists} "$INSTDIR\resources\engine\node.exe"
    ${If} $IsPowerShellAvailable == 0
      Push $0
      nsExec::Exec /TIMEOUT=10000 `"$PowerShellPath" -NoProfile -NonInteractive -C "$$target = [IO.Path]::GetFullPath('$INSTDIR\resources\engine\node.exe'); Get-CimInstance -ClassName Win32_Process -Filter \"Name='node.exe'\" -ErrorAction SilentlyContinue | ? { $$_.ExecutablePath -and ([IO.Path]::GetFullPath($$_.ExecutablePath) -ieq $$target) } | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
      Pop $0
    ${EndIf}
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\resources\rubato\*.*"
    Push $0
    Push $1
    Push $2
    System::Call 'kernel32::GetCurrentProcessId()i.r0'
    System::Call 'kernel32::GetTickCount()i.r2'
    GetFullPathName $1 "$INSTDIR\.."
    ClearErrors
    Rename "$INSTDIR\resources\rubato" "$1\.rubato-old-bundle-$0-$2"
    ${If} ${Errors}
      ClearErrors
      RMDir /r "$INSTDIR\resources\rubato"
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

; Whatever else makes the old uninstaller give up, its files are removed in place and the install
; goes on instead of leaving the old version. A per-user one-click install reuses the old folder,
; so that is $INSTDIR.
!macro customUnInstallCheck
  ${If} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  ${ElseIf} $R0 != 0
    DetailPrint `Old uninstaller failed with $R0; removing the old files in place.`
    SetOutPath $TEMP
    RMDir /r $INSTDIR
    ClearErrors
  ${EndIf}
!macroend
