<#
.SYNOPSIS
  Builds Rubato-Installer.exe (32-bit, static CRT) with MSVC, runs its tests and optionally signs it.

.DESCRIPTION
  1. Finds Visual Studio with vswhere and loads the x86 compiler environment.
  2. Builds and runs tests\core_tests.exe (feed parsing, URL, hash and text checks).
  3. Compiles res\installer.rc (icon, version, manifest) and the installer.
  4. Checks the exe imports only Windows system DLLs and stays under 1 MB.
  5. Signs it when Azure Trusted Signing or WIN_CSC_LINK secrets are set, same variables as
     desktop-release.yml; otherwise leaves it unsigned.
  6. Runs "Rubato-Installer.exe --self-test" (needs internet: fetches latest.yml from GitHub and
     the first byte of the installer it names) unless -SkipSelfTest.
  7. With -PreviewDir, renders each window state to PNG (no network) for visual review.
  8. Copies Rubato-Installer.exe to -OutDir.
#>
[CmdletBinding()]
param(
  [string]$OutDir = (Join-Path $PSScriptRoot 'dist'),
  [switch]$SkipSelfTest,
  [string]$PreviewDir = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$Root = $PSScriptRoot
$Build = Join-Path $Root 'build'
$ExeName = 'Rubato-Installer.exe'

function Invoke-Native([string]$What, [scriptblock]$Command) {
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

function Import-MsvcEnvironment {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  if (-not (Test-Path $vswhere)) { throw 'vswhere.exe not found: install Visual Studio Build Tools with the C++ workload.' }
  $vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (-not $vs) { throw 'Visual Studio with MSVC (VC.Tools.x86.x64) not found.' }
  $vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvarsall.bat'
  $hostArch = if ([Environment]::Is64BitOperatingSystem) { 'x64_x86' } else { 'x86' }
  $envDump = & cmd.exe /c "`"$vcvars`" $hostArch >nul && set"
  if ($LASTEXITCODE -ne 0) { throw "vcvarsall.bat $hostArch failed" }
  foreach ($line in $envDump) {
    if ($line -match '^([^=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process') }
  }
}

function Get-SignTool {
  $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  $tool = Get-ChildItem -Path $kits -Filter signtool.exe -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.DirectoryName -like '*\x64' } | Sort-Object FullName | Select-Object -Last 1
  if (-not $tool) { throw 'signtool.exe not found in the Windows SDK.' }
  return $tool.FullName
}

function Test-Env([string[]]$Names) {
  foreach ($n in $Names) {
    $v = [Environment]::GetEnvironmentVariable($n)
    if ([string]::IsNullOrWhiteSpace($v)) { return $false }
  }
  return $true
}

function Invoke-Signing([string]$Exe) {
  $azure = 'AZURE_TRUSTED_SIGNING_ENDPOINT', 'AZURE_TRUSTED_SIGNING_ACCOUNT_NAME',
    'AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME', 'AZURE_TRUSTED_SIGNING_PUBLISHER_NAME'
  if (Test-Env $azure) {
    Write-Host 'Signing with Azure Trusted Signing (AZURE_TENANT_ID/CLIENT_ID/CLIENT_SECRET credentials)'
    if (-not (Get-Module -ListAvailable -Name TrustedSigning)) {
      Install-PackageProvider -Name NuGet -MinimumVersion 2.8.5.201 -Force -Scope CurrentUser | Out-Null
      Install-Module -Name TrustedSigning -MinimumVersion 0.5.0 -Force -Repository PSGallery -Scope CurrentUser
    }
    Invoke-TrustedSigning -Endpoint $env:AZURE_TRUSTED_SIGNING_ENDPOINT.Trim() `
      -CodeSigningAccountName $env:AZURE_TRUSTED_SIGNING_ACCOUNT_NAME.Trim() `
      -CertificateProfileName $env:AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME.Trim() `
      -Files $Exe -FileDigest SHA256 -TimestampRfc3161 'http://timestamp.acs.microsoft.com' -TimestampDigest SHA256
  } elseif (Test-Env @('WIN_CSC_LINK')) {
    Write-Host 'Signing with WIN_CSC_LINK certificate'
    $link = $env:WIN_CSC_LINK.Trim()
    $pfx = Join-Path $Build 'signing.pfx'
    try {
      # A base64 certificate is far longer than a path; Test-Path on it throws in Windows PowerShell 5.1.
      $isPath = $link.Length -lt 260 -and $link -notmatch '[\r\n]' -and (Test-Path -LiteralPath $link)
      if ($isPath) { Copy-Item -LiteralPath $link $pfx -Force }
      elseif ($link -match '^https://') { Invoke-WebRequest -Uri $link -OutFile $pfx -UseBasicParsing }
      else { [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String(($link -replace '^data:[^,]*,', ''))) }
      $signtool = Get-SignTool
      $signArgs = @('sign', '/f', $pfx, '/fd', 'sha256', '/tr', 'http://timestamp.digicert.com', '/td', 'sha256')
      if (Test-Env @('WIN_CSC_KEY_PASSWORD')) { $signArgs += @('/p', $env:WIN_CSC_KEY_PASSWORD) }
      Invoke-Native 'signtool sign' { & $signtool @signArgs $Exe | Out-Host }
    } finally {
      Remove-Item -LiteralPath $pfx -Force -ErrorAction SilentlyContinue
    }
  } else {
    Write-Host 'No signing secrets set: Rubato-Installer.exe stays unsigned.'
    return
  }
  $sig = Get-AuthenticodeSignature -FilePath $Exe
  if ($sig.Status -ne 'Valid') { throw "Signature check failed: $($sig.Status) $($sig.StatusMessage)" }
  Write-Host "Signed by: $($sig.SignerCertificate.Subject)"
}

function Invoke-SelfTest([string]$Exe) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Exe
  $psi.Arguments = '--self-test'
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEnd()
  if (-not $p.WaitForExit(120000)) { $p.Kill(); throw 'self-test timed out' }
  Write-Host $out
  if ($p.ExitCode -ne 0) { throw "self-test failed with exit code $($p.ExitCode)" }
}

Import-MsvcEnvironment
Remove-Item -Recurse -Force $Build -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $Build, (Join-Path $Build 'obj'), (Join-Path $Build 'testobj') | Out-Null

$common = @('/nologo', '/std:c++17', '/EHsc', '/W4', '/utf-8', '/MT', '/permissive-', '/DUNICODE', '/D_UNICODE', '/DNOMINMAX')
$core = @("$Root\src\core\feed.cpp", "$Root\src\core\text.cpp")

Write-Host '== core tests'
$tests = Join-Path $Build 'core_tests.exe'
# Objects land in the current directory, so each compile runs from its own object folder.
Push-Location (Join-Path $Build 'testobj')
try { Invoke-Native 'core tests build' { & cl.exe @common /O1 "/Fe$tests" "$Root\tests\core_tests.cpp" @core | Out-Host } } finally { Pop-Location }
Invoke-Native 'core tests' { & $tests | Out-Host }

Write-Host '== resources'
Push-Location (Join-Path $Root 'res')
try { Invoke-Native 'rc' { & rc.exe /nologo /fo "$Build\installer.res" installer.rc | Out-Host } } finally { Pop-Location }

Write-Host '== installer'
$exe = Join-Path $Build $ExeName
$sources = $core + @("$Root\src\win\net.cpp", "$Root\src\win\main.cpp")
# DLLs outside Windows' KnownDLLs load lazily, after main() restricts DLL search to System32, so a
# DLL planted next to the exe in Downloads is never picked up.
$link = @('/link', '/SUBSYSTEM:WINDOWS', '/MANIFEST:NO', '/DYNAMICBASE', '/NXCOMPAT', '/guard:cf', '/OPT:REF', '/OPT:ICF',
  'winhttp.lib', 'bcrypt.lib', 'gdiplus.lib', 'comctl32.lib', 'user32.lib', 'gdi32.lib', 'advapi32.lib', 'kernel32.lib',
  'delayimp.lib', '/DELAYLOAD:winhttp.dll', '/DELAYLOAD:bcrypt.dll', '/DELAYLOAD:gdiplus.dll')
Push-Location (Join-Path $Build 'obj')
try {
  Invoke-Native 'installer build' { & cl.exe @common /O1 /Gy /Gw /GS /guard:cf "/Fe$exe" @sources "$Build\installer.res" @link | Out-Host }
} finally { Pop-Location }

$allowed = 'KERNEL32.dll', 'USER32.dll', 'GDI32.dll', 'ADVAPI32.dll', 'COMCTL32.dll', 'WINHTTP.dll', 'bcrypt.dll', 'gdiplus.dll'
$imports = & dumpbin.exe /nologo /dependents $exe | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '\.dll$' }
$unexpected = $imports | Where-Object { $allowed -notcontains $_ }
if ($unexpected) { throw "Unexpected DLL imports (static CRT expected): $($unexpected -join ', ')" }
Write-Host "Imports: $($imports -join ', ')"

Invoke-Signing $exe

$size = (Get-Item $exe).Length
if ($size -ge 1MB) { throw "$ExeName is $size bytes, over the 1 MB budget" }
Write-Host ("Size: {0:N0} bytes" -f $size)

if ($SkipSelfTest) { Write-Host '== self-test skipped' } else { Write-Host '== self-test'; Invoke-SelfTest $exe }

if ($PreviewDir) {
  # Screenshots are for people to look at; a runner without a usable desktop only warns.
  Write-Host '== previews'
  New-Item -ItemType Directory -Force -Path $PreviewDir | Out-Null
  $shots = @(
    @('checking', 'ko', 'light'), @('downloading', 'ko', 'light'), @('verifying', 'ko', 'light'),
    @('installing', 'ko', 'light'), @('done', 'ko', 'light'), @('error', 'ko', 'light'),
    @('unsupported', 'ko', 'light'), @('downloading', 'ko', 'dark'), @('error', 'ko', 'dark'),
    @('downloading', 'en', 'light'), @('error', 'en', 'dark'))
  foreach ($s in $shots) {
    $png = Join-Path (Resolve-Path $PreviewDir) ("windows-{0}-{1}-{2}.png" -f $s[0], $s[1], $s[2])
    $p = Start-Process -FilePath $exe -ArgumentList '--preview', $s[0], '--lang', $s[1], '--theme', $s[2], '--screenshot', "`"$png`"" -PassThru
    if (-not $p.WaitForExit(15000)) { $p.Kill(); Write-Warning "preview $($s -join ' ') timed out"; continue }
    if (Test-Path $png) { Write-Host "  $png" } else { Write-Warning "preview $($s -join ' ') produced no image" }
  }
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$final = Join-Path (Resolve-Path $OutDir) $ExeName
Copy-Item $exe $final -Force
Write-Host "SHA-256: $((Get-FileHash -Algorithm SHA256 $final).Hash)"
Write-Host "Output: $final"
