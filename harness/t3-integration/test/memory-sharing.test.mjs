// Independent HOME, memory root, project names and server instances. Real
// authenticated-route payloads, Git and engine CLIs; no live profile or model.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mailbox, requestSharedMemory, seal, shareRoute, unseal } from '../../msearch/src/authority.mjs';
import { runSearchCli } from '../../msearch/src/cli.mjs';
import { fakeFetch, sink } from '../../msearch/test/helpers.mjs';
import { createMemoryService, handleMemoryRequest, USER_STORE } from '../src/memory/service.mjs';

async function device(t, name, extra = {}) {
  const home = await mkdtemp(path.join(tmpdir(), `memory-${name}-`));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, 'isolated');
  const cwd = path.join(home, 'projects', name);
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, RUBATO_MEMORY_HOME: root,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
    ...extra,
  };
  await mkdir(cwd, { recursive: true });
  const service = createMemoryService({ env });
  const post = async (action, body = {}) => {
    const res = await handleMemoryRequest(service, new Request(`http://test/rubato/memory/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status}: ${data.error.message}`);
    return data;
  };
  return { home, root, cwd, env, service, post };
}

const pair = { hostId: 'device-a', clientId: 'device-b' };
const unlink = { ...pair, projects: [] };
async function connect(host, client, projects = [{ id: 'pair', cwd: host.cwd }]) {
  const { route } = await host.post('work-link', { ...pair, projects });
  await client.post('work-link', { ...pair, route, projects: projects.map(p => ({ id: p.id, cwd: client.cwd })) });
  // Stand-in for the browser's two authenticated HTTP connections.
  async function relay() {
    const grant = route.id;
    const { packet } = await client.post('work-poll', { ...pair, projects: ['pair'] });
    assert.ok(packet);
    const result = await host.post('work-execute', { packet });
    await client.post('work-reply', { grant, request: packet.id, packet: result.packet });
    return packet;
  }
  async function through(work) {
    const [value] = await Promise.all([work, relay()]);
    return value;
  }
  return { route, relay, through };
}

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { encoding: 'utf8' }).trim();
}
const record = 'decisions/path.md';
const text = '---\ndescription: The active route\n---\n\n# Active route\n\nUse the bridge.\n';
async function seed(host, store, content = text) {
  const repo = path.join(host.root, 'agents', store, 'repo');
  await mkdir(path.join(repo, 'decisions'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(path.join(repo, record), content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'initial');
  return repo;
}

test('connection does not grant memory; explicit pairs survive checkout removal, never infer by name', async t => {
  const host = await device(t, 'desktop');
  const client = await device(t, 'workstation');
  assert.equal(shareRoute(client.root, client.cwd), undefined);
  assert.equal(host.service.actions.some(action => action.startsWith('share-')), false);
  assert.equal(existsSync(host.root), false);
  await assert.rejects(host.post('work-link', { ...pair, clientId: pair.hostId, projects: [] }), /403/);
  await assert.rejects(host.post('work-execute', { packet: {} }), /403/);
  for (const cwd of [host.home, path.join(host.home, '.rubato', 'companion'), path.join(host.root, 'agents')])
    await assert.rejects(connect(host, client, [{ id: 'private', cwd }]), /403/);
  await mkdir(path.join(host.cwd, '.rubato'));
  await writeFile(path.join(host.cwd, '.rubato/rubato.jsonc'), '{"memory":{"agent":"segno"}}');
  await assert.rejects(connect(host, client), /403/);
  await writeFile(path.join(host.cwd, '.rubato/rubato.jsonc'), '{"memory":{"agent":"history"}}');
  const { route } = await connect(host, client);
  await assert.rejects(client.post('work-poll', { ...pair, projects: ['other'] }), /403/);
  await assert.rejects(client.post('work-poll', { ...pair, hostId: 'unrelated', projects: ['pair'] }), /403/);
  assert.equal(shareRoute(host.root, host.cwd).project, 'history');
  assert.equal(shareRoute(client.root, path.join(client.cwd, 'src')).project, 'history');
  assert.equal(shareRoute(client.root, `${client.cwd}-other`).project, undefined);
  assert.equal(shareRoute(client.root, path.join(client.home, 'archive/workstation')).project, undefined);
  await rm(host.cwd, { recursive: true });
  assert.equal(shareRoute(host.root, host.cwd).project, 'history');
  const restarted = createMemoryService({ env: host.env });
  assert.deepEqual(await restarted.handle('work-link', { ...pair, projects: [{ id: 'pair', cwd: host.cwd }] }), { route });
  await assert.rejects(client.post('work-link', { hostId: 'new', clientId: 'other', projects: [{ id: 'x', cwd: client.cwd }] }), /403/);
});

test('linked project scope, no blanket route forwarding, replay protection and unlink', async t => {
  const host = await device(t, 'trusted');
  const client = await device(t, 'client');
  const { route, relay } = await connect(host, client);
  const forge = (store, operation, key = route) => seal(key, randomUUID(), 'request',
    { store, operation, deadline: Date.now() + 5000 });
  const send = packet => host.post('work-execute', { packet });
  await assert.rejects(send(forge('other', { op: 'page-store' })), /403/);
  await assert.rejects(send(forge('trusted', { op: 'page-store' }, { ...route, key: '0'.repeat(64) })), /403/);
  for (const operation of [{ op: 'companion-file' }, { op: 'self' }, { op: 'page-read', action: 'save-file' },
    { op: 'page-read', action: 'file', input: { path: '../../.git/config' } }]) {
    const result = await send(forge('trusted', operation));
    assert.ok(unseal(route, result.packet, 'response').error);
  }
  const call = () => requestSharedMemory(client.root, client.cwd, { op: 'page-store' });
  const [summary, packet] = await Promise.all([call(), relay()]);
  assert.equal(summary.empty, true);
  assert.equal(JSON.stringify(packet).includes('page-store'), false);
  await assert.rejects(send(packet), /403/);
  const old = forge('trusted', { op: 'page-store' });
  await host.post('work-link', unlink);
  await assert.rejects(send(old), /403/);
  assert.equal(shareRoute(client.root, client.cwd).mode, 'client');
  await client.post('work-link', { ...unlink, route: null });
  assert.equal(shareRoute(client.root, client.cwd), undefined);
});

test('removing only one work location keeps the other project and user memory, but rejects stale requests', async t => {
  const host = await device(t, 'original');
  const client = await device(t, 'remote');
  const folders = d => [{ id: 'pair', cwd: d.cwd }, { id: 'next', cwd: path.join(d.home, 'next') }];
  const { route } = await host.post('work-link', { ...pair, projects: folders(host) });
  await client.post('work-link', { ...pair, projects: folders(client), route });
  const old = seal(route, randomUUID(), 'request', {
    store: 'next', operation: { op: 'page-store' }, deadline: Date.now() + 5000,
  });
  assert.equal(shareRoute(client.root, folders(client)[1].cwd).project, 'next');
  const { through } = await connect(host, client);
  assert.equal(shareRoute(client.root, folders(client)[1].cwd).project, undefined);
  await assert.rejects(host.post('work-execute', { packet: old }), /403/);
  await assert.rejects(client.post('work-poll', { ...pair, projects: ['pair', 'next'] }), /403/);
  assert.equal((await through(requestSharedMemory(client.root, client.cwd, { op: 'page-store' }))).empty, true);
  const repo = await seed(host, USER_STORE);
  assert.equal((await through(client.post('user-view'))).revision, git(repo, 'rev-parse', 'HEAD'));
});

test('a second desktop cannot replace a route with a stale partial list or its rollback', async t => {
  const host = await device(t, 'host');
  const client = await device(t, 'client');
  const { route } = await connect(host, client);
  const current = [{ id: 'pair', cwd: host.cwd }];
  const retry = await host.post('work-link', { ...pair, expected: [], projects: current });
  assert.equal(retry.unchanged, true);
  assert.equal(retry.route.id, route.id);
  await assert.rejects(host.post('work-link', { ...pair, expected: [], projects: [] }), /403/);
  await assert.rejects(host.post('work-link', { ...pair, expected: [], projects: [{ id: 'other', cwd: host.cwd }] }), /403/);
  assert.ok(shareRoute(host.root, host.cwd));
});

test('rollback after a dropped reset keeps the original route usable and preserves replay protection', async t => {
  const host = await device(t, 'origin');
  const client = await device(t, 'work');
  const { relay, route, through } = await connect(host, client);
  const inspect = () => requestSharedMemory(client.root, client.cwd, { op: 'page-store' });
  const [, packet] = await Promise.all([inspect(), relay()]);
  const { removed } = await host.post('work-link', unlink);
  assert.equal(shareRoute(host.root, host.cwd), undefined);
  const restored = await host.post('work-link', { ...pair, projects: [{ id: 'pair', cwd: host.cwd }], restore: removed });
  assert.deepEqual(restored.route, route);
  await assert.rejects(host.post('work-execute', { packet }), /403/);
  assert.equal((await through(inspect())).empty, true);
});

test('a missed request expires, reconnect succeeds and no client repo appears', async t => {
  const host = await device(t, 'origin');
  const client = await device(t, 'other');
  const { through } = await connect(host, client);
  const inspect = () => requestSharedMemory(client.root, client.cwd, { op: 'page-store' });
  await assert.rejects(inspect(), /unavailable/);
  assert.equal((await through(inspect())).empty, true);
  assert.equal(existsSync(path.join(client.root, 'agents')), false);
});

test('a lost relay after dispatch reports an uncertain result and never retries the write', async t => {
  const host = await device(t, 'source');
  const client = await device(t, 'client');
  const { route } = await connect(host, client);
  const grant = route.id;
  const pending = requestSharedMemory(client.root, client.cwd, { op: 'page-store' });
  const { packet } = await client.post('work-poll', { ...pair, projects: ['pair'] });
  await client.post('work-pending', { grant, request: packet.id });
  await utimes(path.join(mailbox(client.root, grant), `${packet.id}.sent`), 0, 0);
  await assert.rejects(pending, /result is unknown/i);
  await assert.rejects(client.post('work-pending', { grant, request: packet.id }), /403/);
  assert.equal(existsSync(path.join(client.root, 'agents')), false);
});

test('two identities edit one real project; stale save and stale delete cannot discard a concurrent change', async t => {
  const host = await device(t, 'author');
  const client = await device(t, 'reader');
  const { through } = await connect(host, client);
  const repo = await seed(host, 'author');
  await seed(host, 'unrelated', 'not shared');
  const local = { store: 'author', path: record };
  const shared = { store: 'shared.author', path: record };
  const stores = await through(client.post('stores'));
  assert.deepEqual(stores.stores.map(s => s.store), [shared.store]);
  const list = await through(client.post('files', shared));
  const file = await through(client.post('file', shared));
  assert.equal(file.content, text);
  const remoteEdit = content => through(client.post('save-file', { ...shared, content, revision: file.revision }));
  const results = await Promise.allSettled([
    remoteEdit(text + 'Remote\n'),
    host.post('save-file', { ...local, content: text + 'Local\n', revision: file.revision }),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, JSON.stringify(results));
  assert.match(results.find(r => r.status === 'rejected').reason.message, /409/);
  await assert.rejects(through(client.post('delete-file', { ...shared, revision: list.files[0].revision })), /409/);
  const changed = await through(client.post('file', shared));
  assert.equal(changed.content, await readFile(path.join(repo, record), 'utf8'));
  assert.equal(git(repo, 'rev-list', '--count', 'HEAD'), '2');
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(existsSync(path.join(client.root, 'agents')), false);
});

test('removing a checkout does not re-expose a stale client repository or allow editing it', async t => {
  const host = await device(t, 'source');
  const client = await device(t, 'client');
  const old = await seed(client, 'former-project');
  await mkdir(path.join(client.cwd, '.rubato'));
  await writeFile(path.join(client.cwd, '.rubato/rubato.jsonc'), '{"memory":{"agent":"former-project"}}');
  const { through } = await connect(host, client);
  await rm(client.cwd, { recursive: true });
  const list = await through(client.post('stores'));
  assert.deepEqual(list.stores.map(entry => entry.store), ['shared.source']);
  const stale = { store: 'former-project', path: record };
  await assert.rejects(client.post('save-file', { ...stale, content: 'stale edit' }), /shared memory/);
  assert.equal(await readFile(path.join(old, record), 'utf8'), text);
});

test('linking a project also connects the user view and companion curation, never an old client store', async t => {
  const host = await device(t, 'source');
  const client = await device(t, 'sink');
  const { through, route } = await connect(host, client);
  const repo = await seed(host, USER_STORE);
  const old = await seed(client, USER_STORE, 'Do not use this old record');
  for (const id of ['client-request', 'private-request']) {
    const dir = path.join(host.root, 'agents', USER_STORE, 'runtime/asks', id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'request.json'), JSON.stringify({
      id, text: id, createdAt: new Date().toISOString(), source: id === 'client-request' ? route.id : undefined,
    }));
    await writeFile(path.join(dir, 'result.json'), JSON.stringify({
      id, status: 'failed', reason: 'private-provider-log', attempts: [{ error: 'private-provider-log' }],
    }));
  }
  const view = await through(client.post('user-view'));
  assert.equal(view.revision, git(repo, 'rev-parse', 'HEAD'));
  assert.notEqual(view.revision, git(old, 'rev-parse', 'HEAD'));
  assert.deepEqual(view.asks.map(ask => ask.id), ['client-request']);
  assert.doesNotMatch(JSON.stringify(view), /private-provider-log|private-request/);
  await assert.rejects(through(client.post('user-reforget', { id: 'private-request' })), /failed/);
  const terms = [{ term: 'Tessitura', typed: true }, { term: 'Unverified transcript' }];
  const submitted = await through(requestSharedMemory(client.root, client.home, { op: 'dream-terms', terms }));
  assert.equal(submitted.count, 1);
  assert.equal(existsSync(path.join(host.root, 'agents', USER_STORE, 'runtime/inbox')), true);
  assert.equal(existsSync(path.join(client.root, 'agents', USER_STORE, 'runtime/inbox')), false);
  await assert.rejects(through(requestSharedMemory(client.root, client.home, { op: 'dream-context', offset: 0 })), /failed/);
});

test('real engine writes, patch, read and msearch use only the linked project plus user memory', async t => {
  const fake = fakeFetch();
  const gateway = createServer(async (req, res) => {
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const result = await fake.impl(req.url, { body: Buffer.concat(chunks).toString('utf8') });
    res.writeHead(result.status, { 'content-type': 'application/json' });
    res.end(await result.text());
  });
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const host = await device(t, 'binding', { RUBATO_AI_GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}` });
  const client = await device(t, 'client');
  const { through } = await connect(host, client);
  const run = op => through(requestSharedMemory(client.root, client.cwd, op));
  const create = (scope, file_path, body) => run({
    op: 'memory', command: 'create', scope, file_path, reason: 'test writer',
    description: body, file_text: `# ${body}\n\n## Conclusion\n- ${body}\n`,
  });
  const project = 'Walrus migration uses the blue ferry every spring';
  const user = 'Prefers short sentences in casual Korean replies';
  const userFile = 'preferences/replies.md';
  const writes = await Promise.all([create('project', record, project), create('user', userFile, user)]);
  assert.ok(writes.every(w => w.commit?.sha));
  await seed(host, 'unrelated', text + `\n${project}\nPrivate phrase`);
  assert.match((await run({ op: 'read', path: record })).content, /Walrus/);
  assert.match((await run({ op: 'read', path: userFile, scope: 'user' })).content, /Korean/);
  await assert.rejects(run({ op: 'read', path: `unrelated/repo/${record}` }), /failed/);
  const patch = `*** Begin Patch\n*** Update File: ${record}\n@@\n-- ${project}\n+- ${project} on Tuesday\n*** End Patch`;
  assert.ok((await run({ op: 'patch', reason: 'add schedule', input: patch })).commit?.sha);
  const search = async (...argv) => {
    const stdout = sink(), stderr = sink();
    const code = await through(runSearchCli(['--json', ...argv], { cwd: client.cwd, env: client.env, stdout, stderr }));
    assert.equal(code, 0, stderr.text());
    return JSON.parse(stdout.text());
  };
  const matches = await search('-a', 'walrus migration blue ferry spring');
  assert.ok(matches.some(hit => hit.rel_path === `binding/repo/${record}`));
  assert.doesNotMatch(JSON.stringify(matches), /Private phrase|unrelated\/repo/);
  const preferences = await search('-u', 'short sentences casual Korean replies');
  assert.ok(preferences.some(hit => hit.rel_path === `${USER_STORE}/repo/${userFile}`));
  assert.equal(existsSync(path.join(client.root, 'agents')), false);
  await host.post('work-link', unlink);
  await client.post('work-link', { ...unlink, route: null });
  await rm(host.cwd, { recursive: true });
  const rejoined = await connect(host, client);
  assert.equal(rejoined.route.projects[0].store, 'binding');
  const again = await rejoined.through(requestSharedMemory(client.root, client.cwd, { op: 'read', path: record }));
  assert.match(again.content, /Tuesday/);
});
