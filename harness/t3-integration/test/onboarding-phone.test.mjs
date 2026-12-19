import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  resolveApkDownloadUrl, TAILSCALE_ANDROID_PLAY_URL, TAILSCALE_IOS_APPSTORE_URL,
  TAILSCALE_DNS_ADMIN_URL, TAILSCALE_MAC_PKG_URL, TAILSCALE_WIN_EXE_URL,
} from '../src/app/mobile-setup.mjs';
import { phoneStatus, setupPhone } from '../src/onboarding/phone.mjs';

const host = 'private-machine.private-tail.ts.net';
function fixture(t, platform = 'darwin') {
  const home = mkdtempSync(path.join(tmpdir(), 'rubato-onboarding-phone-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bridge = path.join(home, 'test-bridge.json');
  writeFileSync(bridge, JSON.stringify({ url: 'http://127.0.0.1:4555', token: 'private-token' }));
  writeFileSync(path.join(home, 'bundle.json'), JSON.stringify({ version: '1.2.3', commit: 'test' }));
  const status = {
    BackendState: 'Running', CurrentTailnet: { MagicDNSEnabled: true }, CertDomains: [host],
    Self: { DNSName: `${host}.`, Online: true, CapMap: {} }, AuthURL: 'private-login-link',
  };
  const root = { Proxy: 'http://127.0.0.1:4555' };
  const config = { Web: { [`${host}:443`]: { Handlers: { '/': root } } } };
  const requests = [], spawned = [];
  const options = {
    phone: 'android', platform, tmpdir: home,
    env: { HOME: home, RUBATO_T3_BRIDGE_PATH: bridge, RUBATO_BUNDLE_DIR: home },
    existsSync: () => true,
    execFile: async (_, args) => ({
      ok: true, stdout: JSON.stringify(args[0] === 'status' ? status : { Foreground: { session: config } }),
    }),
    fetch: async (url, init) => { requests.push({ url, init }); return new Response('fixture'); },
    spawnDetached: async (file, args) => { spawned.push([file, args]); },
  };
  return { options, status, root, config, requests, spawned };
}

test('absent, invalid and declined consent do not even inspect the environment', async () => {
  for (const phone of [undefined, null, true, 'yes', 'skip']) {
    for (const check of [phoneStatus, setupPhone]) {
      const result = await check({ phone, get env() { assert.fail('access before consent'); } });
      assert.equal(result.done, phone === 'skip');
      assert.equal(result.state, phone === 'skip' ? 'skipped' : 'ask');
      assert.equal(result.appUrl, undefined);
    }
  }
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: status only inspects; setup launches installer then awaits sign-in and server checks`, async t => {
    const { options, status, requests, spawned } = fixture(t, platform);
    const missing = { ...options, existsSync: () => false, execFile: async () => ({ code: 'ENOENT' }) };
    assert.equal((await phoneStatus(missing)).state, 'not-installed');
    assert.deepEqual([requests, spawned], [[], []]);
    const installer = await setupPhone(missing);
    assert.equal(installer.action, 'opened-installer');
    assert.equal(installer.done, false);
    assert.deepEqual(requests.map(r => r.url), [platform === 'darwin' ? TAILSCALE_MAC_PKG_URL : TAILSCALE_WIN_EXE_URL]);
    assert.equal(spawned.length, 1);
    assert.doesNotMatch(JSON.stringify(installer), /filePath|\.pkg|\.exe/);

    status.BackendState = 'NeedsLogin';
    assert.equal((await phoneStatus(options)).state, 'needs-login');
    assert.equal(spawned.length, 1);
    assert.equal((await setupPhone(options)).action, 'opened-app');
    assert.equal(spawned.length, 2);
    status.BackendState = 'NeedsMachineAuth';
    assert.equal((await setupPhone(options)).state, 'needs-approval');
    status.BackendState = 'Running';
    const ready = await setupPhone(options);
    assert.equal(ready.appUrl, resolveApkDownloadUrl('1.2.3'));
    assert.equal(ready.tailscaleAppUrl, TAILSCALE_ANDROID_PLAY_URL);
    assert.equal(ready.done, true);
    assert.equal(ready.canPair, true);
    assert.match(ready.next, /Scan QR code/);
    assert.equal(ready.settingsPath, '/settings/phone');
    assert.doesNotMatch(JSON.stringify(ready), /private-|token|credential/);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].url, `https://${host}/`);
    assert.equal(requests[1].init.redirect, 'manual');
    assert.equal(requests[1].init.headers, undefined);
    assert.equal(spawned.length, 2);
  });
}

test('manual download fallback does not expose installer errors or report success', async t => {
  const { options, spawned } = fixture(t, 'win32');
  const result = await setupPhone({
    ...options, existsSync: () => false, execFile: async () => ({ code: 'ENOENT' }),
    fetch: async () => { throw new Error('private-error'); },
  });
  assert.equal(result.done, false);
  assert.equal(result.action, 'open-url');
  assert.match(result.actionUrl, /\/windows$/);
  assert.doesNotMatch(JSON.stringify(result), /private-error/);
  assert.deepEqual(spawned, []);
});

test('MagicDNS, certificate eligibility, Serve destination and HTTPS reachability gate the QR handoff', async t => {
  const { options, status, root, requests } = fixture(t);
  status.CurrentTailnet.MagicDNSEnabled = false;
  assert.equal((await setupPhone(options)).actionUrl, TAILSCALE_DNS_ADMIN_URL);
  status.CurrentTailnet.MagicDNSEnabled = true;
  status.CertDomains = [];
  assert.equal((await phoneStatus(options)).state, 'needs-https');
  status.CertDomains = [host];
  root.Proxy = 'http://localhost:9999';
  assert.equal((await phoneStatus(options)).canPair, false);
  assert.deepEqual(requests, []);
  root.Proxy = 'http://localhost:4555';
  const failed = await phoneStatus({ ...options, fetch: async () => { throw new Error('private-host'); } });
  assert.equal(failed.state, 'enabling-serve');
  assert.equal(failed.done, false);
  assert.doesNotMatch(JSON.stringify(failed), /private-host/);
});

test('iOS never substitutes the Android APK or shares untrusted invite links', async t => {
  const { options } = fixture(t);
  options.phone = 'ios';
  for (const testflightUrl of [null, 'https://testflight.apple.com/join/code?secret=abc', 'https://example.com/']) {
    const result = await phoneStatus({ ...options, testflightUrl });
    assert.equal(result.state, 'needs-testflight');
    assert.equal(result.appUrl, null);
    assert.equal(result.done, false);
    assert.doesNotMatch(JSON.stringify(result), /\.apk|secret/);
  }
  const testflightUrl = 'https://testflight.apple.com/join/ABCdef12';
  const result = await setupPhone({ ...options, testflightUrl });
  assert.equal(result.appUrl, testflightUrl);
  assert.equal(result.tailscaleAppUrl, TAILSCALE_IOS_APPSTORE_URL);
  assert.equal(result.state, 'ready');
});

test('a dedicated /pair route cannot shadow the desktop even with a correct Serve root', async t => {
  const { options, config, requests } = fixture(t);
  config.Web[`${host}:443`].Handlers['/pair'] = { Proxy: 'http://localhost:9999' };
  const result = await setupPhone(options);
  assert.equal(result.canPair, false);
  assert.deepEqual(requests, []);
});
