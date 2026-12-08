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
; file back and the update was cancelled: Windows kept starting the old version. Once the app is
; closed, the engine bundle is removed in place, where its paths still fit. Defining this hook makes
; electron-builder skip what its own check needs, so those two lines come along.
!include "getProcessInfo.nsh"
Var pid
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  RMDir /r "$INSTDIR\resources\rubato"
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
