// Use the packaged entry and real T3 server in the Linux build; use the same
// entry with a disposable T3 build and a native bundle for local verification.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function startBackend(entry, bundle, home, tree, env = process.env) {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const t3Home = path.join(home, '.t3');
  const runtime = path.join(t3Home, 'userdata/server-runtime.json');
  const descriptor = path.join(home, '.rubato-pi/agent/server/connection.json');
  const child = spawn(entry, ['--bootstrap-fd', '0'], { cwd: home, env });
  const exited = once(child, 'exit');
  const stop = () => { if (child.exitCode === null) child.kill('SIGTERM'); };
  let logs = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-1600); });
  const desktopBootstrapToken = randomUUID();
  child.stdin.end(JSON.stringify({ mode: 'desktop', noBrowser: true, host: '127.0.0.1', port,
    desktopBootstrapToken, tailscaleServeEnabled: false, tailscaleServePort: 443 }) + '\n');
  try {
    for (let i = 0; i < 450 && !existsSync(runtime) && child.exitCode === null; i++) await delay(100);
    assert.ok(existsSync(runtime), logs.replaceAll(desktopBootstrapToken, '[test seed]'));
    const record = JSON.parse(await readFile(runtime, 'utf8'));
    assert.equal(record.pid, child.pid);
    assert.equal(record.port, port);
    assert.equal((await fetch(`${record.origin}/.well-known/t3/environment`)).ok, true);
    assert.ok(existsSync(descriptor), 'T3 advertised readiness before the engine started');
    // Exercise the exact pairing CLI the SSH probe chooses for a staged WSL
    // process. This tests the two principals, not the SSH transport itself.
    const auth = await import(path.join(tree, 'packages/contracts/src/auth.ts'));
    const exchange = async seed => {
      const response = await fetch(`${record.origin}/oauth/token`, { method: 'POST', body: new URLSearchParams({
        grant_type: auth.AuthTokenExchangeGrantType, subject_token: seed,
        subject_token_type: auth.AuthEnvironmentBootstrapTokenType, requested_token_type: auth.AuthAccessTokenType,
      }) });
      assert.equal(response.ok, true);
      return (await response.json()).access_token;
    };
    const desktop = await exchange(desktopBootstrapToken);
    const { credential } = JSON.parse(execFileSync(entry, ['auth', 'pairing', 'create', '--base-dir', t3Home, '--json'],
      { cwd: home, env, encoding: 'utf8', timeout: 20_000 }));
    const peer = await exchange(credential);
    assert.ok(desktop && peer && peer !== desktop);
    const checkClients = async () => {
      const active = await Promise.all([desktop, peer].map(async token => {
        const response = await fetch(`${record.origin}/api/auth/session`, { headers: { authorization: `Bearer ${token}` } });
        return (await response.json()).authenticated;
      }));
      assert.deepEqual(active, [true, true]);
      assert.equal(JSON.parse(await readFile(runtime, 'utf8')).pid, child.pid);
    };
    await checkClients();
    Object.assign(process.env, { RUBATO_ENGINE_OWNER: 'app', RUBATO_WSL_DESCRIPTOR: descriptor,
      RUBATO_BRIDGE_MODULE: path.join(bundle, 'harness/t3-integration/src/bridge.mjs') });
    console.log('Desktop bootstrap, T3 health and engine descriptor OK');
    return { stop, exited, checkClients, origin: record.origin, desktop, peer };
  } catch (error) { stop(); throw error; }
}
