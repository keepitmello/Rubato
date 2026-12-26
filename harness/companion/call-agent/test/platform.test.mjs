import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { commandOf } from '../leftovers.mjs';
import { livekitServerPath, prepareLivekitServerPath, stableLivekitServerPath } from '../livekit.mjs';
import { tailscalePath } from '../remote.mjs';
import { resolveCallAgentNode } from '../stack.mjs';

test('Windows uses overrides, bundled executables, then semicolon-separated PATH and Program Files', () => {
  const env = { Path: 'C:\\empty;D:\\tools' };
  const options = { platform: 'win32', dir: 'C:\\Rubato', available: () => true };
  assert.equal(livekitServerPath(env, options), 'C:\\Rubato\\vendor\\livekit\\livekit-server.exe');
  assert.equal(resolveCallAgentNode(env, options).command, 'C:\\Rubato\\vendor\\node\\node.exe');
  assert.equal(livekitServerPath({ ...env, RUBATO_LIVEKIT_SERVER: 'override.exe' }, options), 'override.exe');
  assert.equal(resolveCallAgentNode({ ...env, RUBATO_NODE_BIN: 'override.exe' }, options).command, 'override.exe');
  options.available = file => file.startsWith('D:\\tools\\');
  assert.equal(livekitServerPath(env, options), 'D:\\tools\\livekit-server.exe');
  assert.equal(tailscalePath(env, options), 'D:\\tools\\tailscale.exe');
  options.available = () => true;
  assert.equal(tailscalePath({}, options), 'C:\\Program Files\\Tailscale\\tailscale.exe');
});

test('WSL uses Linux binaries and can find the Windows Tailscale CLI', () => {
  const options = { platform: 'linux', dir: '/app', available: file => file.startsWith('/app/') || file.startsWith('/mnt/c/') };
  const env = { WSL_DISTRO_NAME: 'Ubuntu' };
  assert.equal(livekitServerPath(env, options), '/app/vendor/livekit/livekit-server');
  assert.equal(resolveCallAgentNode(env, options).command, '/app/vendor/node/node');
  assert.equal(tailscalePath(env, options), '/mnt/c/Program Files/Tailscale/tailscale.exe');
});

test('Windows checks the full process command before cleanup and fails closed', async () => {
  const command = '"C:\\사용자\\Rubato\\node.exe" agent.mjs start';
  const run = (file, args, options, callback) => {
    assert.equal(file, 'powershell.exe');
    assert.match(args.at(-1), /Get-CimInstance Win32_Process -Filter "ProcessId = 1234".*CommandLine/);
    assert.equal(options.windowsHide, true);
    callback(null, command + '\r\n');
  };
  assert.equal(await commandOf(1234, { platform: 'win32', run }), command);
  assert.equal(await commandOf('invalid', { platform: 'win32', run: assert.fail }), '');
  assert.equal(await commandOf(1234, { platform: 'win32', run: (...args) => args.at(-1)(new Error()) }), '');
});

test('Windows stages livekit-server.exe at a fixed per-user path across hash-versioned bundle updates', t => {
  assert.equal(
    stableLivekitServerPath({ LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' }, { platform: 'win32' }),
    'C:\\Users\\alice\\AppData\\Local\\Rubato\\call\\livekit-server.exe',
  );
  assert.equal(
    stableLivekitServerPath({ USERPROFILE: 'C:\\Users\\alice' }, { platform: 'win32' }),
    'C:\\Users\\alice\\AppData\\Local\\Rubato\\call\\livekit-server.exe',
  );
  assert.equal(stableLivekitServerPath({}, { platform: 'darwin' }), null);

  const root = mkdtempSync(path.join(tmpdir(), 'livekit-stable-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const slot1 = path.join(root, 'rt', 'aaaa11112222', 'vendor', 'livekit', 'livekit-server.exe');
  const slot2 = path.join(root, 'rt', 'bbbb33334444', 'vendor', 'livekit', 'livekit-server.exe');
  const slot3 = path.join(root, 'rt', 'cccc55556666', 'vendor', 'livekit', 'livekit-server.exe');
  const target = path.join(root, 'Rubato', 'call', 'livekit-server.exe');
  mkdirSync(path.dirname(slot1), { recursive: true });
  mkdirSync(path.dirname(slot2), { recursive: true });
  mkdirSync(path.dirname(slot3), { recursive: true });
  writeFileSync(slot1, 'livekit-v1.14.1');
  writeFileSync(slot2, 'livekit-v1.14.1');
  writeFileSync(slot3, 'livekit-v1.15.0-upgraded');

  // Non-Windows leaves source path untouched.
  assert.equal(prepareLivekitServerPath(slot1, {}, { platform: 'darwin', target }), slot1);
  // Explicit override is never copied or relocated.
  assert.equal(
    prepareLivekitServerPath(slot1, { RUBATO_LIVEKIT_SERVER: slot1 }, { platform: 'win32', target }),
    slot1,
  );

  // First Windows launch copies into the fixed path.
  assert.equal(prepareLivekitServerPath(slot1, {}, { platform: 'win32', target }), target);
  assert.equal(readFileSync(target, 'utf8'), 'livekit-v1.14.1');

  // Next Rubato update (new rt\<hash>, same LiveKit binary) reuses the fixed path without rewriting.
  const sentinelTime = new Date('2025-01-01T00:00:00Z');
  utimesSync(target, sentinelTime, sentinelTime);
  assert.equal(prepareLivekitServerPath(slot2, {}, { platform: 'win32', target }), target);
  assert.equal(statSync(target).mtimeMs, sentinelTime.getTime());

  // LiveKit upgrade replaces bytes in place at the exact same firewall-allowed path.
  assert.equal(prepareLivekitServerPath(slot3, {}, { platform: 'win32', target }), target);
  assert.equal(readFileSync(target, 'utf8'), 'livekit-v1.15.0-upgraded');
});
