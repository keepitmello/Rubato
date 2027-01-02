; One-click, current-user x64. Keep the two locations siblings (never nest
; versions). The inactive slot can be retired by one same-volume rename even
; on <=0.1.43, whose loose runtime would overflow the old uninstaller's paths.
!include "installer.nsh"
InitPluginsDir
!insertmacro setLinkVars
SetOutPath $TEMP
Var /GLOBAL previousSlot
Var /GLOBAL canonicalSlot
Var /GLOBAL retiredSlot
StrCpy $previousSlot ""
; A failed first install may have left only part of the payload. The registry
; names the last committed slot, not an exe that happened to be written first.
ReadRegStr $4 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
${If} $4 == "$INSTDIR"
${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  StrCpy $previousSlot "$INSTDIR"
  StrCpy $0 "$INSTDIR" 3 -3
  ${If} $0 == ".rb"
    StrCpy $INSTDIR "$INSTDIR" -3
  ${Else}
    StrCpy $INSTDIR "$INSTDIR.rb"
  ${EndIf}
${EndIf}

; Drop only an empty destination (e.g. an interrupted first install).
RMDir "$INSTDIR"
; Never remove a directory that is not a retired Rubato installation.
${If} ${FileExists} "$INSTDIR\*.*"
  ${If} ${FileExists} "$INSTDIR\.rubato-slot"
  ${OrIf} ${FileExists} "$INSTDIR\resources\rubato-bundle.json"
  ${OrIf} ${FileExists} "$INSTDIR\resources\rubato\bundle.json"
    System::Call 'kernel32::GetCurrentProcessId()i.r0'
    StrCpy $pid $0
    System::Call 'kernel32::GetTickCount()i.r2'
    GetFullPathName $1 "$INSTDIR\.."
    StrCpy $3 0
    retireSlot:
      ClearErrors
      Rename "$INSTDIR" "$1\.rubato-old-bundle-$pid-$2"
      ${If} ${Errors}
        IntOp $3 $3 + 1
        ${If} $3 >= 60
          Goto installFailed
        ${EndIf}
        Sleep 1000
        Goto retireSlot
      ${EndIf}
  ${Else}
    Goto installFailed
  ${EndIf}
${EndIf}

; Update work competes with the foreground on slow Windows machines.
${If} ${Silent}
${AndIf} ${isUpdated}
  System::Call 'kernel32::SetPriorityClass(p -1, i 0x00004000)i'
  ; Lower disk I/O and memory page priority to background too (PROCESS_MODE_BACKGROUND_BEGIN).
  System::Call 'kernel32::SetPriorityClass(p -1, i 0x00100000)i'
${EndIf}
ClearErrors
SetOutPath "$INSTDIR"
IfErrors installFailed
FileOpen $0 "$INSTDIR\.rubato-slot" w
IfErrors installFailed
FileClose $0
; preCompressedFileExtensions routes the tar.zst around 7z-out. Do not let
; makensis re-compress it either: keep block-map boundaries stable.
SetCompress off
!insertmacro x64_app_files
IfErrors installFailed
; Inactive slot: extract straight to its final volume. No extra 1 GiB
; 7z-out + CopyFiles pass, and never retry by overwriting the running app.
ClearErrors
Nsis7z::Extract "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
IfErrors installFailed
!ifmacrodef customFiles_x64
  !insertmacro customFiles_x64
  IfErrors installFailed
!endif
File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
IfErrors installFailed
${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
${OrIfNot} ${FileExists} "$INSTDIR\resources\app.asar"
${OrIfNot} ${FileExists} "$INSTDIR\resources\server.asar"
${OrIfNot} ${FileExists} "$INSTDIR\resources\engine\node.exe"
${OrIfNot} ${FileExists} "$INSTDIR\resources\rubato-bundle.json"
${OrIfNot} ${FileExists} "$INSTDIR\resources\rubato-deps.tar.zst"
${OrIfNot} ${FileExists} "$INSTDIR\resources\rubato-engine-deps.tar.zst"
${OrIfNot} ${FileExists} "$INSTDIR\resources\rubato-assets.tar.zst"
${OrIfNot} ${FileExists} "$INSTDIR\resources\rubato-app.tar.zst"
  Goto installFailed
${EndIf}
SetOutPath $TEMP
; A --updated handoff can beat the old process exit. Probe only that image.
${If} $previousSlot != ""
  StrCpy $3 0
  waitPrevious:
    System::Call 'kernel32::CreateFileW(w "$previousSlot\${APP_EXECUTABLE_FILENAME}", i 0x40000000, i 7, p 0, i 3, i 0, p 0)p.r0 ?e'
    Pop $1
    ${If} $0 == -1
      ${If} $1 == 2
      ${OrIf} $1 == 3
        Goto previousExited
      ${EndIf}
      IntOp $3 $3 + 1
      ${If} ${Silent}
        ${If} $3 >= 240
          Goto installFailed
        ${EndIf}
      ${ElseIf} $3 >= 8
        StrCpy $3 0
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" IDRETRY waitPrevious IDCANCEL installCancelled
      ${EndIf}
      Sleep 250
      Goto waitPrevious
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r0)'
  previousExited:
    ; Keep taskbar pins pointed at the usual path. A detached worker can lock
    ; the old directory even after the image exits: publish the sibling then.
    StrCpy $canonicalSlot "$INSTDIR"
    StrCpy $0 "$INSTDIR" 3 -3
    ${If} $0 == ".rb"
      StrCpy $canonicalSlot "$INSTDIR" -3
    ${EndIf}
    System::Call 'kernel32::GetCurrentProcessId()i.r0'
    StrCpy $pid $0
    System::Call 'kernel32::GetTickCount()i.r2'
    GetFullPathName $1 "$INSTDIR\.."
    StrCpy $retiredSlot "$1\.rubato-old-bundle-$pid-$2"
    ; When installing directly to canonical, the .rb slot stays bootable
    ; until registry and shortcuts have switched. Otherwise keep these two
    ; renames adjacent and restore the old slot on a failed promotion.
    ${If} $INSTDIR != $canonicalSlot
      ClearErrors
      Rename "$previousSlot" "$retiredSlot"
      ${IfNot} ${Errors}
        ClearErrors
        Rename "$INSTDIR" "$canonicalSlot"
        ${If} ${Errors}
          Rename "$retiredSlot" "$previousSlot"
          Goto installFailed
        ${EndIf}
        StrCpy $INSTDIR "$canonicalSlot"
      ${EndIf}
    ${EndIf}
    ClearErrors
${EndIf}
StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
ClearErrors
!insertmacro registryAddInstallInfo
Var /GLOBAL keepShortcuts
StrCpy $keepShortcuts "false"
!insertmacro addStartMenuLink $keepShortcuts
${If} $previousSlot == ""
${OrIf} ${FileExists} "$newDesktopLink"
  !insertmacro addDesktopLink $keepShortcuts
${EndIf}
!insertmacro customInstall
${If} $previousSlot != ""
${AndIf} $previousSlot != $canonicalSlot
  ReadRegStr $4 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $4 == $INSTDIR
    Rename "$previousSlot" "$retiredSlot"
  ${EndIf}
${EndIf}
; Preserve electron-updater's cached old installer for differential download.
!insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
ClearErrors
StrCpy $launchLink "$appExe"
${If} ${FileExists} "$newStartMenuLink"
  StrCpy $launchLink "$newStartMenuLink"
${EndIf}
${IfNot} ${Silent}
${OrIf} ${isForceRun}
  HideWindow
  ${If} ${Silent}
  ${AndIf} ${isUpdated}
    ; Restore normal I/O and CPU priority before launching the updated app (PROCESS_MODE_BACKGROUND_END).
    System::Call 'kernel32::SetPriorityClass(p -1, i 0x00200000)i'
    System::Call 'kernel32::SetPriorityClass(p -1, i 0x00000020)i'
  ${EndIf}
  !insertmacro StartApp
${EndIf}
!insertmacro quitSuccess
installFailed:
  ${IfNot} ${Silent}
    MessageBox MB_OK|MB_ICONSTOP "Rubato installation did not complete. Close Rubato in the system tray, check available disk space and try again."
  ${EndIf}
installCancelled:
  SetErrorLevel 2
  Quit
