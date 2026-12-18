// Run in a with-test-tree.sh checkout after building t3 (server). The ssh shim
// only replaces transport: both generated remote scripts and the CLI are real.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { listenerPid } from '../../scripts/profile-engine-pid.mjs';

const tree = process.env.RUBATO_TEST_TREE;
assert(tree && tree === process.cwd() && /rubato-t3-check\.[^/]+\/t3$/.test(tree));
const entry = join(tree, 'apps/server/dist/bin.mjs');
assert(existsSync(entry));
const packaged = Boolean(process.env.RUBATO_WSL_TEST_BUNDLE);
if (packaged) assert(existsSync(join(tree, 't3')));
const integration = dirname(dirname(fileURLToPath(import.meta.url)));
const wrapper = new URL('../remote-server.mjs', import.meta.url).href;

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

test('an SSH peer borrows a desktop backend and authenticates independently', { timeout: 90000 }, async t => {
  // An engine's Unix socket also needs to fit under the OS path length limit.
  const home = mkdtempSync(join(packaged ? (process.platform === 'darwin' ? '/private/tmp' : '/tmp') : tree, 'ssh home '));
  const profile = join(home, '.rubato-pi/agent');
  const lock = join(profile, 'server/owner.lock');
  const data = join(home, '.t3');
  const installed = join(home, '.rubato/t3-home');
  const runtime = join(data, 'userdata/server-runtime.json');
  const bin = join(home, 'bin');
  mkdirSync(bin);
  mkdirSync(join(data, 'wsl-runtime'), { recursive: true });
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(home, '.rubato/t3-remote-server.mjs'), `import { startRemoteServer } from ${JSON.stringify(wrapper)};\nstartRemoteServer(${JSON.stringify({t3Source:tree,t3Home:installed,node:process.execPath})});\n`);
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh
cd "$HOME" || exit 1
while [ "$#" -gt 0 ]; do
  case "$1" in
    -G) echo 'hostname test.invalid'; exit 0 ;;
    -L) exec node forward.mjs "$2" ;;
  esac
  shift
done
echo shell >> calls
exec sh -s -- test-key
`, { mode: 0o700 });
  writeFileSync(join(home, 'forward.mjs'), `
import { createServer, connect } from 'node:net';
const [local, host, port] = process.argv[2].split(':');
if (host !== '127.0.0.1') throw new Error('not loopback');
createServer(client => {
  const remote = connect(Number(port), host);
  client.on('error', () => remote.destroy());
  remote.on('error', () => client.destroy());
  client.pipe(remote).pipe(client);
}).listen(Number(local), host);
`);
  const env = { HOME: home, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, T3CODE_NO_BROWSER: '1' };
  const saved = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);
  let server;
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const done = once(server, 'exit');
    server.kill('SIGTERM');
    const deadline = setTimeout(() => server.kill('SIGKILL'), 8000);
    try { await done; } finally { clearTimeout(deadline); }
  }
  t.after(async () => {
    await stop();
    Object.assign(process.env, saved);
    rmSync(home, { recursive: true, force: true });
  });
  const require = createRequire(join(tree,'packages/ssh/package.json'));
  const [ssh, Effect, Layer, Services, Crypto, auth] = await Promise.all([
    import(join(tree,'packages/ssh/src/tunnel.ts')),
    ...['effect/Effect','effect/Layer','@effect/platform-node/NodeServices','@effect/platform-node/NodeCrypto'].map(x => import(require.resolve(x))),
    import(join(tree,'packages/contracts/src/auth.ts')),
  ]);
  const run = effect => Effect.runPromise(effect.pipe(Effect.provide(Layer.mergeAll(Services.layer, Crypto.layer))));
  const [Http, Net, SshAuth] = await Promise.all([
    import(require.resolve('effect/http/FetchHttpClient')),
    import(join(tree,'packages/shared/src/Net.ts')),
    import(join(tree,'packages/ssh/src/auth.ts')),
  ]);
  const target = { alias:'test.invalid', hostname:'test.invalid', username:null, port:null };
  const desktopSource = readFileSync(join(tree,'apps/desktop/src/ssh/DesktopSshEnvironment.ts'),'utf8');
  const runner = {
    nodeScriptPath: desktopSource.match(/nodeScriptPath: "([^"]+)"/)?.[1],
    nodeEngineRange: require(join(tree, 'apps/server/package.json')).engines.node,
  };
  assert(runner.nodeScriptPath);
  const {currentDesktopBootstrapToken} = await import(join(tree,'packages/shared/src/desktopBootstrapToken.ts'));
  const launch = () => run(ssh.launchOrReuseRemoteServer(target, undefined, runner));
  const pair = port => run(ssh.issueRemotePairingToken(target, undefined, runner, port));
  let origin;
  let diagnostics = () => '';
  async function requestBackend(route, init) {
    try {
      return await fetch(origin + route, init);
    } catch (error) {
      console.error(route, diagnostics(), 'runtime record present:', existsSync(runtime));
      throw error;
    }
  }
  const start = async () => {
    const port = await freePort();
    const desktopBootstrapSecret = randomUUID();
    const desktopBootstrapToken = await run(currentDesktopBootstrapToken(desktopBootstrapSecret,Date.now()));
    server = spawn(packaged ? join(tree, 't3') : process.execPath,
      [...(packaged ? [] : [entry]), '--bootstrap-fd','0'], { cwd:home, env, stdio:['pipe','pipe','pipe'] });
    let output = '';
    for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-4096); });
    diagnostics = () => `Server exit: ${server.exitCode ?? server.signalCode ?? 'running'}\n` +
      output.replaceAll(desktopBootstrapToken, '[test seed]').replaceAll(desktopBootstrapSecret, '[test secret]').slice(-1200);
    server.stdin.end(JSON.stringify({ mode:'desktop', noBrowser:true, host:'127.0.0.1', port, desktopBootstrapToken, desktopBootstrapSecret, tailscaleServeEnabled:false, tailscaleServePort:443 })+'\n');
    for (let i=0; i<240 && !existsSync(runtime) && server.exitCode === null; i++) await delay(100);
    assert(existsSync(runtime), diagnostics());
    const record = JSON.parse(readFileSync(runtime));
    assert.equal(record.pid, server.pid);
    assert.equal(record.port, port);
    if (packaged) {
      // Use the same owner lookup as the successor, not just the existence
      // of the lock: a live, draining process must not look abandoned.
      const pid = listenerPid(profile);
      assert(pid, 'the supervised CLI cannot identify the running profile owner');
      assert.equal(Number(spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { env, encoding:'utf8' }).stdout), server.pid);
    }
    origin = record.origin;
    return { port, desktopBootstrapToken };
  };
  const exchange = async credential => {
    const response = await requestBackend('/oauth/token', { method:'POST', body:new URLSearchParams({
      grant_type:auth.AuthTokenExchangeGrantType, subject_token:credential,
      subject_token_type:auth.AuthEnvironmentBootstrapTokenType, requested_token_type:auth.AuthAccessTokenType,
    }) });
    if (!response.ok) return null;
    return (await response.json()).access_token;
  };
  const active = async token => (await (await requestBackend('/api/auth/session', {headers:{authorization:`Bearer ${token}`}})).json()).authenticated;
  const first = await start();
  const desktop = await exchange(first.desktopBootstrapToken);
  assert(desktop);
  const discovered = await launch();
  assert.equal(discovered.remoteServerKind, 'external');
  assert.equal(discovered.remotePort, first.port);
  const managed = Layer.mergeAll(Services.layer, Crypto.layer, Http.layer, Net.layer,
    SshAuth.SshPasswordPrompt.disabledLayer,
    ssh.SshEnvironmentManager.layer({resolveCliRunner: Effect.succeed(runner)}));
  const { credential, peer } = await Effect.runPromise(Effect.gen(function* () {
    const manager = yield* ssh.SshEnvironmentManager;
    const result = yield* manager.ensureEnvironment(target, {issuePairingToken:true});
    assert.equal(result.remoteServerKind, 'external');
    const direct = origin;
    origin = new URL(result.httpBaseUrl).origin;
    assert.notEqual(origin, direct);
    const token = yield* Effect.promise(() => exchange(result.pairingToken));
    assert(yield* Effect.promise(() => active(token)));
    origin = direct;
    const calls = readFileSync(join(home,'calls'),'utf8');
    yield* manager.disconnectEnvironment(target);
    assert.equal(readFileSync(join(home,'calls'),'utf8'), calls);
    yield* manager.ensureEnvironment(target);
    const reconnected = readFileSync(join(home,'calls'),'utf8');
    yield* manager.closeAllTunnels;
    assert.equal(readFileSync(join(home,'calls'),'utf8'), reconnected);
    return { credential:result.pairingToken, peer:token };
  }).pipe(Effect.provide(managed), Effect.scoped));
  assert(peer && peer !== desktop);
  assert.equal(await exchange(credential), null);
  const both = () => Promise.all([active(desktop),active(peer)]);
  assert.deepEqual(await both(), [true,true]);
  const restart = spawnSync('sh',[join(integration,'restart-ssh-servers.sh')], {env});
  assert.equal(restart.status, 2);
  assert.deepEqual(await both(), [true,true]);
  assert.equal(JSON.parse(readFileSync(runtime)).pid, server.pid);
  await stop();
  await assert.rejects(launch);
  await assert.rejects(pair(first.port));
  // Stand in for /proc/PID/exe on this Mac. The second launch must use
  // the staged runtime's t3, not the source wrapper or an installed Node.
  const staged = join(data,'wsl-runtime','test-build');
  mkdirSync(join(staged,'bin'), { recursive:true });
  renameSync(join(home,'.rubato/t3-remote-server.mjs'), join(home,'disabled.mjs'));
  writeFileSync(join(bin,'readlink'), `#!/bin/sh\necho "${staged}/bin/node"\n`, {mode:0o700});
  writeFileSync(join(staged,'t3'), `#!/bin/sh\nexec "${process.execPath}" "${entry}" "$@"\n`, {mode:0o700});
  const second = await start();
  const ownership = packaged ? statSync(lock) : null;
  assert.equal((await launch()).remotePort, second.port);
  if (first.port !== second.port) await assert.rejects(pair(first.port));
  assert.equal(server.exitCode ?? server.signalCode, null, diagnostics());
  assert.ok((await requestBackend('/.well-known/t3/environment')).ok, diagnostics());
  const renewed = await exchange(second.desktopBootstrapToken);
  assert(renewed && await active(renewed));
  assert(await active(peer));
  const fresh = await exchange((await pair(second.port)).credential);
  assert(fresh && await active(fresh));
  if (ownership) {
    // A lost lock used to kill the new engine at its first heartbeat, just
    // after discovery. Require a renewal; never retry a failed HTTP call.
    const renewedLock = () => {
      const current = statSync(lock);
      assert.equal(current.ino, ownership.ino);
      return current.mtimeMs > ownership.mtimeMs;
    };
    for (let i=0; i<120 && !renewedLock(); i++) await delay(100);
    assert(renewedLock(), diagnostics());
    console.log('Replacement engine renewed its profile lock');
  }
  assert.deepEqual(await Promise.all([active(renewed),active(peer)]), [true,true]);
  assert(!existsSync(join(installed, 'userdata/statev2.sqlite')));
});
