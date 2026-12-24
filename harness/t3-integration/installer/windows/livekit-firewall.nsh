!ifndef RUBATO_LIVEKIT_FIREWALL_NSH
!define RUBATO_LIVEKIT_FIREWALL_NSH

!define RUBATO_LIVEKIT_TCP_RULE "Rubato-LiveKit-Media-TCP"
!define RUBATO_LIVEKIT_UDP_RULE "Rubato-LiveKit-Media-UDP"
!define RUBATO_TAILNET_ADDRESSES "100.64.0.0/10,fd7a:115c:a1e0::/48"
!define RUBATO_FIREWALL_PS "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
!define RUBATO_FIREWALL_PS_FLAGS "-NoProfile -NonInteractive -WindowStyle Hidden -Command"

; Fixed rule IDs and ports, never the path of the LiveKit binary in a replaceable slot.
; Use the same command for the already-elevated and optional runas paths. No mutable
; script in the user's temp folder will be executed as administrator.
; Direct interactive setup may explain the change before asking (1). An interactive
; bootstrapper or uninstaller that already showed UI but set NSIS silent uses UAC
; itself for consent (2). Background or unattended operations never prompt (0).
!macro rubatoLiveKitFirewallCommand operation allowPrompt
  Push $0
  ClearErrors
  nsExec::Exec /TIMEOUT=15000 `"${RUBATO_FIREWALL_PS}" ${RUBATO_FIREWALL_PS_FLAGS} "& { ${operation} }"`
  Pop $0
  ${If} $0 != 0
    ${If} ${allowPrompt} == 1
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Let Rubato ask Windows for administrator permission to update the firewall rules for companion call audio?" /SD IDNO IDNO +2
      ExecShell "runas" "${RUBATO_FIREWALL_PS}" `${RUBATO_FIREWALL_PS_FLAGS} "& { ${operation} }"` SW_HIDE
    ${ElseIf} ${allowPrompt} == 2
      ExecShell "runas" "${RUBATO_FIREWALL_PS}" `${RUBATO_FIREWALL_PS_FLAGS} "& { ${operation} }"` SW_HIDE
    ${Else}
      DetailPrint "Rubato could not update the LiveKit media firewall rules. Administrator permission may be required."
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $0
!macroend

!macro rubatoInstallLiveKitFirewall allowPrompt
  !insertmacro rubatoLiveKitFirewallCommand \
    "$$ErrorActionPreference='Stop'; function Allow-Media($$id,$$proto,$$ports) { $$media=@{Name=$$id;Direction='Inbound';Action='Allow';Enabled='True';Profile='Any';Protocol=$$proto;LocalPort=$$ports;RemoteAddress='${RUBATO_TAILNET_ADDRESSES}'.Split(',')}; if (Get-NetFirewallRule -Name $$id -ErrorAction SilentlyContinue) { Set-NetFirewallRule @media } else { New-NetFirewallRule @media -DisplayName ('Rubato LiveKit media (' + $$proto + ')') } }; Allow-Media '${RUBATO_LIVEKIT_TCP_RULE}' TCP 7881; Allow-Media '${RUBATO_LIVEKIT_UDP_RULE}' UDP '50000-50100'" ${allowPrompt}
!macroend

!macro rubatoUninstallLiveKitFirewall allowPrompt
  !insertmacro rubatoLiveKitFirewallCommand \
    "$$ErrorActionPreference='Stop'; foreach ($$rule in (Get-NetFirewallRule)) { if ($$rule.Name -in '${RUBATO_LIVEKIT_TCP_RULE}','${RUBATO_LIVEKIT_UDP_RULE}') { Remove-NetFirewallRule -Name $$rule.Name } }" ${allowPrompt}
!macroend

!endif
