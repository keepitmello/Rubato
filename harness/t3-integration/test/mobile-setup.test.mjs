import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  RUBATO_ANDROID_LATEST_APK_URL,
  RUBATO_TESTFLIGHT_PUBLIC_URL,
  TAILSCALE_MAC_PKG_URL,
  TAILSCALE_WIN_EXE_URL,
  classifyTailscaleState,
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

test('parseTailscaleServeJson detects root handler presence', () => {
  assert.deepEqual(parseTailscaleServeJson('{}'), { serveReady: false });
  assert.deepEqual(
    parseTailscaleServeJson(
      JSON.stringify({
        Web: {
          'mac.tail123.ts.net:443': {
            Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } },
          },
        },
      }),
    ),
    { serveReady: true },
  );
});

test('getMobileSetupStatus probes Tailscale status and serve state', async () => {
  const missing = await getMobileSetupStatus({
    platform: 'darwin',
    existsSync: () => false,
    execFile: async () => ({ ok: false, code: 'ENOENT', stdout: '', stderr: '' }),
  });
  assert.equal(missing.tailscale.state, 'not-installed');
  assert.equal(missing.tailscale.installed, false);
  assert.equal(missing.apk.downloadUrl, RUBATO_ANDROID_LATEST_APK_URL);
  assert.equal(missing.testflightUrl, RUBATO_TESTFLIGHT_PUBLIC_URL);

  const ready = await getMobileSetupStatus({
    platform: 'darwin',
    releaseVersion: '0.1.44',
    androidInfo: { versionCode: 44 },
    existsSync: (p) => p === '/Applications/Tailscale.app' || p === '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    execFile: async (_bin, args) => {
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
  assert.equal(
    ready.apk.downloadUrl,
    'https://github.com/keepitmello/Rubato/releases/download/v0.1.44/Rubato.apk',
  );
});

test('installTailscale downloads installer on macOS/Windows and falls back to download URL on failure', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'rubato-ts-test-'));
  try {
    const spawned = [];
    const okFetch = async () => ({
      ok: true,
      status: 200,
      body: Readable.toWeb(Readable.from([Buffer.from('fake-installer-bytes')])),
    });

    const macRes = await installTailscale({
      platform: 'darwin',
      tmpdir: tmp,
      fetch: okFetch,
      spawnDetached: async (file, args) => { spawned.push([file, args]); },
    });
    assert.equal(macRes.action, 'opened-installer');
    assert.equal(macRes.url, TAILSCALE_MAC_PKG_URL);
    assert.equal(readFileSync(macRes.filePath, 'utf8'), 'fake-installer-bytes');
    assert.deepEqual(spawned[0], ['open', [macRes.filePath]]);

    const winRes = await installTailscale({
      platform: 'win32',
      tmpdir: tmp,
      fetch: okFetch,
      spawnDetached: async (file, args) => { spawned.push([file, args]); },
    });
    assert.equal(winRes.action, 'opened-installer');
    assert.equal(winRes.url, TAILSCALE_WIN_EXE_URL);
    assert.deepEqual(spawned[1], [winRes.filePath, []]);

    const failRes = await installTailscale({
      platform: 'darwin',
      tmpdir: tmp,
      fetch: async () => ({ ok: false, status: 503, body: null }),
      spawnDetached: async () => {},
    });
    assert.deepEqual(failRes, { action: 'open-url', url: 'https://tailscale.com/download/mac' });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('openTailscaleApp launches native app when installed or returns download URL', async () => {
  const launched = [];
  const res = await openTailscaleApp({
    platform: 'darwin',
    existsSync: (p) => p === '/Applications/Tailscale.app',
    spawnDetached: async (file, args) => { launched.push([file, args]); },
  });
  assert.equal(res.action, 'opened-app');
  assert.deepEqual(launched, [['open', ['-a', 'Tailscale']]]);

  const missing = await openTailscaleApp({
    platform: 'darwin',
    existsSync: () => false,
    spawnDetached: async () => {},
  });
  assert.deepEqual(missing, { action: 'open-url', url: 'https://tailscale.com/download/mac' });
});

test('handleAppRequest rejects GET on tailscale-install and tailscale-open', async () => {
  const service = createAppService({ bundleDir: null });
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

  const wizardSrc = readFileSync(
    path.join(integrationDir, 'overlay/apps/web/src/components/settings/RubatoPhoneConnectWizard.tsx'),
    'utf8',
  );
  assert.match(wizardSrc, /resolveDesktopPairingUrl\(tailscaleHttpsUrl/);
  assert.match(wizardSrc, /!tailscaleReady/);
});
