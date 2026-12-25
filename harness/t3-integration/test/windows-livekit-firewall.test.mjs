import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { livekitConfig } from '../../companion/call-agent/livekit.mjs';

const include = fileURLToPath(new URL('../packaging/livekit-firewall.nsh', import.meta.url));
const installerHook = fileURLToPath(new URL('../packaging/installer.nsh', import.meta.url));

function scratch(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-firewall-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the LiveKit firewall uses fixed rule IDs, matches the runtime media ports, and leaves other rules untouched', t => {
  const configPath = path.join(scratch(t), 'livekit.yaml');
  livekitConfig(configPath);
  const config = readFileSync(configPath, 'utf8');
  const port = field => config.match(new RegExp(`\\b${field}: (\\d+)`))[1];
  const macro = readFileSync(include, 'utf8');
  assert.ok(macro.includes(`Allow-Media '\${RUBATO_LIVEKIT_TCP_RULE}' TCP ${port('tcp_port')}`));
  assert.ok(macro.includes(`Allow-Media '\${RUBATO_LIVEKIT_UDP_RULE}' UDP '${port('port_range_start')}-${port('port_range_end')}'`));
  assert.match(macro, /Direction='Inbound';Action='Allow'.*RemoteAddress='\$\{RUBATO_TAILNET_ADDRESSES\}'/);
  assert.match(macro, /100\.64\.0\.0\/10,fd7a:115c:a1e0::\/48/);
  assert.match(macro, /Get-NetFirewallRule -Name \$\$id.*Set-NetFirewallRule @media.*New-NetFirewallRule @media/);
  assert.match(macro, /\.Name -in '\$\{RUBATO_LIVEKIT_TCP_RULE\}','\$\{RUBATO_LIVEKIT_UDP_RULE\}'.*Remove-NetFirewallRule -Name \$\$rule\.Name/);
  assert.doesNotMatch(macro, /\$INSTDIR|program=|livekit-server\.exe/i);
  assert.match(macro, /\$\{If\} \$0 != 0[\s\S]*MB_DEFBUTTON2[\s\S]*\/SD IDNO[\s\S]*ExecShell "runas"[\s\S]*ClearErrors/);
  assert.doesNotMatch(macro, /SetErrorLevel|\bAbort\b|\bQuit\b/);
});

test('packaging/installer.nsh wires both install and uninstall LiveKit firewall hooks', () => {
  const source = readFileSync(installerHook, 'utf8');
  assert.match(source, /!addincludedir "\$\{__FILEDIR__\}"\r?\n!include "livekit-firewall\.nsh"/);
  assert.doesNotMatch(source, /!include\s+"[^"]*\//);
  assert.match(source, /!macro customInstall[\s\S]*!insertmacro rubatoInstallLiveKitFirewall 1[\s\S]*!insertmacro rubatoInstallLiveKitFirewall 2[\s\S]*!insertmacro rubatoInstallLiveKitFirewall 0[\s\S]*!macroend/);
  assert.match(source, /!macro customUnInstall[\s\S]*\$\{IfNot\} \$\{isUpdated\}[\s\S]*\$\{GetOptions\} \$R0 "\/S" \$R1[\s\S]*!insertmacro rubatoUninstallLiveKitFirewall 2[\s\S]*!insertmacro rubatoUninstallLiveKitFirewall 0[\s\S]*!macroend/);
});

test('makensis compiles both the unprivileged installer and uninstaller firewall hooks', t => {
  const compiler = process.env.MAKENSIS || 'makensis';
  if (spawnSync(compiler, ['-VERSION']).error?.code === 'ENOENT') return t.skip('makensis is not installed');
  const dir = scratch(t);
  const script = path.join(dir, 'firewall.nsi');
  writeFileSync(script, `Unicode true
Name "Rubato Firewall Fixture"
OutFile "firewall.exe"
RequestExecutionLevel user
!include LogicLib.nsh
!include "${include}"
Section
  !insertmacro rubatoInstallLiveKitFirewall 1
  !insertmacro rubatoInstallLiveKitFirewall 0
  !insertmacro rubatoInstallLiveKitFirewall 2
  WriteUninstaller "$TEMP\\rubato-firewall-uninstall.exe"
SectionEnd
Section "un.Uninstall"
  !insertmacro rubatoUninstallLiveKitFirewall 1
  !insertmacro rubatoUninstallLiveKitFirewall 0
  !insertmacro rubatoUninstallLiveKitFirewall 2
SectionEnd
`);
  const output = spawnSync(compiler, ['-WX', '-V3', script], { cwd: dir, encoding: 'utf8' });
  assert.equal(output.status, 0, output.error?.message ?? `${output.stdout}\n${output.stderr}`);
});
