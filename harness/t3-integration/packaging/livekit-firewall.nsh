!ifndef RUBATO_LIVEKIT_FIREWALL_NSH
!define RUBATO_LIVEKIT_FIREWALL_NSH

!define RUBATO_LIVEKIT_TCP_RULE "Rubato-LiveKit-Media-TCP"
!define RUBATO_LIVEKIT_UDP_RULE "Rubato-LiveKit-Media-UDP"
!define RUBATO_TAILNET_ADDRESSES "100.64.0.0/10,fd7a:115c:a1e0::/48"
!define RUBATO_LIVEKIT_PROGRAM "$LOCALAPPDATA\Rubato\call\livekit-server.exe"
!define RUBATO_FIREWALL_PS "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
!define RUBATO_FIREWALL_PS_FLAGS "-NoProfile -NonInteractive -WindowStyle Hidden -Command"

; Fixed rule IDs, ports, and the stable per-user LiveKit executable path (never a
; hash-versioned rt\<sha> slot). Windows Defender Firewall requires a -Program-bound
; inbound rule to suppress its "Windows Security Alert" popup when livekit-server.exe
; binds 0.0.0.0:7881; port-only rules alone do not suppress the popup.
; Run a read-only check before writing so already-configured reinstalls and clean
; uninstalls exit 0 without touching the firewall or prompting UAC.
; Use the same command for the already-elevated and optional runas paths. No mutable
; script in the user's temp folder will be executed as administrator.
; Direct interactive setup may explain the change before asking (1). An interactive
; bootstrapper or uninstaller that already showed UI but set NSIS silent uses UAC
; itself for consent (2). Background or unattended operations never prompt (0).
!macro rubatoEscapePsSingleQuote input outVar
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $R0 "${input}"
  StrCpy $R1 ""
  StrLen $R2 $R0
  StrCpy $R3 0
  ${DoWhile} $R3 < $R2
    StrCpy ${outVar} $R0 1 $R3
    ${If} ${outVar} == "'"
      StrCpy $R1 "$R1''"
    ${Else}
      StrCpy $R1 "$R1${outVar}"
    ${EndIf}
    IntOp $R3 $R3 + 1
  ${Loop}
  StrCpy ${outVar} $R1
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

!macro rubatoLiveKitFirewallCommand checkOp applyOp allowPrompt
  Push $0
  ClearErrors
  nsExec::Exec /TIMEOUT=15000 `"${RUBATO_FIREWALL_PS}" ${RUBATO_FIREWALL_PS_FLAGS} "& { ${checkOp} }"`
  Pop $0
  ${If} $0 != 0
    ClearErrors
    nsExec::Exec /TIMEOUT=15000 `"${RUBATO_FIREWALL_PS}" ${RUBATO_FIREWALL_PS_FLAGS} "& { ${applyOp} }"`
    Pop $0
    ${If} $0 != 0
      ${If} ${allowPrompt} == 1
        MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Let Rubato ask Windows for administrator permission to update the firewall rules for companion call audio?" /SD IDNO IDNO +2
        ExecShell "runas" "${RUBATO_FIREWALL_PS}" `${RUBATO_FIREWALL_PS_FLAGS} "& { ${applyOp} }"` SW_HIDE
      ${ElseIf} ${allowPrompt} == 2
        ExecShell "runas" "${RUBATO_FIREWALL_PS}" `${RUBATO_FIREWALL_PS_FLAGS} "& { ${applyOp} }"` SW_HIDE
      ${Else}
        DetailPrint "Rubato could not update the LiveKit media firewall rules. Administrator permission may be required."
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $0
!macroend

!macro rubatoInstallLiveKitFirewall allowPrompt
  Push $1
  !insertmacro rubatoEscapePsSingleQuote "${RUBATO_LIVEKIT_PROGRAM}" $1
  !insertmacro rubatoLiveKitFirewallCommand \
    "$$p='$1';function ok($$n,$$r,$$o){$$x=Get-NetFirewallRule -Name $$n -EA Stop;$$f=$$x|Get-NetFirewallPortFilter;$$d=@(($$x|Get-NetFirewallAddressFilter).RemoteAddress);$$x.Enabled -eq 'True' -and $$x.Direction -eq 'Inbound' -and $$x.Action -eq 'Allow' -and $$x.Profile -eq 'Any' -and ($$x|Get-NetFirewallApplicationFilter).Program -ieq $$p -and $$f.Protocol -ieq $$r -and (@($$f.LocalPort)-join',') -eq $$o -and $$d.Count -eq 2 -and ($$d -contains '100.64.0.0/10' -or $$d -contains '100.64.0.0/255.192.0.0') -and $$d -contains 'fd7a:115c:a1e0::/48'};if((ok '${RUBATO_LIVEKIT_TCP_RULE}' TCP '7881')-and(ok '${RUBATO_LIVEKIT_UDP_RULE}' UDP '50000-50100')){exit 0};exit 1" \
    "$$ErrorActionPreference='Stop';$$p='$1';$$t='${RUBATO_TAILNET_ADDRESSES}'.Split(',');function am($$n,$$r,$$o){$$m=@{Name=$$n;Direction='Inbound';Action='Allow';Enabled='True';Profile='Any';Program=$$p;Protocol=$$r;LocalPort=$$o;RemoteAddress=$$t};if(Get-NetFirewallRule -Name $$n -EA SilentlyContinue){Set-NetFirewallRule @m}else{New-NetFirewallRule @m -DisplayName ('Rubato LiveKit media ('+$$r+')')}};am '${RUBATO_LIVEKIT_TCP_RULE}' TCP '7881';am '${RUBATO_LIVEKIT_UDP_RULE}' UDP '50000-50100'" \
    ${allowPrompt}
  Pop $1
!macroend

!macro rubatoUninstallLiveKitFirewall allowPrompt
  !insertmacro rubatoLiveKitFirewallCommand \
    "foreach($$r in (Get-NetFirewallRule -EA Stop)){if($$r.Name -in '${RUBATO_LIVEKIT_TCP_RULE}','${RUBATO_LIVEKIT_UDP_RULE}'){exit 1}};exit 0" \
    "$$ErrorActionPreference='Stop';foreach($$r in (Get-NetFirewallRule)){if($$r.Name -in '${RUBATO_LIVEKIT_TCP_RULE}','${RUBATO_LIVEKIT_UDP_RULE}'){Remove-NetFirewallRule -Name $$r.Name}}" \
    ${allowPrompt}
!macroend

!endif
