// Mobile app installation & Tailscale setup helpers for /rubato/app/* (service.mjs).
//
// Gives desktop users a single place to install the Rubato Android APK, install/sign in to
// Tailscale on this machine and their phone, and know when Tailscale HTTPS is ready for pairing.
// iOS TestFlight stays inactive until a public TestFlight invite link is configured here.
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync as fsExistsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const RUBATO_ANDROID_LATEST_APK_URL =
  'https://github.com/keepitmello/Rubato/releases/latest/download/Rubato.apk';
export const RUBATO_ANDROID_RELEASE_BASE_URL =
  'https://github.com/keepitmello/Rubato/releases/download';

/** Set to https://testflight.apple.com/join/... once the external TestFlight public link is live. */
export const RUBATO_TESTFLIGHT_PUBLIC_URL = null;

export const TAILSCALE_ANDROID_PLAY_URL =
  'https://play.google.com/store/apps/details?id=com.tailscale.ipn';
export const TAILSCALE_IOS_APPSTORE_URL =
  'https://apps.apple.com/app/tailscale/id1470499037';
export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
export const TAILSCALE_MAC_PKG_URL = 'https://pkgs.tailscale.com/stable/Tailscale-latest-macos.pkg';
export const TAILSCALE_WIN_EXE_URL = 'https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe';
export const TAILSCALE_DNS_ADMIN_URL = 'https://login.tailscale.com/admin/dns';

const STATUS_TIMEOUT_MS = 4_000;
const INSTALLER_DOWNLOAD_TIMEOUT_MS = 120_000;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function resolveApkDownloadUrl(releaseVersion) {
  if (typeof releaseVersion === 'string' && releaseVersion.trim().length > 0) {
    const tag = releaseVersion.startsWith('v') ? releaseVersion.trim() : `v${releaseVersion.trim()}`;
    return `${RUBATO_ANDROID_RELEASE_BASE_URL}/${encodeURIComponent(tag)}/Rubato.apk`;
  }
  return RUBATO_ANDROID_LATEST_APK_URL;
}

export function getMobileApkInfo(options = {}) {
  const releaseVersion = options.releaseVersion ?? null;
  const androidInfo = options.androidInfo ?? null;
  const testflightUrl =
    options.testflightUrl !== undefined ? options.testflightUrl : RUBATO_TESTFLIGHT_PUBLIC_URL;
  return {
    apk: {
      downloadUrl: resolveApkDownloadUrl(releaseVersion),
      latestUrl: RUBATO_ANDROID_LATEST_APK_URL,
      releaseVersion,
      versionCode: androidInfo?.versionCode ?? null,
    },
    testflightUrl,
  };
}

function defaultExecFile(file, args, options) {
  return new Promise((resolve) => {
    execFileCallback(file, args, { ...options, windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error?.code ?? null,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });
    });
  });
}

function defaultSpawnDetached(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(file, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        ...options,
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

export function candidateTailscaleBinaries(platform = process.platform, env = process.env) {
  if (platform === 'darwin') {
    // Prefer CLI wrappers over the app bundle executable so macOS never treats the call as a GUI launch.
    return [
      '/usr/local/bin/tailscale',
      '/opt/homebrew/bin/tailscale',
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
      'tailscale',
    ];
  }
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    return [
      path.win32.join(pf, 'Tailscale', 'tailscale.exe'),
      path.win32.join(pf86, 'Tailscale', 'tailscale.exe'),
      'tailscale.exe',
    ];
  }
  return ['tailscale'];
}

export function findTailscaleAppPath(platform = process.platform, env = process.env, existsSync = fsExistsSync) {
  if (platform === 'darwin') {
    const appPath = '/Applications/Tailscale.app';
    return existsSync(appPath) ? appPath : null;
  }
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    for (const candidate of [
      path.win32.join(pf, 'Tailscale', 'tailscale-ipn.exe'),
      path.win32.join(pf86, 'Tailscale', 'tailscale-ipn.exe'),
    ]) {
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }
  return null;
}

export function parseTailscaleStatusJson(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const backendState = typeof parsed.BackendState === 'string' ? parsed.BackendState : null;
  const self = parsed.Self && typeof parsed.Self === 'object' ? parsed.Self : null;
  const rawDns = typeof self?.DNSName === 'string' ? self.DNSName.trim().replace(/\.+$/, '') : '';
  const dnsName = rawDns.length > 0 ? rawDns : null;
  const online = self?.Online === true;
  const ips = Array.isArray(self?.TailscaleIPs) ? self.TailscaleIPs : [];
  const tailscaleIp = ips.find((ip) => typeof ip === 'string' && IPV4_RE.test(ip)) ?? null;
  const capMap = self?.CapMap;
  const httpsEnabled = Array.isArray(parsed.CertDomains) && parsed.CertDomains.includes(dnsName)
    ? true
    : capMap && typeof capMap === 'object' && !Array.isArray(capMap)
      ? Object.hasOwn(capMap, 'https')
      : null;

  return {
    backendState,
    online,
    dnsName,
    httpsUrl: dnsName ? `https://${dnsName}` : null,
    tailscaleIp,
    httpsEnabled,
    // A host can have a DNSName even when MagicDNS is disabled on the tailnet.
    magicDnsEnabled: parsed.CurrentTailnet?.MagicDNSEnabled ?? null,
  };
}

/**
 * Only treats Tailscale Serve as ready when the root (`/`) handler is bound on the HTTPS
 * serve port (default 443) for this host — ignoring unrelated ports like :7443 (calls).
 */
export function parseTailscaleServeJson(stdout, dnsName = null, servePort = 443) {
  return { serveReady: Boolean(serveRoot(stdout, dnsName, servePort)) };
}

function serveRoot(stdout, dnsName, servePort) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const suffix = `:${servePort}`;
  const expectedKey =
    typeof dnsName === 'string' && dnsName.trim().length > 0
      ? `${dnsName.trim().replace(/\.+$/, '').toLowerCase()}${suffix}`
      : null;

  // Desktop can hold a foreground Serve session instead of a persistent --bg route.
  for (const config of [...Object.values(parsed.Foreground ?? {}), parsed]) {
    for (const [hostPort, hostConfig] of Object.entries(config?.Web ?? {})) {
      const normalized = hostPort.toLowerCase();
      if (expectedKey ? normalized !== expectedKey : !normalized.endsWith(suffix)) continue;
      return Object.hasOwn(hostConfig?.Handlers ?? {}, '/') ? config : null;
    }
  }
  return null;
}

export function classifyTailscaleState({
  installed,
  backendState,
  online,
  dnsName,
  magicDnsEnabled,
  httpsEnabled,
  serveReady,
}) {
  if (!installed) return 'not-installed';
  if (backendState === 'Stopped') return 'stopped';
  if (backendState === 'NeedsMachineAuth') return 'needs-approval';
  if (backendState !== 'Running' || !online) return 'needs-login';
  if (!dnsName || magicDnsEnabled === false || httpsEnabled === false) return 'needs-https';
  if (!serveReady) return 'enabling-serve';
  return 'ready';
}

export async function getMobileSetupStatus(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fsExistsSync;
  const execFile = options.execFile ?? defaultExecFile;
  const servePort = options.servePort ?? 443;
  const { apk, testflightUrl } = getMobileApkInfo(options);

  const appPath = findTailscaleAppPath(platform, env, existsSync);
  const candidates = candidateTailscaleBinaries(platform, env);

  let binary = null;
  for (const candidate of candidates) {
    if (candidate.includes('/') || candidate.includes('\\')) {
      if (existsSync(candidate)) {
        binary = candidate;
        break;
      }
    } else {
      binary = candidate;
      break;
    }
  }

  let installed = Boolean(appPath);
  let parsedStatus = null;
  let serveReady = false;

  // Tailscale.app/Contents/MacOS/Tailscale inspects terminal env vars to decide GUI vs CLI mode;
  // setting TAILSCALE_BE_CLI=1 guarantees headless CLI execution inside packaged Electron apps.
  const cliEnv = platform === 'darwin' ? { ...env, TAILSCALE_BE_CLI: '1' } : env;

  if (binary) {
    const statusRes = await execFile(binary, ['status', '--json', '--peers=false'], {
      env: cliEnv,
      timeout: STATUS_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
    });
    if (statusRes.code !== 'ENOENT') {
      installed = true;
      parsedStatus = parseTailscaleStatusJson(statusRes.stdout);
      if (parsedStatus?.backendState === 'Running') {
        const serveRes = await execFile(binary, ['serve', 'status', '--json'], {
          env: cliEnv,
          timeout: STATUS_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
        });
        if (serveRes.ok) {
          const config = serveRoot(serveRes.stdout, parsedStatus.dnsName, servePort);
          serveReady = Boolean(config);
          if (serveReady && options.verifyServe && parsedStatus.online && parsedStatus.dnsName &&
              parsedStatus.magicDnsEnabled !== false && parsedStatus.httpsEnabled !== false) {
            serveReady = await options.verifyServe(config, parsedStatus.dnsName, servePort);
          }
        }
      }
    }
  }

  const backendState = parsedStatus?.backendState ?? null;
  const online = parsedStatus?.online ?? false;
  const dnsName = parsedStatus?.dnsName ?? null;
  const httpsUrl = parsedStatus?.httpsUrl ?? null;
  const tailscaleIp = parsedStatus?.tailscaleIp ?? null;
  const httpsEnabled = parsedStatus?.httpsEnabled ?? null;

  const state = classifyTailscaleState({
    installed,
    backendState,
    online,
    dnsName,
    magicDnsEnabled: parsedStatus?.magicDnsEnabled,
    httpsEnabled,
    serveReady,
  });

  return {
    platform,
    apk,
    testflightUrl,
    tailscale: {
      state,
      installed,
      backendState,
      online,
      dnsName,
      httpsUrl,
      tailscaleIp,
      httpsEnabled,
      serveReady,
      canAutoInstall: platform === 'darwin' || platform === 'win32',
      downloadUrl: TAILSCALE_DOWNLOAD_URL,
      dnsAdminUrl: TAILSCALE_DNS_ADMIN_URL,
      androidAppUrl: TAILSCALE_ANDROID_PLAY_URL,
      iosAppUrl: TAILSCALE_IOS_APPSTORE_URL,
    },
  };
}

async function downloadFile(url, destPath, fetchImpl, timeoutMs = INSTALLER_DOWNLOAD_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const tmpPath = `${destPath}.${process.pid}.${randomUUID()}.part`;
  try {
    const response = await fetchImpl(url, { redirect: 'follow', signal: controller.signal });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`);
    }
    await mkdir(path.dirname(destPath), { recursive: true });
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tmpPath));
    await rename(tmpPath, destPath);
    return destPath;
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function installTailscale(options = {}) {
  const platform = options.platform ?? process.platform;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const spawnDetached = options.spawnDetached ?? defaultSpawnDetached;
  const tmpRoot = options.tmpdir ?? path.join(os.tmpdir(), 'rubato-tailscale-setup');
  const timeoutMs = options.timeoutMs ?? INSTALLER_DOWNLOAD_TIMEOUT_MS;
  const runDir = path.join(tmpRoot, randomUUID());

  if (platform === 'darwin') {
    try {
      const pkgPath = await downloadFile(
        TAILSCALE_MAC_PKG_URL,
        path.join(runDir, 'Tailscale-latest-macos.pkg'),
        fetchImpl,
        timeoutMs,
      );
      await spawnDetached('open', [pkgPath]);
      return { action: 'opened-installer', url: TAILSCALE_MAC_PKG_URL, filePath: pkgPath };
    } catch {
      return { action: 'open-url', url: `${TAILSCALE_DOWNLOAD_URL}/mac` };
    }
  }

  if (platform === 'win32') {
    try {
      const exePath = await downloadFile(
        TAILSCALE_WIN_EXE_URL,
        path.join(runDir, 'tailscale-setup-latest.exe'),
        fetchImpl,
        timeoutMs,
      );
      await spawnDetached(exePath, []);
      return { action: 'opened-installer', url: TAILSCALE_WIN_EXE_URL, filePath: exePath };
    } catch {
      return { action: 'open-url', url: `${TAILSCALE_DOWNLOAD_URL}/windows` };
    }
  }

  return { action: 'open-url', url: `${TAILSCALE_DOWNLOAD_URL}/linux` };
}

export async function openTailscaleApp(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fsExistsSync;
  const spawnDetached = options.spawnDetached ?? defaultSpawnDetached;

  if (platform === 'darwin') {
    const appPath = findTailscaleAppPath('darwin', env, existsSync);
    if (appPath) {
      await spawnDetached('open', ['-a', 'Tailscale']);
      return { action: 'opened-app', appPath };
    }
    return { action: 'open-url', url: `${TAILSCALE_DOWNLOAD_URL}/mac` };
  }

  if (platform === 'win32') {
    const appPath = findTailscaleAppPath('win32', env, existsSync);
    if (appPath) {
      await spawnDetached(appPath, []);
      return { action: 'opened-app', appPath };
    }
    return { action: 'open-url', url: `${TAILSCALE_DOWNLOAD_URL}/windows` };
  }

  return { action: 'open-url', url: `${TAILSCALE_DOWNLOAD_URL}/linux` };
}
