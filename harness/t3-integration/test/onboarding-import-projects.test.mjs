import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { registerProject, registeredProjectPaths } from '../src/onboarding/import-projects.mjs';

async function fixture(t, platform = 'darwin') {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'rubato-projects-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const folder = path.join(home, 'Project 한글');
  await mkdir(folder);
  const item = { kind: 'project', path: folder, name: 'Not a trusted title' };
  const env = platform === 'win32' ? { USERPROFILE: home, HOME: path.join(home, 'bash') } : { HOME: home };
  const bridge = path.join(home, '.rubato', 't3-local-bridge.json');
  await mkdir(path.dirname(bridge));
  await writeFile(bridge, JSON.stringify({ url: 'http://127.0.0.1:32118', token: 'fixture' }));
  const paths = [];
  const requests = [];
  const ctx = {
    platform, env,
    async fetch(url, init) {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.authorization, 'Bearer fixture');
      assert.equal(init.redirect, 'error');
      const body = JSON.parse(init.body);
      requests.push({ url, body });
      if (url === 'http://127.0.0.1:32118/rubato/peer/local_project_paths') {
        assert.deepEqual(body, {});
        return Response.json({ paths });
      }
      assert.equal(url, 'http://127.0.0.1:32118/rubato/peer/bootstrap_local_project');
      assert.deepEqual(body, { workspaceRoot: folder });
      const created = !paths.includes(body.workspaceRoot);
      if (created) paths.push(body.workspaceRoot);
      return Response.json({ created });
    },
  };
  return { home, bridge, item, ctx, requests, paths };
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: local-only registration preserves existing projects, files and aliases`, async t => {
    const { home, item, ctx, requests, paths } = await fixture(t, platform);
    const original = path.join(item.path, 'AGENTS.md');
    await writeFile(original, 'keep me');
    const alias = path.join(home, 'alias');
    await symlink(item.path, alias, 'junction');
    const earlier = path.join(home, 'existing');
    await mkdir(earlier);
    paths.push(earlier);
    assert.deepEqual(await registeredProjectPaths(ctx), [earlier]);
    assert.deepEqual(await registerProject({ ...item, path: alias }, ctx), { status: 'imported' });
    assert.deepEqual(await registerProject(item, ctx), { status: 'skipped', reason: 'registered' });
    assert.deepEqual(paths, [earlier, item.path]);
    paths[1] = alias;
    assert.deepEqual(await registeredProjectPaths(ctx), [earlier, item.path]);
    assert.equal((await registerProject(item, ctx)).status, 'skipped');
    assert.equal(requests.filter(r => r.body.workspaceRoot).length, 1);
    assert.deepEqual(await readdir(item.path), ['AGENTS.md']);
    assert.equal(await readFile(original, 'utf8'), 'keep me');
  });
}

test('Windows: case and separator differences do not trigger a second registration', async t => {
  const { ctx, item, paths, requests } = await fixture(t, 'win32');
  paths.push(item.path.toUpperCase().replaceAll('\\', '/'));
  assert.equal((await registerProject(item, ctx)).status, 'skipped');
  assert.equal(requests.length, 1);
});

test('concurrent imports count a single creation even with two stale listings', async t => {
  const { ctx, item, paths } = await fixture(t);
  const request = ctx.fetch;
  ctx.fetch = (url, init) => url.endsWith('/local_project_paths')
    ? Response.json({ paths: [] }) : request(url, init);
  const results = await Promise.all([registerProject(item, ctx), registerProject(item, ctx)]);
  assert.deepEqual(results.map(r => r.status).sort(), ['imported', 'skipped']);
  assert.deepEqual(paths, [item.path]);
});

test('invalid selections and deleted or non-directory paths never reach T3 or create folders', async t => {
  const { item, ctx, requests, bridge } = await fixture(t);
  await rm(item.path, { recursive: true });
  for (const input of [item, { ...item, path: '.' }, { ...item, kind: 'skill' }, { ...item, path: bridge }]) {
    await assert.rejects(registerProject(input, ctx), /folder/);
  }
  assert.deepEqual(requests, []);
  await assert.rejects(realpath(item.path), { code: 'ENOENT' });
});

test('offline scan still works; writes require a connected local desktop and complete listing', async t => {
  const { item, ctx, bridge, requests } = await fixture(t);
  await rm(bridge);
  assert.deepEqual(await registeredProjectPaths(ctx), []);
  await assert.rejects(registerProject(item, ctx), /Open or restart.*desktop/);
  await writeFile(bridge, JSON.stringify({ url: 'https://example.invalid', token: 'fixture' }));
  await assert.rejects(registerProject(item, ctx), /desktop/);
  assert.deepEqual(requests, []);
  await writeFile(bridge, JSON.stringify({ url: 'http://127.0.0.1:32118', token: 'fixture' }));
  ctx.fetch = () => Response.json({ paths: [null] });
  await assert.rejects(registerProject(item, ctx), /Invalid project list/);
  ctx.fetch = url => Response.json(url.endsWith('/local_project_paths') ? { paths: [] } : {});
  await assert.rejects(registerProject(item, ctx), /confirm/);
});
