import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { projectTransfer } from '../overlay/apps/server/src/RubatoProjectTransfer.ts';
import { runProjectTransfer } from '../overlay/apps/web/src/state/rubatoProjectTransferPlan.ts';

async function pair(t, missing = false) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rubato-transfer-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const make = environmentId => ({ environmentId, workspaceRoot: path.join(dir, environmentId, 'project') });
  const a = make('one'), b = make('two');
  const p = a.workspaceRoot, q = b.workspaceRoot;
  await fs.mkdir(p, { recursive: true });
  if (!missing) await fs.mkdir(q, { recursive: true });
  const rpc = async (location, action, body) => JSON.parse(JSON.stringify(await projectTransfer({
    environmentId: location.environmentId, stateDir: path.join(dir, 'state', location.environmentId),
    roots: missing && location === b ? [] : [location.workspaceRoot],
  }, action, JSON.parse(JSON.stringify(body)))));
  return { a, b, p, q, dir, rpc, sync: () => runProjectTransfer(a, b, 'sync', rpc),
    move: () => runProjectTransfer(a, b, 'move', rpc) };
}

test('first union, reverse invocation, independent modifications, removal and repeat', async t => {
  const { a, b, p, q, rpc, sync } = await pair(t);
  await fs.mkdir(`${p}/empty`);
  await fs.writeFile(`${p}/__proto__`, Buffer.of(0, 255, 31));
  await fs.writeFile(`${q}/constructor`, 'right');
  assert.equal((await sync()).files, 2);
  assert.deepEqual(await fs.readFile(`${q}/__proto__`), Buffer.of(0, 255, 31));
  assert.equal(await fs.readFile(`${p}/constructor`, 'utf8'), 'right');
  await fs.writeFile(`${q}/__proto__`, 'changed');
  await fs.writeFile(`${p}/constructor`, 'edited');
  await fs.rmdir(`${q}/empty`);
  await runProjectTransfer(b, a, 'sync', rpc);
  assert.equal(await fs.readFile(`${p}/__proto__`, 'utf8'), 'changed');
  assert.equal(await fs.readFile(`${q}/constructor`, 'utf8'), 'edited');
  await assert.rejects(fs.stat(`${p}/empty`), { code: 'ENOENT' });
  await fs.unlink(`${q}/constructor`);
  assert.equal((await sync()).files, 1);
  assert.equal((await sync()).files, 1);
});

test('a routine check of unchanged Git sources only scans each device once', async t => {
  const { a, b, p, q, dir, rpc, sync } = await pair(t);
  initRepo(p, dir); initRepo(q, dir);
  await fs.writeFile(`${p}/.gitignore`, '*.log\n');
  await fs.writeFile(`${p}/main.ts`, 'source');
  await sync();
  await fs.writeFile(`${q}/local.log`, 'local');
  const calls = [];
  const result = await runProjectTransfer(a, b, 'sync', async (loc, action, body) => {
    calls.push([loc.environmentId, action]);
    return rpc(loc, action, body);
  });
  assert.deepEqual(calls, [[a.environmentId, 'scan'], [b.environmentId, 'scan']]);
  assert.equal(result.files, 2);
});

test('first divergence, concurrent edits and edit/delete stop before unrelated writes', async t => {
  const { p, q, sync } = await pair(t);
  await fs.writeFile(`${p}/x`, '1');
  await fs.writeFile(`${q}/x`, '2');
  await assert.rejects(sync(), /conflict: x/);
  await fs.writeFile(`${q}/x`, '1');
  await sync();
  await fs.writeFile(`${p}/new`, 'new');
  await fs.writeFile(`${p}/x`, '3');
  await fs.writeFile(`${q}/x`, '4');
  await assert.rejects(sync(), /conflict: x/);
  await fs.unlink(`${q}/x`);
  await assert.rejects(sync(), /conflict: x/);
  assert.deepEqual(await fs.readdir(q), []);
  assert.equal(await fs.readFile(`${p}/x`, 'utf8'), '3');
});

test('move seeds a missing target with a functional dirty Git checkout and retains source', async t => {
  const { p, q, move, dir } = await pair(t, true);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: {
    PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull,
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  } });
  git(p, 'init', '-q', '-b', 'main');
  await fs.writeFile(`${p}/tracked`, 'committed');
  git(p, 'add', 'tracked'); git(p, 'commit', '-qm', 'seed');
  await fs.writeFile(`${p}/tracked`, 'staged'); git(p, 'add', 'tracked');
  await fs.writeFile(`${p}/tracked`, 'dirty');
  await fs.writeFile(`${p}/new`, 'new', { mode: 0o700 });
  await move();
  assert.equal(git(p, 'rev-parse', 'HEAD'), git(q, 'rev-parse', 'HEAD'));
  assert.equal(git(p, 'status', '--porcelain'), git(q, 'status', '--porcelain'));
  assert.equal(await fs.readFile(`${p}/tracked`, 'utf8'), 'dirty');
  assert.equal(await fs.readFile(`${q}/tracked`, 'utf8'), 'dirty');
  if (process.platform !== 'win32') assert.ok((await fs.stat(`${q}/new`)).mode & 0o100);
  await move();
  await fs.writeFile(`${q}/new`, 'local');
  await assert.rejects(move(), /conflict/);
  assert.equal(await fs.readFile(`${q}/new`, 'utf8'), 'local');
});

test('stale snapshots, verification failures and offline peers never report success', async t => {
  const { a, b, p, q, rpc } = await pair(t);
  await fs.writeFile(`${p}/x`, 'local');
  await assert.rejects(runProjectTransfer(a, b, 'sync', async (loc, action, body) => {
    if (loc === b) throw new Error('offline');
    return rpc(loc, action, body);
  }), /offline/);
  await assert.rejects(runProjectTransfer(a, b, 'sync', async (loc, action, body) => {
    if (action === 'apply') await fs.writeFile(`${q}/x`, 'racing');
    return rpc(loc, action, body);
  }), /changed/);
  assert.equal(await fs.readFile(`${q}/x`, 'utf8'), 'racing');
  await fs.unlink(`${q}/x`);
  await assert.rejects(runProjectTransfer(a, b, 'sync', async (loc, action, body) => {
    assert.notEqual(action, 'checkpoint');
    const response = await rpc(loc, action, body);
    if (action === 'verify') response.files = {};
    return response;
  }), /verification failed/);
});

test('missing sync, unregistered non-empty move, links and unsafe paths fail closed', async t => {
  const { p, q, move, sync, dir } = await pair(t, true);
  await assert.rejects(sync(), /missing/);
  await fs.mkdir(q, { recursive: true });
  await fs.writeFile(`${q}/extra`, 'not ours');
  await assert.rejects(move(), /not empty/);
  await fs.unlink(`${q}/extra`);
  await fs.symlink(dir, `${p}/link`, 'junction');
  await assert.rejects(move(), /Unsupported file/);
  await fs.unlink(`${p}/link`);
  await fs.writeFile(`${p}/NUL.txt`, 'unsafe');
  await assert.rejects(move(), /Unsafe project path/);
  assert.deepEqual(await fs.readdir(q), []);
});

test('replacing a linked folder with an empty folder cannot erase its peer', async t => {
  const { p, q, sync } = await pair(t);
  await fs.writeFile(`${p}/keep`, 'content');
  await sync();
  await fs.rename(q, `${q}-old`);
  await fs.mkdir(q);
  await assert.rejects(sync(), /folder was replaced/);
  assert.equal(await fs.readFile(`${p}/keep`, 'utf8'), 'content');
});

test('unsafe transfer packets and sensitive paths never write outside the target', async t => {
  const { a, b, p, q, rpc, sync } = await pair(t);
  await fs.writeFile(`${p}/x`, 'content');
  await assert.rejects(runProjectTransfer(a, b, 'sync', (location, action, body) => {
    if (action === 'apply') body.data['../escape'] = 'f:YWJj';
    return rpc(location, action, body);
  }), /Unsafe project path/);
  assert.deepEqual(await fs.readdir(q), []);
  await assert.rejects(fs.stat(`${q}/../escape`), { code: 'ENOENT' });
  await fs.writeFile(`${p}/.env`, 'fixture');
  for (const name of ['.env', 'node_modules/x', '.npmrc']) {
    await assert.rejects(runProjectTransfer(a, b, 'sync', (location, action, body) => {
      if (action === 'apply') body.data[name] = 'f:YWJj';
      return rpc(location, action, body);
    }), /Unsafe project path/);
  }
  await sync();
  assert.deepEqual(await fs.readdir(q), ['x']);
});

test('a dropped checkpoint is repairable only while both live copies still agree', async t => {
  const { a, b, p, q, rpc, sync } = await pair(t);
  await fs.writeFile(`${p}/document`, 'v1');
  const interrupt = () => runProjectTransfer(a, b, 'sync', (location, action, body) => {
    if (location === b && action === 'checkpoint') throw new Error('dropped');
    return rpc(location, action, body);
  });
  await assert.rejects(interrupt(), /dropped/);
  assert.equal(await fs.readFile(`${q}/document`, 'utf8'), 'v1');
  await sync();
  await fs.writeFile(`${q}/document`, 'v2');
  await assert.rejects(interrupt(), /dropped/);
  await fs.writeFile(`${p}/document`, 'new local edit');
  await assert.rejects(sync(), /history conflict/);
  assert.equal(await fs.readFile(`${q}/document`, 'utf8'), 'v2');
});

test('existing Git repositories keep their own index; divergent HEAD stops file changes', async t => {
  const { p, q, sync } = await pair(t);
  for (const root of [p, q]) {
    await fs.mkdir(`${root}/.git`);
    await fs.writeFile(`${root}/.git/HEAD`, 'ref: refs/heads/main\n');
    await fs.writeFile(`${root}/.git/index`, root);
  }
  await fs.writeFile(`${p}/x`, 'v1');
  await sync();
  assert.equal(await fs.readFile(`${q}/.git/index`, 'utf8'), q);
  await fs.writeFile(`${p}/x`, 'v2');
  await fs.writeFile(`${q}/.git/HEAD`, 'ref: refs/heads/other\n');
  await assert.rejects(sync(), /HEAD differs/);
  assert.equal(await fs.readFile(`${q}/x`, 'utf8'), 'v1');
});

test('a symlinked parent of a missing move destination never receives files', async t => {
  const { p, q, move, dir } = await pair(t, true);
  await fs.writeFile(`${p}/file`, 'data');
  await fs.symlink(dir, path.dirname(q), 'junction');
  await assert.rejects(move(), /Unsafe project directory/);
  await assert.rejects(fs.stat(`${dir}/project`), { code: 'ENOENT' });
});

test('a project over the transfer limit stops before the other side changes', async t => {
  const { p, q, sync } = await pair(t);
  await fs.writeFile(`${p}/large`, '');
  await fs.truncate(`${p}/large`, 128 * 1024 * 1024);
  await assert.rejects(sync(), /exceeds/);
  assert.deepEqual(await fs.readdir(q), []);
});

function initRepo(root, home) {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, env: {
    PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull,
  } });
}

test('portable Git move: prune tools, ignored links, large files, and secrets; honor nested negation', async t => {
  const { a, b, p, q, dir, rpc } = await pair(t, true);
  initRepo(p, dir);
  await fs.writeFile(`${p}/.gitignore`, 'private/\nlogs/\n*.local\n*.log\n');
  await fs.mkdir(`${p}/src`);
  await fs.writeFile(`${p}/src/.gitignore`, '!public.log\n');
  const privateText = 'this fixture is local only';
  for (const filename of ['.env', 'src/.env.local', '.npmrc', 'src/.pypirc', 'sample.local', 'src/private.log'])
    await fs.writeFile(`${p}/${filename}`, privateText);
  for (const folder of ['node_modules', '.venv', 'build', 'src/dist', '.cache', 'src/__pycache__', 'logs']) {
    await fs.mkdir(`${p}/${folder}`);
    await fs.writeFile(`${p}/${folder}/too-large`, '');
    await fs.truncate(`${p}/${folder}/too-large`, 128 * 1024 * 1024);
  }
  await fs.symlink(dir, `${p}/private`, 'junction');
  await fs.symlink(dir, `${p}/other.local`, 'junction');
  await fs.writeFile(`${p}/.env.example`, 'example');
  await fs.writeFile(`${p}/src/public.log`, 'public');
  await fs.writeFile(`${p}/src/source.ts`, 'code');
  const result = await runProjectTransfer(a, b, 'move', async (...args) => {
    const reply = await rpc(...args);
    if (args[1] === 'read') assert.ok(!JSON.stringify(reply).includes(Buffer.from(privateText).toString('base64')));
    return reply;
  });
  assert.equal(result.verified, true);
  assert.deepEqual((await fs.readdir(q)).sort(), ['.env.example', '.git', '.gitignore', 'src']);
  assert.deepEqual((await fs.readdir(`${q}/src`)).sort(), ['.gitignore', 'public.log', 'source.ts']);
  assert.equal(await fs.readFile(`${p}/.env`, 'utf8'), privateText);
  assert.ok((await fs.lstat(`${p}/private`)).isSymbolicLink());
});

test('different Git info/exclude rules protect both copies and absent peer paths before reading bytes', async t => {
  const { a, b, p, q, dir, rpc } = await pair(t);
  initRepo(p, dir); initRepo(q, dir);
  await fs.writeFile(`${p}/.git/info/exclude`, 'one-*\n');
  await fs.writeFile(`${q}/.git/info/exclude`, 'two-*\n');
  for (const root of [p, q]) {
    await fs.writeFile(`${root}/one-local`, root);
    await fs.writeFile(`${root}/two-local`, root);
  }
  await fs.writeFile(`${p}/two-not-on-peer`, 'left');
  await fs.writeFile(`${q}/one-not-on-peer`, 'right');
  await fs.writeFile(`${p}/code`, 'v1');
  await fs.writeFile(`${q}/doc`, 'v1');
  for (const [left, right] of [[a,b], [b,a]]) {
    await runProjectTransfer(left, right, 'sync', async (location, action, body) => {
      if (action === 'read') assert.ok(body.names.every(name => !/^(one|two)-/.test(name)));
      if (action === 'apply') assert.ok(Object.keys(body.data).every(name => !/^(one|two)-/.test(name)));
      return rpc(location, action, body);
    });
  }
  for (const root of [p, q]) {
    assert.equal(await fs.readFile(`${root}/one-local`, 'utf8'), root);
    assert.equal(await fs.readFile(`${root}/two-local`, 'utf8'), root);
    assert.equal(await fs.readFile(`${root}/code`, 'utf8'), 'v1');
    assert.equal(await fs.readFile(`${root}/doc`, 'utf8'), 'v1');
  }
  await assert.rejects(fs.stat(`${p}/one-not-on-peer`), { code: 'ENOENT' });
  await assert.rejects(fs.stat(`${q}/two-not-on-peer`), { code: 'ENOENT' });
});

test('new ignore is not a deletion, even when only one device has the new rule', async t => {
  const { p, q, dir, sync } = await pair(t);
  initRepo(p, dir); initRepo(q, dir);
  await fs.writeFile(`${p}/local`, 'v1');
  await fs.writeFile(`${p}/second`, 'v1');
  await sync();
  await fs.writeFile(`${p}/.git/info/exclude`, 'local\n');
  await fs.writeFile(`${p}/local`, 'private');
  await fs.writeFile(`${q}/.gitignore`, 'second\n');
  await fs.writeFile(`${q}/second`, 'private');
  await fs.writeFile(`${p}/other`, 'still syncs');
  await sync(); await sync();
  assert.equal(await fs.readFile(`${p}/local`, 'utf8'), 'private');
  assert.equal(await fs.readFile(`${q}/local`, 'utf8'), 'v1');
  assert.equal(await fs.readFile(`${q}/second`, 'utf8'), 'private');
  assert.equal(await fs.readFile(`${p}/second`, 'utf8'), 'v1');
  assert.equal(await fs.readFile(`${q}/other`, 'utf8'), 'still syncs');
});

test('the server refuses an apply packet that smuggles a Git-ignored path', async t => {
  const { a, b, p, q, dir, rpc } = await pair(t);
  initRepo(p, dir); initRepo(q, dir);
  await fs.writeFile(`${q}/.git/info/exclude`, 'private\n');
  await fs.writeFile(`${p}/code`, 'v1');
  await assert.rejects(runProjectTransfer(a, b, 'sync', (loc, action, body) => {
    if (action === 'apply') {
      body.desired.private = body.desired.code;
      body.data.private = body.data.code;
    }
    return rpc(loc, action, body);
  }), /Git-ignored/);
  assert.deepEqual(await fs.readdir(q), ['.git']);
});

test('removing the last source file leaves ignored siblings and their parent intact', async t => {
  const { p, q, sync } = await pair(t);
  await fs.mkdir(`${p}/src`);
  await fs.writeFile(`${p}/src/code`, 'code');
  await sync();
  await fs.writeFile(`${q}/src/.env`, 'private');
  await fs.rm(`${p}/src`, { recursive: true });
  await sync(); await sync();
  assert.deepEqual(await fs.readdir(p), []);
  assert.deepEqual(await fs.readdir(`${q}/src`), ['.env']);
  assert.equal(await fs.readFile(`${q}/src/.env`, 'utf8'), 'private');
});

test('a remote change to ignore rules cannot unhide local data on the next retry', async t => {
  const { p, q, sync } = await pair(t);
  await fs.writeFile(`${p}/.gitignore`, 'secret\n');
  await sync();
  await fs.writeFile(`${q}/secret`, 'private');
  await fs.unlink(`${p}/.gitignore`);
  await assert.rejects(sync(), /expose local files/);
  assert.equal(await fs.readFile(`${q}/.gitignore`, 'utf8'), 'secret\n');
  assert.equal(await fs.readFile(`${q}/secret`, 'utf8'), 'private');
  assert.deepEqual(await fs.readdir(p), []);
});

test('after both sides unignore a path, stale history cannot propagate a local-only deletion', async t => {
  const { p, q, dir, sync } = await pair(t);
  initRepo(p, dir); initRepo(q, dir);
  await fs.writeFile(`${p}/note`, 'keep');
  await sync();
  for (const root of [p, q]) await fs.writeFile(`${root}/.git/info/exclude`, 'note\n');
  await fs.unlink(`${p}/note`);
  await sync();
  for (const root of [p, q]) await fs.writeFile(`${root}/.git/info/exclude`, '');
  await sync();
  assert.equal(await fs.readFile(`${q}/note`, 'utf8'), 'keep');
  assert.equal(await fs.readFile(`${p}/note`, 'utf8'), 'keep');
});
