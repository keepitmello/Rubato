import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createProviderTools, providerToolIds } from '../src/auth/provider-tools.mjs';
import { createAuthService, handleAuthRequest } from '../src/auth/service.mjs';

const artifacts = {
  anthropic: ['claude', '.local/bin/claude.exe', 'https://claude.ai/install', '1.10.2'],
  'antigravity-acp': ['agy', 'AppData/Local/agy/bin/agy.exe', 'https://antigravity.google/cli/install', '{"version":"1.10.2"}'],
  'openai-codex': ['codex', 'AppData/Local/Programs/OpenAI/Codex/bin/codex.exe', 'https://chatgpt.com/codex/install', '{"tag_name":"rust-v1.10.2"}'],
};

for (const platform of ['darwin', 'win32']) for (const provider of providerToolIds) {
  test(`${platform} ${provider}: install, update and use the verified default path without a shell restart`, async () => {
    const win = platform === 'win32';
    const [name, windowsPath, source, metadata] = artifacts[provider];
    const env = win ? { USERPROFILE: 'C:\\Test User', Path: 'C:\\Windows' } : { HOME: '/Users/Test User', PATH: '/bin' };
    const expected = win ? path.win32.join(env.USERPROFILE, windowsPath) : `${env.HOME}/.local/bin/${name}`;
    let version = null;
    let installs = 0;
    let staged;
    let previous;
    const providerTools = createProviderTools({
      platform, arch: win ? 'x64' : 'arm64', env,
      exists: (file) => file === expected && version !== null,
      findManaged: async () => null,
      renameBinary: async (source, backup) => {
        assert.equal(source, expected);
        assert.ok(backup.startsWith(expected + '.'));
        previous = version;
        version = null;
      },
      removeBackup: async () => { previous = undefined; },
      fetch: async (url) => {
        if (url === source + (win ? '.ps1' : '.sh')) return new Response('vendor installer fixture');
        if (name === 'agy') assert.ok(url.endsWith(win ? 'windows_amd64.json' : 'darwin_arm64.json'));
        return new Response(metadata);
      },
      run: async (executable, args, options) => {
        if (executable === expected) {
          assert.deepEqual(args, ['--version']);
          return { stdout: `${name} ${version}` };
        }
        assert.match(executable, win ? /powershell\.exe$/ : /^\/bin\/bash$/);
        assert.equal(options.env.CODEX_NON_INTERACTIVE, '1');
        staged = args[win ? args.indexOf('-File') + 1 : 0];
        assert.equal(await readFile(staged, 'utf8'), win ? '\uFEFFvendor installer fixture' : 'vendor installer fixture');
        installs++;
        // Both Google installers accept an existing file without replacing it.
        if (name === 'agy' && version !== null) return;
        version = '1.10.2';
      },
    });
    const service = createAuthService({ env, providerTools });
    const check = () => service.handle('provider-status', { provider });
    const install = () => service.handle('install-provider', { provider });
    assert.equal((await check()).state, 'missing');
    assert.equal(installs, 0);
    const [first, second] = await Promise.all([install(), install()]);
    assert.equal(installs, 1);
    assert.deepEqual(first, second);
    assert.deepEqual(first, { provider, binaryPath: expected, state: 'current', installedVersion: '1.10.2', latestVersion: '1.10.2', supported: true });
    assert.equal(existsSync(staged), false);
    if (name === 'agy') assert.equal(await providerTools.locateAgy(), expected);
    version = '1.9.13';
    assert.equal((await check()).state, 'outdated');
    assert.equal((await install()).state, 'current');
    assert.equal(previous, undefined);
    version = '2.0.0';
    assert.equal((await install()).installedVersion, version);
    assert.equal(installs, 2);
  });
}

for (const platform of ['darwin', 'win32']) {
  test(platform + ': Antigravity keeps the original until replacement works and restores it on error', async t => {
    const win = platform === 'win32';
    const env = win ? { USERPROFILE: 'C:\\User' } : { HOME: '/test-user' };
    const binary = win ? path.win32.join(env.USERPROFILE, artifacts['antigravity-acp'][1]) : env.HOME + '/.local/bin/agy';
    const files = new Map();
    const tools = createProviderTools({ platform, env,
      exists: file => files.has(file), findManaged: async () => process.execPath,
      renameBinary: async (src, dst) => {
        assert.ok(files.has(src));
        files.set(dst, files.get(src));
        files.delete(src);
      },
      removeBackup: async file => { assert.equal(files.delete(file), true); },
      fetch: async url => new Response(url.endsWith('json') ? artifacts['antigravity-acp'][3] : 'fixture'),
      run: async file => {
        if (file === binary) return { stdout: files.get(binary) };
        if (file === process.execPath) return { stdout: 'managed fallback 1.10.2' };
        if (files.has(binary)) return;
        if (outcome !== 'missing') files.set(binary, outcome);
        if (outcome === 'partial') throw new Error('download interrupted');
      },
    });
    let outcome;
    const ensure = () => tools.ensure('antigravity-acp');
    for (const original of ['1.0.0', 'broken']) {
      for (outcome of ['partial', '1.1.0', 'missing']) {
        files.set(binary, original);
        await assert.rejects(ensure(), outcome === 'partial' ? /interrupted/ : /Could not verify/);
        assert.deepEqual([...files], [[binary, original]]);
      }
      outcome = '1.10.2';
      assert.equal((await ensure()).state, 'current');
      assert.deepEqual([...files], [[binary, outcome]]);
    }
  });
}

test('macOS: refusing shell installer sees an empty target, then failed verification atomically restores the file',
  { skip: process.platform === 'win32' }, async t => {
    const home = await mkdtemp(path.join(tmpdir(), 'rubato-agy-update-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const dir = path.join(home, '.local', 'bin');
    const binary = path.join(dir, 'agy');
    await mkdir(dir, { recursive: true });
    await writeFile(binary, '#!/bin/sh\necho 1.0.0\n', { mode: 0o700 });
    let version = '1.10.2';
    const tools = createProviderTools({ platform: 'darwin', env: { HOME: home, PATH: '/bin' },
      fetch: async url => new Response(url.endsWith('json') ? artifacts['antigravity-acp'][3] :
        `target="$HOME/.local/bin/agy"
[ -f "$target" ] && exit 0
printf '#!/bin/sh\\necho %s\\n' "${version}" > "$target"
chmod +x "$target"`),
    });
    const ensure = () => tools.ensure('antigravity-acp');
    assert.equal((await ensure()).installedVersion, version);
    assert.deepEqual(await readdir(dir), ['agy']);
    const original = '#!/bin/sh\nexit 1\n';
    await writeFile(binary, original);
    version = '1.1.0';
    await assert.rejects(ensure(), /Could not verify/);
    assert.equal(await readFile(binary, 'utf8'), original);
    assert.deepEqual(await readdir(dir), ['agy']);
  });

test('real executable probe on an isolated home; a successful installer exit cannot hide a stale or broken binary', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX fixture');
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-tool-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const binary = path.join(home, 'codex');
  const env = { HOME: home, PATH: home, CODEX_INSTALL_DIR: home };
  const tools = createProviderTools({ platform: 'darwin', env,
    fetch: async (url) => new Response(url.endsWith('.sh') ? '#!/bin/bash\nexit 0' : '{"tag_name":"rust-v1.0.1"}'),
  });
  await writeFile(binary, '#!/bin/sh\n[ "$1" = --version ] && echo codex-cli 1.0.0', { mode: 0o700 });
  assert.equal((await tools.status('openai-codex')).installedVersion, '1.0.0');
  await assert.rejects(tools.ensure('openai-codex'), /found 1.0.0, expected 1.0.1/);
  await writeFile(binary, '#!/bin/sh\nexit 1');
  assert.equal((await tools.status('openai-codex')).state, 'broken');
  await assert.rejects(tools.ensure('openai-codex'), /no working binary/);
});

test('offline status keeps a working CLI and does not claim freshness; HTTP restricts installers to fixed provider IDs and POST', async () => {
  const env = { HOME: '/test' };
  const providerTools = createProviderTools({ platform: 'darwin', env, exists: () => true,
    fetch: async () => { throw new Error('offline'); }, run: async () => ({ stdout: '2.1.0 (Claude Code)' }),
  });
  const service = createAuthService({ env, providerTools });
  const request = (action, provider, method = 'GET') => handleAuthRequest(service,
    new Request(`http://local/rubato/auth/${action}?provider=${provider}`, { method, ...(method === 'POST' ? { body: JSON.stringify({ provider }) } : {}) }));
  const status = await (await request('provider-status', 'anthropic')).json();
  assert.equal(status.state, 'unknown');
  assert.equal(status.installedVersion, '2.1.0');
  assert.equal((await request('install-provider', 'anthropic')).status, 405);
  assert.equal((await request('install-provider', '__proto__', 'POST')).status, 400);
  assert.equal((await request('install-provider', 'anthropic', 'POST')).status, 500);
});

test('Windows npm installations are probed without invoking a command shell', async () => {
  const env = { USERPROFILE: 'C:\\Test', APPDATA: 'C:\\Test\\Roaming' };
  const js = path.win32.join(env.APPDATA, 'npm/node_modules/@openai/codex/bin/codex.js');
  const tools = createProviderTools({ platform: 'win32', env,
    exists: (file) => file === js || file === path.win32.join(env.APPDATA, 'npm/codex.cmd'),
    fetch: async () => new Response('{"tag_name":"rust-v1.0.0"}'),
    run: async (file, args) => {
      assert.equal(file, process.execPath);
      assert.deepEqual(args, [js, '--version']);
      return { stdout: 'codex-cli 1.0.0-beta.2' };
    },
  });
  assert.equal((await tools.status('openai-codex')).state, 'outdated');
});

test('a subsequent login child sees the verified installation before the old PATH, without modifying the process', async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'rubato-tool-path-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = path.join(home, 'fresh tool');
  const env = { HOME: home, PATH: path.join(home, 'old') };
  const service = createAuthService({
    env,
    auth: [process.execPath, '-e', `console.log(JSON.stringify({ type: 'done', message: process.env.PATH }))`, '--'],
    providerTools: { ensure: async () => ({ binaryPath: path.join(dir, 'codex') }) },
  });
  await service.handle('install-provider', { provider: 'openai-codex' });
  const job = await service.handle('login', { provider: 'openai-codex', method: 'oauth' });
  let status = job;
  for (let i = 0; i < 100 && status.status === 'running'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    status = await service.handle('login-state', { job: job.id });
  }
  assert.equal(status.status, 'done');
  assert.equal(status.message.split(path.delimiter)[0], dir);
  assert.equal(env.PATH, path.join(home, 'old'));
});
