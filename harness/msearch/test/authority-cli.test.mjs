import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { canonicalFolder, mailbox, seal, unseal, writePrivate } from '../src/authority.mjs';
import { executeLocalSearch, listLocalIndexedScopes, runSearchCli } from '../src/cli.mjs';

const MSEARCH_MJS = fileURLToPath(new URL('../msearch.mjs', import.meta.url));

function writeNote(agentsDir, store, relFile, title, body) {
  const target = path.join(agentsDir, store, 'repo', relFile);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `---\ndescription: ${title}\n---\n# ${title}\n\n${body}\n`, 'utf8');
}

function seedBackground(agentsDir, store, count = 45) {
  for (let i = 0; i < count; i += 1) {
    writeNote(agentsDir, store, `notes/bg-${i}.md`, `Background ${i}`, `ordinary unrelated record ${i}`);
  }
}

function baseEnv(memoryRoot, home) {
  return {
    PATH: process.env.PATH,
    HOME: home,
    RUBATO_MEMORY_HOME: memoryRoot,
    RUBATO_CONFIG_PATH: path.join(home, 'nonexistent-rubato.jsonc'),
    RUBATO_AI_GATEWAY_URL: 'off',
    MSEARCH_RERANK: '0',
  };
}

function captureStreams() {
  let stdout = '';
  let stderr = '';
  return {
    stdout: { write: (chunk) => { stdout += String(chunk); } },
    stderr: { write: (chunk) => { stderr += String(chunk); } },
    out: () => stdout,
    err: () => stderr,
  };
}

/** Real encrypted mailbox relay backed by real host msearch execution (restricted to granted store + user.shared). */
function startRealMailboxRelay({ clientMemoryRoot, hostMemoryRoot, hostHome, grant, failWith }) {
  const dir = mailbox(clientMemoryRoot, grant.id);
  mkdirSync(dir, { recursive: true });
  const handled = new Set();
  let stopped = false;

  const hostEnv = baseEnv(hostMemoryRoot, hostHome);

  async function handleHostOperation(store, operation) {
    if (failWith) throw new Error(failWith);
    const allowed = new Set(['user.shared', ...(store ? [store] : [])]);
    if (operation.op !== 'search') throw new Error(`unexpected op: ${operation.op}`);
    if (operation.listScopes) {
      const listed = await listLocalIndexedScopes({ env: hostEnv });
      return { scopes: listed.scopes.filter((s) => allowed.has(s)), current: store };
    }
    let scopes;
    if (operation.scopeId) {
      if (!allowed.has(operation.scopeId)) throw new Error(`access denied: store '${operation.scopeId}' is not granted`);
      scopes = new Set([operation.scopeId]);
    } else if (operation.scope === 'user') {
      scopes = new Set(['user.shared']);
    } else {
      scopes = allowed;
    }
    const res = await executeLocalSearch({
      query: operation.query,
      scopes,
      limit: operation.limit,
      json: operation.json === true,
      includeIntents: false,
      env: hostEnv,
      caller: 'test-relay',
    });
    return { text: res.text, items: res.items, notice: res.notice, ...(res.warning ? { warning: res.warning } : {}) };
  }

  const timer = setInterval(async () => {
    if (stopped) return;
    let files;
    try { files = readdirSync(dir); } catch { return; }
    for (const file of files) {
      if (!file.endsWith('.request') || handled.has(file)) continue;
      handled.add(file);
      const id = file.slice(0, -'.request'.length);
      const reqPath = path.join(dir, file);
      const replyPath = path.join(dir, `${id}.reply`);
      try {
        const packet = JSON.parse(readFileSync(reqPath, 'utf8'));
        const req = unseal(grant, packet, 'request');
        let payload;
        try {
          const value = await handleHostOperation(req.store ?? null, req.operation);
          payload = { value };
        } catch (error) {
          payload = { error: error instanceof Error ? error.message : String(error) };
        }
        writePrivate(replyPath, seal(grant, id, 'response', payload));
      } catch { /* ignore transient reads */ }
    }
  }, 15);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

function runMsearchProcess(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MSEARCH_MJS, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('msearch CLI routes linked client searches to host without leaking unrelated projects, and executes real msearch.mjs subprocess', async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'msearch-auth-linked-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const hostHome = path.join(tmp, 'host-home');
  const clientHome = path.join(tmp, 'client-home');
  const hostMem = path.join(hostHome, 'memory');
  const clientMem = path.join(clientHome, 'memory');
  const linkedCwd = path.join(tmp, 'client-linked-nongit');
  mkdirSync(linkedCwd, { recursive: true });
  mkdirSync(hostHome, { recursive: true });
  mkdirSync(clientHome, { recursive: true });

  // Host stores: linked proj-a, user.shared, and unrelated secret-proj.
  const hostAgents = path.join(hostMem, 'agents');
  writeNote(hostAgents, 'proj-a', 'decisions/aurora.md', 'Aurora beacon 4411 routing', 'aurora-beacon-4411 belongs to host proj-a');
  writeNote(hostAgents, 'user.shared', 'prefs/aurora.md', 'Aurora beacon 4411 user pref', 'aurora-beacon-4411 user preference');
  writeNote(hostAgents, 'secret-proj', 'decisions/secret.md', 'Aurora beacon 4411 secret', 'aurora-beacon-4411 confidential secret-proj');
  seedBackground(hostAgents, 'proj-a', 45);

  // Stale client local copy that must NEVER be returned on linked client.
  writeNote(path.join(clientMem, 'agents'), 'proj-a', 'decisions/stale.md', 'Stale local', 'aurora-beacon-4411 stale local fork');

  const grant = {
    id: randomUUID(),
    key: randomBytes(32).toString('hex'),
    projects: [{ cwd: canonicalFolder(linkedCwd), store: 'proj-a' }],
  };
  writePrivate(path.join(clientMem, 'sharing', 'authority.json'), { version: 1, mode: 'client', grants: [grant] });

  const relay = startRealMailboxRelay({ clientMemoryRoot: clientMem, hostMemoryRoot: hostMem, hostHome, grant });
  t.after(() => relay.stop());

  const clientEnv = baseEnv(clientMem, clientHome);

  // Real msearch.mjs subprocess with -a (all): must return proj-a + user.shared, NEVER secret-proj or stale local.
  const proc = await runMsearchProcess(['-a', '--json', '--', 'aurora-beacon-4411'], { cwd: linkedCwd, env: clientEnv });
  assert.equal(proc.code, 0, proc.stderr);
  const items = JSON.parse(proc.stdout);
  const paths = items.map((i) => i.rel_path);
  assert.ok(paths.includes('proj-a/repo/decisions/aurora.md'), `expected host proj-a in ${JSON.stringify(paths)}`);
  assert.ok(paths.includes('user.shared/repo/prefs/aurora.md'), `expected host user.shared in ${JSON.stringify(paths)}`);
  assert.ok(!paths.some((p) => p.startsWith('secret-proj/')), `secret-proj leaked: ${JSON.stringify(paths)}`);
  assert.ok(!paths.some((p) => p.includes('stale.md')), `stale local leaked: ${JSON.stringify(paths)}`);

  // --scope secret-proj is denied.
  const denied = captureStreams();
  const deniedCode = await runSearchCli(['--scope', 'secret-proj', '--', 'aurora-beacon-4411'], {
    cwd: linkedCwd, env: clientEnv, stdout: denied.stdout, stderr: denied.stderr,
  });
  assert.equal(deniedCode, 1);
  assert.match(denied.err(), /access denied/i);

  // --list-scopes only exposes proj-a and user.shared (never secret-proj).
  const listed = captureStreams();
  const listCode = await runSearchCli(['--list-scopes'], {
    cwd: linkedCwd, env: clientEnv, stdout: listed.stdout, stderr: listed.stderr,
  });
  assert.equal(listCode, 0);
  assert.match(listed.out(), /\* proj-a/);
  assert.match(listed.out(), /user\.shared/);
  assert.doesNotMatch(listed.out(), /secret-proj/);
});

test('msearch CLI on unlinked client keeps project local, fetches shared user from host, and never leaks unrelated local or host projects', async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'msearch-auth-unlinked-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const hostHome = path.join(tmp, 'host-home');
  const clientHome = path.join(tmp, 'client-home');
  const hostMem = path.join(hostHome, 'memory');
  const clientMem = path.join(clientHome, 'memory');
  const unlinkedRepo = path.join(tmp, 'local-unlinked');
  mkdirSync(unlinkedRepo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: unlinkedRepo });
  mkdirSync(hostHome, { recursive: true });
  mkdirSync(clientHome, { recursive: true });

  // Host has user.shared (authoritative) + unrelated host-secret.
  const hostAgents = path.join(hostMem, 'agents');
  writeNote(hostAgents, 'user.shared', 'prefs/nebula.md', 'Nebula pulse 7721 host user', 'nebula-pulse-7721 authoritative host user');
  writeNote(hostAgents, 'host-secret', 'decisions/h.md', 'Nebula pulse 7721 host secret', 'nebula-pulse-7721 host secret project');
  seedBackground(hostAgents, 'user.shared', 45);

  // Client has local-unlinked (current unlinked git repo), other-local (unrelated), and stale local user.shared.
  const clientAgents = path.join(clientMem, 'agents');
  writeNote(clientAgents, 'local-unlinked', 'decisions/local.md', 'Nebula pulse 7721 local project note', 'nebula-pulse-7721 local unlinked project');
  writeNote(clientAgents, 'other-local', 'decisions/other.md', 'Nebula pulse 7721 other local project', 'nebula-pulse-7721 unrelated other-local');
  writeNote(clientAgents, 'user.shared', 'prefs/stale-local-user.md', 'Nebula pulse 7721 stale local user', 'nebula-pulse-7721 stale local user fork');
  seedBackground(clientAgents, 'local-unlinked', 45);

  const grant = {
    id: randomUUID(),
    key: randomBytes(32).toString('hex'),
    projects: [{ cwd: path.join(tmp, 'linked'), store: 'linked' }],
  };
  writePrivate(path.join(clientMem, 'sharing', 'authority.json'), { version: 1, mode: 'client', grants: [grant] });

  const relay = startRealMailboxRelay({ clientMemoryRoot: clientMem, hostMemoryRoot: hostMem, hostHome, grant });
  t.after(() => relay.stop());

  const clientEnv = baseEnv(clientMem, clientHome);

  // -a on unlinked client must merge local-unlinked + host user.shared, and leak NEITHER other-local NOR host-secret NOR stale local user.shared.
  const s = captureStreams();
  const code = await runSearchCli(['-a', '--json', '-k', '10', '--', 'nebula-pulse-7721'], {
    cwd: unlinkedRepo, env: clientEnv, stdout: s.stdout, stderr: s.stderr,
  });
  assert.equal(code, 0, s.err());
  const items = JSON.parse(s.out());
  const paths = items.map((i) => i.rel_path);
  assert.ok(paths.includes('local-unlinked/repo/decisions/local.md'), `missing local-unlinked: ${JSON.stringify(paths)}`);
  assert.ok(paths.includes('user.shared/repo/prefs/nebula.md'), `missing host user.shared: ${JSON.stringify(paths)}`);
  assert.ok(!paths.some((p) => p.startsWith('other-local/')), `other-local leaked: ${JSON.stringify(paths)}`);
  assert.ok(!paths.some((p) => p.startsWith('host-secret/')), `host-secret leaked: ${JSON.stringify(paths)}`);
  assert.ok(!paths.some((p) => p.includes('stale-local-user.md')), `stale local user.shared leaked: ${JSON.stringify(paths)}`);

  // --scope other-local is denied on unlinked client.
  const denied = captureStreams();
  const deniedCode = await runSearchCli(['--scope', 'other-local', '--', 'nebula-pulse-7721'], {
    cwd: unlinkedRepo, env: clientEnv, stdout: denied.stdout, stderr: denied.stderr,
  });
  assert.equal(deniedCode, 1);
  assert.match(denied.err(), /access denied/i);
});

test('msearch CLI on host mode binds non-git mapped roots locally and never routes to clients; client fails closed without fallback on network/config failure', async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'msearch-auth-host-fail-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const hostHome = path.join(tmp, 'host-home');
  const hostMem = path.join(hostHome, 'memory');
  const nonGitHostDir = path.join(tmp, 'host-nongit-folder');
  mkdirSync(nonGitHostDir, { recursive: true });
  mkdirSync(hostHome, { recursive: true });

  const hostAgents = path.join(hostMem, 'agents');
  writeNote(hostAgents, 'mapped-nongit', 'decisions/host.md', 'Quasar host 5519 non-git note', 'quasar-host-5519 mapped non-git root');
  seedBackground(hostAgents, 'mapped-nongit', 45);

  const grant = {
    id: randomUUID(),
    key: randomBytes(32).toString('hex'),
    projects: [{ cwd: canonicalFolder(nonGitHostDir), store: 'mapped-nongit' }],
  };
  writePrivate(path.join(hostMem, 'sharing', 'authority.json'), { version: 1, mode: 'host', grants: [grant] });

  let routedBack = false;
  const hostOut = captureStreams();
  const hostCode = await runSearchCli(['--json', '--', 'quasar-host-5519'], {
    cwd: nonGitHostDir,
    env: baseEnv(hostMem, hostHome),
    stdout: hostOut.stdout,
    stderr: hostOut.stderr,
    requestSharedMemoryImpl: async () => {
      routedBack = true;
      throw new Error('must never be called on host');
    },
  });
  assert.equal(hostCode, 0, hostOut.err());
  assert.equal(routedBack, false);
  const hostItems = JSON.parse(hostOut.out());
  assert.deepEqual(hostItems.map((i) => i.rel_path), ['mapped-nongit/repo/decisions/host.md']);

  // Client network failure MUST fail closed with zero local fallback.
  const clientHome = path.join(tmp, 'client-home');
  const clientMem = path.join(clientHome, 'memory');
  const clientCwd = path.join(tmp, 'client-cwd');
  mkdirSync(clientCwd, { recursive: true });
  mkdirSync(clientHome, { recursive: true });
  writeNote(path.join(clientMem, 'agents'), 'user.shared', 'prefs/stale.md', 'Stale', 'quasar-host-5519 stale local');
  writePrivate(path.join(clientMem, 'sharing', 'authority.json'), {
    version: 1,
    mode: 'client',
    grants: [{ id: grant.id, key: grant.key, projects: [{ cwd: canonicalFolder(clientCwd), store: 'mapped-nongit' }] }],
  });

  const failRelay = startRealMailboxRelay({
    clientMemoryRoot: clientMem,
    hostMemoryRoot: hostMem,
    hostHome,
    grant,
    failWith: 'Shared memory is unavailable. Reconnect both devices in Rubato. No local copy was used.',
  });
  t.after(() => failRelay.stop());

  const failed = captureStreams();
  const failCode = await runSearchCli(['--', 'quasar-host-5519'], {
    cwd: clientCwd,
    env: baseEnv(clientMem, clientHome),
    stdout: failed.stdout,
    stderr: failed.stderr,
  });
  assert.equal(failCode, 1);
  assert.equal(failed.out(), '');
  assert.match(failed.err(), /Shared memory is unavailable/);

  // Corrupt authority.json also fails closed without local fallback.
  writeFileSync(path.join(clientMem, 'sharing', 'authority.json'), '{broken', 'utf8');
  const corrupt = captureStreams();
  const corruptCode = await runSearchCli(['--', 'quasar-host-5519'], {
    cwd: clientCwd,
    env: baseEnv(clientMem, clientHome),
    stdout: corrupt.stdout,
    stderr: corrupt.stderr,
  });
  assert.equal(corruptCode, 1);
  assert.equal(corrupt.out(), '');
  assert.match(corrupt.err(), /Shared memory is unavailable/);
});
