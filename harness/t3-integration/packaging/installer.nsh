!macro customInstall
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${IfNot} ${FileExists} "$newStartMenuLink"
      !insertmacro createMenuDirectory
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${EndIf}
  !endif
!macroend

; An update runs the old version's uninstaller, which first moves every installed file into its
; own temp folder, 13 characters deeper than the install folder. The engine bundle has paths within
; that margin of Windows' 260-character limit, so the move failed, the old uninstaller put every
; file back and the update was cancelled: Windows kept starting the old version. Once the app is
; closed, the engine bundle is removed in place, where its paths still fit.
!macro customCheckAppRunning
  !insertmacro _CHECK_APP_RUNNING
  RMDir /r "$INSTDIR\resources\rubato"
!macroend

; Whatever else makes the old uninstaller give up, its files are removed in place and the install
; goes on instead of leaving the old version.
!macro customUnInstallCheck
  ${If} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  ${ElseIf} $R0 != 0
  ${AndIf} $installationDir != ""
    DetailPrint `Old uninstaller failed with $R0; removing the old files in place.`
    SetOutPath $TEMP
    RMDir /r $installationDir
    ClearErrors
  ${EndIf}
!macroend
