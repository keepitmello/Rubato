import assert from 'node:assert/strict';
import test from 'node:test';
import { commandOf } from '../leftovers.mjs';
import { livekitServerPath } from '../livekit.mjs';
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
