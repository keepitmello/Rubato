import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryService, handleMemoryRequest, USER_STORE } from '../src/memory/service.mjs';
import { unseal } from '../../msearch/src/authority.mjs';

const selection = 'Keep my mornings free.';
const source = `---\ndescription: Private schedule\n---\n# Work\nOnly here.\n${selection}\n`;
async function device(t) {
  const home = await mkdtemp(join(tmpdir(), 'rb-me-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'isolated');
  const segno = join(home, '.rubato', 'companion');
  const other = join(home, 'legacy');
  const cwd = join(home, 'project');
  const file = join(other, '기억', 'areas', 'schedule.md');
  const repo = join(root, 'agents', USER_STORE, 'repo');
  await mkdir(cwd);
  await mkdir(join(segno, 'memory'), { recursive: true });
  await mkdir(join(other, '기억', 'areas'), { recursive: true });
  await writeFile(join(home, '.rubato', 'companions.json'), JSON.stringify({ companions: [
    { id: 'other', title: 'Other', memoryAgent: 'other', home: other, layout: { memory: '기억' } },
  ] }));
  for (const name of ['user.md', 'MEMORY.md', '2026-12-23.md', 'status.md', 'to-ask.md'])
    await writeFile(join(segno, 'memory', name), source);
  await writeFile(file, source);
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, RUBATO_MEMORY_HOME: root,
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const service = createMemoryService({ env });
  async function post(action, input = {}) {
    const response = await handleMemoryRequest(service, new Request(`http://test/rubato/memory/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    }));
    const body = await response.json();
    if (!response.ok) throw new Error(`${response.status}: ${body.error.message}`);
    return body;
  }
  async function target(index = 1) {
    const { id, pages: [{ path, revision }] } = (await post('me-pages')).companions[index];
    return { companionId: id, path, revision };
  }
  return { home, segno, other, file, cwd, repo, post, target };
}

test('lists only registered canonicals, preserves custom layouts and rejects stale edits and forgets', async t => {
  const { post, target, file, repo } = await device(t);
  const { companions } = await post('me-pages');
  assert.deepEqual(companions.map(c => [c.id, c.title, c.pages.map(p => p.path)]), [
    ['segno', 'Segno', ['memory/user.md']], ['other', 'Other', ['기억/areas/schedule.md']],
  ]);
  const page = companions[1].pages[0];
  assert.equal(page.text, source);
  assert.equal(page.description, 'Private schedule');
  assert.equal(page.title, 'Work');
  const before = await target();
  for (const path of ['../user.md', 'memory/MEMORY.md', 'memory/status.md', './memory/user.md', 'memory\\user.md'])
    await assert.rejects(post('me-edit', { ...await target(0), path, text: null }), /400/);
  await assert.rejects(post('me-edit', { ...before, companionId: 'unknown', text: null }), /404/);
  assert.deepEqual(await post('me-edit', { ...before, text: '바뀐 기억' }), { ok: true });
  for (const text of [null, 'old']) await assert.rejects(post('me-edit', { ...before, text }), /409/);
  assert.equal(await readFile(file, 'utf8'), '바뀐 기억');
  assert.deepEqual(await post('me-edit', { ...await target(), text: null }), { ok: true });
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(repo), false);
});

test('linked private file or directory never becomes a readable or writable page', async t => {
  const { post, target, file, other } = await device(t);
  const before = await target();
  await rename(file, join(other, 'real.md'));
  await symlink(join(other, 'real.md'), file);
  assert.deepEqual((await post('me-pages')).companions[1].pages, []);
  await assert.rejects(post('me-edit', { ...before, text: 'wrong' }), /400/);
  await rename(join(other, '기억'), join(other, 'original'));
  await symlink(join(other, 'original'), join(other, '기억'), 'dir');
  await writeFile(join(other, 'original', 'user.md'), source);
  assert.deepEqual((await post('me-pages')).companions[1].pages, []);
  assert.equal(await readFile(join(other, 'real.md'), 'utf8'), source);
});

test('only a confirmed unique exact excerpt moves; two promotions converge and a link never creates a new answer', async t => {
  const { post, target, file, repo } = await device(t);
  const input = { ...await target(), confirmed: true, selection };
  for (const patch of [{ confirmed: 1 }, { confirmed: false }, { selection: 'missing' }, { selection: '.' },
    { selection: '' }, { sharedPath: '../invalid.md' }, { revision: 'stale' }])
    await assert.rejects(post('me-share', { ...input, ...patch }), /400|409/);
  assert.equal(existsSync(repo), false);
  await assert.rejects(post('me-share', { ...input, sharedPath: 'preferences/missing.md' }), /400/);
  assert.equal(await readFile(file, 'utf8'), source);
  assert.deepEqual(await Promise.all([post('me-share', input), post('me-share', { ...input, ...await target(0) })]), [{ ok: true }, { ok: true }]);
  const view = await post('user-view');
  assert.equal(view.count, 1);
  const [shared] = view.topics[0].items;
  assert.deepEqual(shared.conclusion, [selection]);
  assert.equal(shared.rule.state, 'off');
  assert.equal(shared.rule.description, selection);
  const text = await readFile(join(repo, shared.path), 'utf8');
  assert.doesNotMatch(text, /Only here|Private schedule|Other/);
  assert.equal(await readFile(file, 'utf8'), source.replace(selection, `[user.shared/${shared.path}]`));
  await post('me-share', { ...await target(), selection: 'Only here.', sharedPath: shared.path, confirmed: true });
  assert.equal(await readFile(join(repo, shared.path), 'utf8'), text);
  assert.doesNotMatch(await readFile(file, 'utf8'), /Only here/);
  assert.equal((await post('user-view')).count, 1);
});

test('a linked client sends only the selection or target; remote success cannot overwrite a concurrent local edit', async t => {
  const host = await device(t);
  const client = await device(t);
  const pair = { hostId: 'desktop', clientId: 'laptop' };
  const { route } = await host.post('work-link', { ...pair, projects: [{ id: 'pair', cwd: host.cwd }] });
  await client.post('work-link', { ...pair, route, projects: [{ id: 'pair', cwd: client.cwd }] });
  async function relay(expected, change) {
    const { packet } = await client.post('work-poll', { ...pair, projects: ['pair'] });
    assert.deepEqual(unseal(route, packet, 'request').operation, { op: 'user-promote', confirmed: true, ...expected });
    const result = await host.post('work-execute', { packet });
    if (change) await writeFile(client.file, 'concurrent edit');
    await client.post('work-reply', { grant: route.id, request: packet.id, packet: result.packet });
  }
  const input = { ...await client.target(), selection, confirmed: true };
  await Promise.all([assert.rejects(client.post('me-share', input), /409/), relay({ selection }, true)]);
  assert.equal(await readFile(client.file, 'utf8'), 'concurrent edit');
  assert.equal(existsSync(client.repo), false);
  const sharedPath = (await host.post('user-view')).topics[0].items[0].path;
  await Promise.all([client.post('me-share', { ...input, ...await client.target(0), sharedPath }), relay({ sharedPath })]);
  assert.equal((await host.post('user-view')).count, 1);
  assert.equal(await readFile(host.file, 'utf8'), source);
});

test('shared authority rejects a linked repository before writing anything', async t => {
  const { repo, home, post, target, file } = await device(t);
  const outside = join(home, 'not-memory');
  await mkdir(outside);
  await mkdir(join(repo, '..'), { recursive: true });
  await symlink(outside, repo, 'dir');
  await assert.rejects(post('me-share', { ...await target(), selection, confirmed: true }), /502/);
  assert.equal(await readFile(file, 'utf8'), source);
  assert.equal(existsSync(join(outside, '.git')), false);
});

test('two first promotions converge even when the initial commit outlasts a normal writer wait', async t => {
  const { home, repo, post, target, file, segno } = await device(t);
  // Only the initial empty commit stalls. Two independent CLI writers must
  // rendezvous on the store lock, even if .git exists but HEAD does not yet.
  const hooks = join(home, 'slow-init');
  await mkdir(hooks);
  await writeFile(join(home, '.gitconfig'), `[core]\n  hooksPath = "${hooks.replaceAll('\\', '/')}"\n`);
  await writeFile(join(hooks, 'pre-commit'), `#!/bin/sh
if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
  echo init >> .git/slow-init
  sleep 6
fi
`, { mode: 0o755 });
  const inputs = await Promise.all([target(0), target(1)]);
  const results = await Promise.allSettled(inputs.map(input => post('me-share', { ...input, selection, confirmed: true })));
  assert.equal((await readFile(join(repo, '.git', 'slow-init'), 'utf8')).trim(), 'init');
  assert.deepEqual(results.map(r => r.status === 'fulfilled' ? r.value : r.reason.message), [{ ok: true }, { ok: true }]);
  const view = await post('user-view');
  assert.equal(view.count, 1);
  const expected = source.replace(selection, `[user.shared/${view.topics[0].items[0].path}]`);
  for (const page of [file, join(segno, 'memory', 'user.md')]) assert.equal(await readFile(page, 'utf8'), expected);
});
