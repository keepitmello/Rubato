// Same staging steps as ssh-desktop-auth.mjs (packaged mode). Run inside a
// disposable pinned checkout. Use only these two newly created profiles.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { startBackend } from './wsl-backend.mjs';

const tree = process.env.RUBATO_TEST_TREE;
assert(tree && tree === process.cwd() && /rubato-t3-check\.[^/]+\/t3$/.test(tree));
const bundle = join(tree, 'rubato');
const { requestSharedMemory, shareRoute } = await import(join(bundle, 'harness/msearch/src/authority.mjs'));

test('two authenticated T3 backends use one packaged project and user store', { timeout: 150_000 }, async t => {
  async function device(id) {
    const home = await mkdtemp((process.platform === 'darwin' ? '/private/tmp/' : '/tmp/') + 'rb-pair-');
    const root = join(home, '.rubato/memory');
    const cwd = join(home, 'projects', id);
    await mkdir(cwd, { recursive: true });
    const env = { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: '1' };
    const server = await startBackend(join(tree, 't3'), bundle, home, tree, env);
    t.after(async () => {
      server.stop();
      await server.exited;
      await rm(home, { recursive: true, force: true });
    });
    const post = async (action, body = {}, token = server.peer) => {
      const res = await fetch(`${server.origin}/rubato/memory/work-${action}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200, `${id} ${action}: ${res.status}`);
      return res.json();
    };
    return { ...server, root, cwd, post };
  }
  const host = await device('original');
  const client = await device('workstation');
  assert.notEqual(host.origin, client.origin);
  const pair = { hostId: 'original', clientId: 'workstation' };
  const project = cwd => [{ id: 'book', cwd }];
  const link = { ...pair, projects: project(host.cwd) };
  await assert.rejects(host.post('link', link, null), /401/);
  await assert.rejects(host.post('link', link, client.peer), /401/);
  assert.equal(shareRoute(client.root, client.cwd), undefined);
  const { route } = await host.post('link', link, host.desktop);
  await client.post('link', { ...pair, projects: project(client.cwd), route });
  assert.equal(shareRoute(client.root, client.cwd).project, 'original');
  await assert.rejects(client.post('poll', { ...pair, projects: ['unrelated'] }), /403/);
  // Substitute only the renderer's packet pump. All three legs use real
  // HTTP authentication, the two packaged services and separate profiles.
  async function relay() {
    const { packet } = await client.post('poll', { ...pair, projects: ['book'] });
    assert(packet && packet.grant === route.id);
    const result = await host.post('execute', { packet }, host.desktop);
    await client.post('reply', { grant: packet.grant, request: packet.id, packet: result.packet });
  }
  const run = async op => (await Promise.all([requestSharedMemory(client.root, client.cwd, op), relay()]))[0];
  for (const [scope, store, path] of [
    ['project', 'original', 'decisions/route.md'], ['user', 'user.shared', 'preferences/style.md'],
  ]) {
    const description = `Integrated ${scope} record`;
    const write = await run({ op: 'memory', command: 'create', scope, file_path: path,
      description, reason: 'isolated turn', file_text: `# ${description}\n\n## Conclusion\n- ${description}\n` });
    assert(write.commit?.sha);
    const file = await readFile(join(host.root, 'agents', store, 'repo', path), 'utf8');
    assert(file.includes(description));
    assert.equal((await run({ op: 'read', scope, path })).content, file);
    assert(!existsSync(join(client.root, 'agents', store, 'repo', path)));
  }
  await assert.rejects(requestSharedMemory(client.root, client.cwd, { op: 'page-store' }), /unavailable/);
  assert.match((await run({ op: 'read', scope: 'project', path: 'decisions/route.md' })).content, /Integrated project/);
  const removed = await host.post('link', { ...pair, projects: [] }, host.desktop);
  await client.post('link', { ...pair, projects: [], route: removed.route });
  assert.equal(shareRoute(client.root, client.cwd), undefined);
  assert.equal(shareRoute(host.root, host.cwd), undefined);
  assert(existsSync(join(host.root, 'agents/original/repo/decisions/route.md')));
  await Promise.all([host.checkClients(), client.checkClients()]);
});
