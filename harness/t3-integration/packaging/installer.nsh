!addincludedir "${__FILEDIR__}"
!include "livekit-firewall.nsh"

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
    Push $1
    ClearErrors
    GetTempFileName $1 "$PROFILE\.rubato"
    IfErrors launcherSkip
    ClearErrors
    FileOpen $0 "$1" w
    IfErrors launcherDone
    ClearErrors
    FileWrite $0 `CreateObject("WScript.Shell").Run """$appExe""", 1, False$\r$\n`
    FileClose $0
    IfErrors launcherDone
    ; Replace only the completed launcher. On lock or disk-full, leave the old one intact.
    System::Call 'kernel32::MoveFileExW(w r1, w "$PROFILE\.rubato\Launch-Rubato.vbs", i 9)i.r0'
    launcherDone:
    Delete "$1"
    launcherSkip:
    ClearErrors
    Pop $1
    Pop $0
  ${EndIf}
  ; Allow Tailscale-scoped LiveKit WebRTC media ports without failing non-admin installs.
  ${IfNot} ${Silent}
    !insertmacro rubatoInstallLiveKitFirewall 1
  ${ElseIf} ${isForceRun}
  ${AndIfNot} ${isUpdated}
    !insertmacro rubatoInstallLiveKitFirewall 2
  ${ElseIfNot} ${isUpdated}
    !insertmacro rubatoInstallLiveKitFirewall 0
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Delete "${RUBATO_LIVEKIT_PROGRAM}"
    RMDir "$LOCALAPPDATA\Rubato\call"
    Push $R0
    Push $R1
    ClearErrors
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "/S" $R1
    ${If} ${Errors}
      ClearErrors
      !insertmacro rubatoUninstallLiveKitFirewall 2
    ${Else}
      !insertmacro rubatoUninstallLiveKitFirewall 0
    ${EndIf}
    ClearErrors
    Pop $R1
    Pop $R0
  ${EndIf}
!macroend

; The stock section runs the previous (possibly legacy) uninstaller BEFORE
; extraction. Select our per-user section just for the installer pass. Leave
; electron-builder in charge of generating and signing its normal uninstaller.
!ifndef BUILD_UNINSTALLER
  !define RUBATO_SECTION_DIR "${__FILEDIR__}/nsis"
  !macro customInit
    !cd "${RUBATO_SECTION_DIR}"
    ; installUtil.nsh still declares the old uninstall helpers. We never run
    ; them: while extracting or after a power cut the old app must still work.
    !pragma warning disable 6010
  !macroend
!endif
