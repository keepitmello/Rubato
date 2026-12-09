import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  RUBATO_ANDROID_LATEST_APK_URL,
  RUBATO_TESTFLIGHT_PUBLIC_URL,
  TAILSCALE_MAC_PKG_URL,
  TAILSCALE_WIN_EXE_URL,
  classifyTailscaleState,
  getMobileApkInfo,
  getMobileSetupStatus,
  installTailscale,
  openTailscaleApp,
  parseTailscaleServeJson,
  parseTailscaleStatusJson,
  resolveApkDownloadUrl,
} from '../src/app/mobile-setup.mjs';
import { createAppService, handleAppRequest } from '../src/app/service.mjs';

test('resolveApkDownloadUrl returns tagged release URL for packaged versions and latest otherwise', () => {
  assert.equal(resolveApkDownloadUrl(null), RUBATO_ANDROID_LATEST_APK_URL);
  assert.equal(resolveApkDownloadUrl(''), RUBATO_ANDROID_LATEST_APK_URL);
  assert.equal(
    resolveApkDownloadUrl('0.1.44'),
    'https://github.com/keepitmello/Rubato/releases/download/v0.1.44/Rubato.apk',
  );
  assert.equal(
    resolveApkDownloadUrl('v0.1.44'),
    'https://github.com/keepitmello/Rubato/releases/download/v0.1.44/Rubato.apk',
  );
});

test('parseTailscaleStatusJson and classifyTailscaleState distinguish every setup stage', () => {
  assert.equal(
    classifyTailscaleState({
      installed: false,
      backendState: null,
      online: false,
      dnsName: null,
      httpsEnabled: null,
      serveReady: false,
    }),
    'not-installed',
  );

  assert.equal(
    classifyTailscaleState({
      installed: true,
      backendState: 'Stopped',
      online: false,
      dnsName: null,
      httpsEnabled: null,
      serveReady: false,
    }),
    'stopped',
  );

  assert.equal(
    classifyTailscaleState({
      installed: true,
      backendState: 'NeedsMachineAuth',
      online: false,
      dnsName: null,
      httpsEnabled: null,
      serveReady: false,
    }),
    'needs-approval',
  );

  const needsLogin = parseTailscaleStatusJson(
    JSON.stringify({ BackendState: 'NeedsLogin', Self: { Online: false, DNSName: '' } }),
  );
  assert.equal(needsLogin.backendState, 'NeedsLogin');
  assert.equal(
    classifyTailscaleState({ installed: true, ...needsLogin, serveReady: false }),
    'needs-login',
  );

  const noHttps = parseTailscaleStatusJson(
    JSON.stringify({
      BackendState: 'Running',
      Self: {
        Online: true,
        DNSName: 'mac.tail123.ts.net.',
        TailscaleIPs: ['100.64.0.10', 'fd7a:115c::1'],
        CapMap: {},
      },
    }),
  );
  assert.equal(noHttps.dnsName, 'mac.tail123.ts.net');
  assert.equal(noHttps.httpsUrl, 'https://mac.tail123.ts.net');
  assert.equal(noHttps.tailscaleIp, '100.64.0.10');
  assert.equal(noHttps.httpsEnabled, false);
  assert.equal(
    classifyTailscaleState({ installed: true, ...noHttps, serveReady: false }),
    'needs-https',
  );

  const httpsOn = parseTailscaleStatusJson(
    JSON.stringify({
      BackendState: 'Running',
      Self: {
        Online: true,
        DNSName: 'mac.tail123.ts.net.',
        TailscaleIPs: ['100.64.0.10'],
        CapMap: { https: [] },
      },
    }),
  );
  assert.equal(httpsOn.httpsEnabled, true);
  assert.equal(
    classifyTailscaleState({ installed: true, ...httpsOn, serveReady: false }),
    'enabling-serve',
  );
  assert.equal(
    classifyTailscaleState({ installed: true, ...httpsOn, serveReady: true }),
    'ready',
  );
});

test('parseTailscaleServeJson only matches root handler on port 443 and ignores unrelated ports like :7443', () => {
  assert.deepEqual(parseTailscaleServeJson('{}', 'mac.tail123.ts.net'), { serveReady: false });

  // Call agent / other services on :7443 must NOT count as ready for HTTPS :443
  assert.deepEqual(
    parseTailscaleServeJson(
      JSON.stringify({
        Web: {
          'mac.tail123.ts.net:7443': {
            Handlers: { '/': { Proxy: 'http://127.0.0.1:7880' } },
          },
        },
      }),
      'mac.tail123.ts.net',
    ),
    { serveReady: false },
  );

  assert.deepEqual(
    parseTailscaleServeJson(
      JSON.stringify({
        Web: {
          'mac.tail123.ts.net:7443': {
            Handlers: { '/': { Proxy: 'http://127.0.0.1:7880' } },
          },
          'mac.tail123.ts.net:443': {
            Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } },
          },
        },
      }),
      'mac.tail123.ts.net',
    ),
    { serveReady: true },
  );
});

test('getMobileSetupStatus sets TAILSCALE_BE_CLI=1 and --peers=false on macOS and prefers CLI wrapper', async () => {
  const calls = [];
  const ready = await getMobileSetupStatus({
    platform: 'darwin',
    releaseVersion: '0.1.44',
    androidInfo: { versionCode: 44 },
    existsSync: (p) =>
      p === '/Applications/Tailscale.app' ||
      p === '/usr/local/bin/tailscale' ||
      p === '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    execFile: async (bin, args, opts) => {
      calls.push({ bin, args, beCli: opts.env?.TAILSCALE_BE_CLI });
      if (args[0] === 'status') {
        return {
          ok: true,
          code: null,
          stdout: JSON.stringify({
            BackendState: 'Running',
            Self: {
              Online: true,
              DNSName: 'wy-mac.tail.ts.net.',
              TailscaleIPs: ['100.84.1.2'],
              CapMap: { https: [] },
            },
          }),
          stderr: '',
        };
      }
      return {
        ok: true,
        code: null,
        stdout: JSON.stringify({
          Web: { 'wy-mac.tail.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } } } },
        }),
        stderr: '',
      };
    },
  });

  assert.equal(ready.tailscale.state, 'ready');
  assert.equal(ready.tailscale.httpsUrl, 'https://wy-mac.tail.ts.net');
  assert.equal(ready.apk.versionCode, 44);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].bin, '/usr/local/bin/tailscale');
  assert.deepEqual(calls[0].args, ['status', '--json', '--peers=false']);
  assert.equal(calls[0].beCli, '1');
  assert.equal(calls[1].beCli, '1');
});

test('getMobileSetupStatus detects Windows Program Files paths and handles CLI failure as needs-login', async () => {
  const missing = await getMobileSetupStatus({
    platform: 'darwin',
    existsSync: () => false,
    execFile: async () => ({ ok: false, code: 'ENOENT', stdout: '', stderr: '' }),
  });
  assert.equal(missing.tailscale.state, 'not-installed');
  assert.equal(missing.tailscale.installed, false);
  assert.equal(missing.apk.downloadUrl, RUBATO_ANDROID_LATEST_APK_URL);
  assert.equal(missing.testflightUrl, RUBATO_TESTFLIGHT_PUBLIC_URL);

  const winBins = [];
  const winFailed = await getMobileSetupStatus({
    platform: 'win32',
    env: { ProgramFiles: 'D:\\Programs' },
    existsSync: (p) => p === 'D:\\Programs\\Tailscale\\tailscale.exe' || p === 'D:\\Programs\\Tailscale\\tailscale-ipn.exe',
    execFile: async (bin) => {
      winBins.push(bin);
      return { ok: false, code: 1, stdout: '', stderr: 'failed to connect to local tailscaled' };
    },
  });
  assert.deepEqual(winBins, ['D:\\Programs\\Tailscale\\tailscale.exe']);
  assert.equal(winFailed.tailscale.installed, true);
  assert.equal(winFailed.tailscale.state, 'needs-login');
});

test('installTailscale uses unique temp dirs, handles timeout fallback, and supports macOS/Windows', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'rubato-ts-test-'));
  try {
    const spawned = [];
    const okFetch = async () => ({
      ok: true,
      status: 200,
      body: Readable.toWeb(Readable.from([Buffer.from('fake-installer-bytes')])),
    });

    const macRes1 = await installTailscale({
      platform: 'darwin',
      tmpdir: tmp,
      fetch: okFetch,
      spawnDetached: async (file, args) => { spawned.push([file, args]); },
    });
    const macRes2 = await installTailscale({
      platform: 'darwin',
      tmpdir: tmp,
      fetch: okFetch,
      spawnDetached: async (file, args) => { spawned.push([file, args]); },
    });
    assert.equal(macRes1.action, 'opened-installer');
    assert.equal(macRes1.url, TAILSCALE_MAC_PKG_URL);
    assert.notEqual(macRes1.filePath, macRes2.filePath, 'concurrent downloads must not collide');
    assert.equal(readFileSync(macRes1.filePath, 'utf8'), 'fake-installer-bytes');
    assert.deepEqual(spawned[0], ['open', [macRes1.filePath]]);

    const winRes = await installTailscale({
      platform: 'win32',
      tmpdir: tmp,
      fetch: okFetch,
      spawnDetached: async (file, args) => { spawned.push([file, args]); },
    });
    assert.equal(winRes.action, 'opened-installer');
    assert.equal(winRes.url, TAILSCALE_WIN_EXE_URL);
    assert.deepEqual(spawned[2], [winRes.filePath, []]);

    // Download timeout falls back cleanly to official download URL
    const timeoutRes = await installTailscale({
      platform: 'win32',
      tmpdir: tmp,
      timeoutMs: 25,
      fetch: (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      spawnDetached: async () => {},
    });
    assert.deepEqual(timeoutRes, { action: 'open-url', url: 'https://tailscale.com/download/windows' });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('openTailscaleApp launches native app on macOS and Windows or returns download URL', async () => {
  const launched = [];
  const macRes = await openTailscaleApp({
    platform: 'darwin',
    existsSync: (p) => p === '/Applications/Tailscale.app',
    spawnDetached: async (file, args) => { launched.push([file, args]); },
  });
  assert.equal(macRes.action, 'opened-app');
  assert.deepEqual(launched[0], ['open', ['-a', 'Tailscale']]);

  const winRes = await openTailscaleApp({
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files' },
    existsSync: (p) => p === 'C:\\Program Files\\Tailscale\\tailscale-ipn.exe',
    spawnDetached: async (file, args) => { launched.push([file, args]); },
  });
  assert.equal(winRes.action, 'opened-app');
  assert.deepEqual(launched[1], ['C:\\Program Files\\Tailscale\\tailscale-ipn.exe', []]);

  const missing = await openTailscaleApp({
    platform: 'darwin',
    existsSync: () => false,
    spawnDetached: async () => {},
  });
  assert.deepEqual(missing, { action: 'open-url', url: 'https://tailscale.com/download/mac' });
});

test('handleAppRequest serves versioned mobile-apk and rejects GET on tailscale-install/open', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'rubato-bundle-test-'));
  try {
    writeFileSync(
      path.join(tmp, 'bundle.json'),
      JSON.stringify({ version: '0.1.45', commit: 'abcdef123456', builtAt: '2026-12-09T00:00:00Z' }),
    );
    const service = createAppService({ bundleDir: tmp });
    const apkRes = await handleAppRequest(
      service,
      new Request('http://local/rubato/app/mobile-apk', { method: 'POST' }),
    );
    assert.equal(apkRes.status, 200);
    const body = await apkRes.json();
    assert.equal(
      body.apk.downloadUrl,
      'https://github.com/keepitmello/Rubato/releases/download/v0.1.45/Rubato.apk',
    );
    assert.equal(body.apk.releaseVersion, '0.1.45');
    assert.equal(body.testflightUrl, RUBATO_TESTFLIGHT_PUBLIC_URL);

    const installGet = await handleAppRequest(
      service,
      new Request('http://local/rubato/app/tailscale-install', { method: 'GET' }),
    );
    assert.equal(installGet.status, 405);

    const openGet = await handleAppRequest(
      service,
      new Request('http://local/rubato/app/tailscale-open', { method: 'GET' }),
    );
    assert.equal(openGet.status, 405);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('getMobileApkInfo returns lightweight APK metadata without running Tailscale', () => {
  const info = getMobileApkInfo({ releaseVersion: '0.1.45', androidInfo: { versionCode: 45 } });
  assert.equal(info.apk.versionCode, 45);
  assert.equal(
    info.apk.downloadUrl,
    'https://github.com/keepitmello/Rubato/releases/download/v0.1.45/Rubato.apk',
  );
});

test('About tab replaces upstream T3 mobile store QR with RubatoMobileAppRow and never references T3 store IDs', () => {
  const integrationDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const aboutEditsSrc = readFileSync(path.join(integrationDir, 'about-edits.mjs'), 'utf8');
  assert.match(aboutEditsSrc, /RubatoMobileAppRow\.tsx/);
  assert.match(aboutEditsSrc, /<MobileAppSettingsRow \/>/);
  assert.match(aboutEditsSrc, /<RubatoMobileAppRow \/>/);

  const mobileRowSrc = readFileSync(
    path.join(integrationDir, 'overlay/apps/web/src/components/settings/RubatoMobileAppRow.tsx'),
    'utf8',
  );
  assert.doesNotMatch(mobileRowSrc, /id6787819824|com\.t3tools\.t3code/);
  assert.match(mobileRowSrc, /Rubato\.apk/);
  assert.match(mobileRowSrc, /rubatoApp\s*\.mobileApk/);

  const wizardSrc = readFileSync(
    path.join(integrationDir, 'overlay/apps/web/src/components/settings/RubatoPhoneConnectWizard.tsx'),
    'utf8',
  );
  assert.match(wizardSrc, /resolveDesktopPairingUrl\(tailscaleHttpsUrl/);
  assert.match(wizardSrc, /!tailscaleReady/);
  assert.match(wizardSrc, /expiresAt/);
});

test('Legacy T3 Connect phone relay injection and panel are removed from Rubato overlays', () => {
  const integrationDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const applySrc = readFileSync(path.join(integrationDir, 'apply.mjs'), 'utf8');
  const phoneEditsSrc = readFileSync(path.join(integrationDir, 'phone-edits.mjs'), 'utf8');
  const compositeSrc = readFileSync(
    path.join(integrationDir, 'overlay/apps/web/src/components/settings/RubatoCompositeSettingsPages.tsx'),
    'utf8',
  );
  const serviceRouteSrc = readFileSync(
    path.join(integrationDir, 'overlay/apps/server/src/RubatoServiceRoute.ts'),
    'utf8',
  );
  assert.doesNotMatch(applySrc, /relay\.t3\.codes|T3CODE_CLERK_PUBLISHABLE_KEY/);
  assert.doesNotMatch(phoneEditsSrc, /RubatoPhone\.ts|RubatoPhoneSettings|rubatoPhoneRouteLayer|t3 connect relay/i);
  assert.doesNotMatch(compositeSrc, /RubatoPhoneSettingsPanel/);
  assert.match(serviceRouteSrc, /action === "tailscale-install" || action === "tailscale-open"/);
});
