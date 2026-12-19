// The Memory tab's server half against the real `rubato dream` CLI, on a throwaway
// HOME: a store with dreams that landed, failed or were skipped, plus the file,
// config and self-store writes the tab makes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ADOPT_SUBJECT, USER_STORE, createMemoryService, handleMemoryRequest } from '../src/memory/service.mjs';
import { DEFAULT_TITLE_CANDIDATES } from '../../pi-runtime/features/session-title/session-title.mjs';
import { control } from '../../scripts/control/index.mjs';
import { dictationTermsPath } from '../src/voice/vocabulary.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
const bunAvailable = (() => { try { execFileSync('bun', ['--version']); return true; } catch { return false; } })();

const CONFIG = `{
  // 사용자 주석은 남아야 한다
  "memory": {
    "dream": {
      "models": [{ "model": "b-ai/deepseek-v4.1-flash", "reasoning": "medium" }, "xai/grok-4.7"], // 꼬리 주석
      "stores": { "scratch": { "enabled": true } }
    }
  },
  "_migrations": ["2026-08-reasoning-unification"]
}
`;

function jsoncModels(text) {
  // The fixture's comments must survive; strip them only to read the value back.
  const stripped = text.replace(/\/\/[^\n]*/g, '');
  return JSON.parse(stripped).memory.dream.models;
}

// Tests never reach this machine's real search index: msearch is a path that does not exist
// unless a test hands in its own.
async function fixture(t, { msearch = '/nonexistent/msearch', env = {} } = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-memory-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, '.rubato'), { recursive: true });
  await writeFile(path.join(home, '.rubato', 'rubato.jsonc'), CONFIG);
  const store = path.join(home, '.rubato', 'memory', 'agents', 'scratch');
  const repo = path.join(store, 'repo');
  await mkdir(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  await writeFile(path.join(repo, 'notes.md'), 'first\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const service = createMemoryService({ env: { ...process.env, ...env, HOME: home, RUBATO_MEMORY_HOME: '' }, msearch });
  return { home, store, repo, service };
}

// What the runner leaves for a dream that landed: its branch merged into main, then deleted, and a run record.
async function landedDream({ store, repo }, runId, line, report = `## 요약\n\n${line}\n`, extra = {}) {
  const base = git(repo, 'rev-parse', 'HEAD');
  const branch = `dream/${runId}`;
  git(repo, 'branch', branch, base);
  const work = path.join(store, 'runtime', 'worktrees', runId);
  git(repo, 'worktree', 'add', '-q', work, branch);
  await writeFile(path.join(work, 'notes.md'), `${await readFile(path.join(work, 'notes.md'), 'utf8')}${line}\n`);
  git(work, 'commit', '-q', '-am', `dream: ${line}`);
  const commit = git(work, 'rev-parse', 'HEAD');
  git(repo, 'worktree', 'remove', '--force', work);
  git(repo, 'merge', '-q', '--no-ff', '-m', `merge(dream): ${runId}`, branch);
  git(repo, 'update-ref', '-d', `refs/heads/${branch}`);
  await writeRun(store, runId, {
    startedAt: '2026-09-26T01:00:00.000Z', finishedAt: '2026-09-26T01:10:00.000Z',
    status: 'merged', commits: [commit], baseRevision: base, ...extra,
  });
  const dir = path.join(store, 'runtime', 'dream', 'runs', runId);
  await writeFile(path.join(dir, 'out', 'report.md'), report);
  await writeFile(path.join(dir, 'out', 'user-candidates.md'), '# user-candidates\n\n- 한국어 반말을 좋아한다\n- base 에 바로 푸시한다\n');
  return { base, commit };
}

async function writeRun(store, runId, fields) {
  const dir = path.join(store, 'runtime', 'dream', 'runs', runId);
  await mkdir(path.join(dir, 'out'), { recursive: true });
  await writeFile(path.join(dir, 'run.json'), JSON.stringify({
    runId, store: 'scratch', model: 'b-ai/deepseek-v4.1-flash', sessions: [{ id: 's1', cwd: '/tmp', messages: 3 }], commits: [], ...fields,
  }));
}

test('recent Dream control distinguishes failure, no change and publication without returning private evidence', async t => {
  const { store, service, home } = await fixture(t);
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH };
  const query = { action: 'show', domain: 'memory', input: { view: 'recent' } };
  const request = async (route, { method, body }) => {
    const response = await handleMemoryRequest(service, new Request(`http://localhost${route}`, { method, body: JSON.stringify(body) }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const before = await control(query, { env });
  assert.ok(before.choices.view.includes('recent'));
  assert.deepEqual(before.values.stores.map(s => s.runs), [[], []]);
  const user = path.join(path.dirname(store), USER_STORE);
  const repo = path.join(user, 'repo');
  const terms = dictationTermsPath(env);
  await mkdir(path.dirname(terms), { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  const baseRevision = git(repo, 'rev-parse', 'HEAD');
  await writeFile(terms, 'private-canary\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'private-canary');
  const revision = git(repo, 'rev-parse', 'HEAD');
  const record = { store: USER_STORE, status: 'merged', baseRevision, commits: [revision],
    attempts: [{ ok: false, error: 'private-canary' }, { ok: true, model: 'private-canary' }] };
  await writeRun(user, 'user-dream-a', { ...record, startedAt: '2026-09-25', baseRevision: revision });
  await writeRun(user, 'user-dream-b', { ...record, startedAt: '2026-09-26' });
  await writeRun(user, 'user-dream-c', { ...record, startedAt: '2026-09-27', status: 'failed', reason: 'private-canary' });
  for (const [i, status] of ['trial', 'merged', 'noop', 'failed'].entries()) {
    await writeRun(store, `dream-${i}`, { startedAt: `2026-09-2${i}`, status,
      reason: status === 'failed' ? 'every model in the ladder failed; see child-*.log' : 'private-canary' });
  }
  await writeRun(store, 'tidy', { startedAt: '2026-09-28', status: 'merged', kind: 'tidy' });
  const response = await control(query, { env, request });
  assert.deepEqual(response, await control(query, { env }));
  const [person, project] = response.values.stores;
  assert.equal(person.store, USER_STORE);
  assert.deepEqual(person.runs.map(r => r.dictationVocabularyChanged), [null, true, false]);
  assert.equal(person.runs[1].failedAttempts, 1);
  assert.equal(person.runs[1].landed, true);
  assert.deepEqual(project.runs.map(r => r.status), ['failed', 'noop', 'merged']);
  assert.equal(project.runs[0].reason, 'models-failed');
  assert.equal(project.runs[0].landed, false);
  assert.doesNotMatch(JSON.stringify(response), /private-canary|\/tmp|\.log|report\.md/);
  const only = await control({ ...query, input: { view: 'recent', store: USER_STORE } }, { env, request });
  assert.deepEqual(only.values.stores, [person]);
  await assert.rejects(service.handle('recent', { store: '../scratch' }), /visible memory store/);

  // A linked machine may have local records from before it joined. They are
  // not evidence about the shared user or the linked project on the host.
  const sharing = path.join(home, '.rubato', 'memory', 'sharing');
  await mkdir(sharing, { recursive: true });
  await writeFile(path.join(sharing, 'authority.json'), JSON.stringify({ version: 1, mode: 'client',
    grants: [{ id: 'a'.repeat(36), key: 'b'.repeat(64), projects: [{ cwd: home, store: 'example', localStore: 'scratch' }] }] }));
  assert.deepEqual(await service.handle('recent', { store: USER_STORE }), { userHistory: 'on-memory-host', stores: [] });
  const linked = await service.handle('recent');
  assert.deepEqual(linked.stores, [{ store: 'shared.example', running: false, runs: [] }]);
  const sharedProject = path.join(home, '.rubato', 'memory', 'shared-dream', 'agents', 'shared.example');
  await writeRun(sharedProject, 'dream-shared', { store: 'shared.example', status: 'queued' });
  const selected = await service.handle('recent', { store: 'shared.example' });
  assert.deepEqual(selected, await service.handle('recent'));
  assert.equal(selected.stores[0].runs[0].status, 'queued');
  await assert.rejects(service.handle('recent', { store: 'scratch' }), /visible memory store/);
});

test('status, runs and diffs go through the real dream CLI', { skip: !bunAvailable && 'bun is not installed' }, async (t) => {
  const f = await fixture(t);
  await landedDream(f, 'dream-a', 'second', undefined, {
    attempts: [{ model: 'b-ai/deepseek-v4.1-flash', ok: false, error: 'credit insufficient' }, { model: 'xai/grok-4.7', ok: true }],
  });

  const status = await f.service.handle('status', {});
  assert.deepEqual(status.models, [
    { model: 'b-ai/deepseek-v4.1-flash', reasoning: 'medium' },
    { model: 'xai/grok-4.7', reasoning: null },
  ]);
  assert.equal('publish' in status, false);
  const scratch = status.stores.find((entry) => entry.store === 'scratch');
  assert.equal(scratch.enabled, true);
  assert.equal(scratch.running, null);

  const listed = await f.service.handle('runs', { store: 'scratch' });
  assert.deepEqual(listed.runs.map((run) => [run.runId, run.status, run.landed, run.sessions]), [['dream-a', 'merged', true, 1]]);
  assert.deepEqual(listed.runs[0].attempts, [{ model: 'b-ai/deepseek-v4.1-flash', ok: false, error: 'credit insufficient' }, { model: 'xai/grok-4.7', ok: true }]);

  const detail = await f.service.handle('run', { store: 'scratch', runId: 'dream-a' });
  assert.match(detail.report, /second/);
  assert.match(detail.changes[0].diff, /^\+second$/m, 'a landed run still shows what it changed');
  assert.match(detail.sources.report, /dream-a\/out\/report\.md$/);
  assert.match(detail.sources.range.head, /^[0-9a-f]{40}$/);
  assert.equal((await f.service.handle('stores', {})).stores.find((s) => s.store === 'scratch').repo, f.repo);

  for (const action of ['review', 'revert', 'ack']) await assert.rejects(f.service.handle(action, { store: 'scratch' }), /Unknown memory action/);
  await assert.rejects(f.service.handle('runs', { store: '../scratch' }), /not valid/);
  await assert.rejects(f.service.handle('run', { store: 'scratch', runId: '../../x' }), /not valid/);
  await assert.rejects(f.service.handle('runs', { store: 'ghost' }), /No memory store/);
});

test('a run reads as one card per changed file, and the store says how its last dream went', { skip: !bunAvailable && 'bun is not installed' }, async (t) => {
  const f = await fixture(t);
  const report = [
    '## 요약', '노트 한 줄을 더했다.',
    '## 바꾼 것', '- `notes.md`: rewritten — 두 번째 줄이 빠져 있었다',
    '## 푼 모순', '- `notes.md` vs `other.md`: kept notes.md, because 최신',
    '## 남긴 것', '- 상태 서술: git 이 이미 안다', '',
  ].join('\n');
  await landedDream(f, 'dream-a', 'second', report);
  // Read as the page gets it: through JSON, where an absent reason is no key at all.
  const lastRun = async () => JSON.parse(JSON.stringify((await f.service.handle('stores', {})).stores.find((s) => s.store === 'scratch').lastRun));

  const detail = await f.service.handle('run', { store: 'scratch', runId: 'dream-a' });
  assert.equal(detail.summary, '노트 한 줄을 더했다.');
  assert.deepEqual(detail.changes.map(({ diff, ...card }) => card), [{
    path: 'notes.md', change: 'modified', description: null, added: 1, removed: 0,
    notes: [{ kind: 'why', text: '두 번째 줄이 빠져 있었다' }, { kind: 'conflict', text: 'kept notes.md, because 최신' }],
  }]);
  assert.deepEqual(await lastRun(), {
    runId: 'dream-a', status: 'merged', startedAt: '2026-09-26T01:00:00.000Z', finishedAt: '2026-09-26T01:10:00.000Z', attempts: [], landed: true,
    // What it read and what it changed, for the Dream view.
    sessions: 1, model: 'b-ai/deepseek-v4.1-flash', changed: 1,
  });

  // A newer run that failed is the news; a skipped or trial run says nothing about the store.
  await writeRun(f.store, 'dream-b', { startedAt: '2026-09-27T01:00:00.000Z', status: 'failed', reason: 'merge failed: conflict' });
  await writeRun(f.store, 'dream-c', { startedAt: '2026-09-28T01:00:00.000Z', status: 'busy' });
  await writeRun(f.store, 'dream-d', { startedAt: '2026-09-29T01:00:00.000Z', status: 'trial' });
  assert.deepEqual(await lastRun(), {
    runId: 'dream-b', status: 'failed', startedAt: '2026-09-27T01:00:00.000Z', reason: 'merge failed: conflict', attempts: [], landed: false,
    sessions: 1, model: 'b-ai/deepseek-v4.1-flash', changed: 0,
  });

  // A dream an earlier version held for approval and that was never approved did not land.
  await writeRun(f.store, 'dream-e', { startedAt: '2026-09-30T01:00:00.000Z', status: 'pending' });
  assert.equal((await lastRun()).landed, false);
});

test('an English report fills the same cards as a Korean one', { skip: !bunAvailable && 'bun is not installed' }, async (t) => {
  const f = await fixture(t);
  const report = [
    '## Summary', 'Added one line to the notes.',
    '## Changed', '- `notes.md`: rewritten — the second line was missing',
    '## Fixed against the code', '- `notes.md`: old path → new path',
    '## Left out', '- status talk: git already knows', '',
  ].join('\n');
  await landedDream(f, 'dream-en', 'second', report);
  const detail = await f.service.handle('run', { store: 'scratch', runId: 'dream-en' });
  assert.equal(detail.summary, 'Added one line to the notes.');
  assert.deepEqual(detail.changes[0].notes, [
    { kind: 'why', text: 'the second line was missing' },
    { kind: 'code', text: 'old path → new path' },
  ]);
});

test('run now is detached and its result is read back', { skip: !bunAvailable && 'bun is not installed' }, async (t) => {
  const f = await fixture(t);
  // This HOME has no auth and the run has no sessions: the CLI ends on its own quickly.
  const started = await f.service.handle('dream', { store: 'scratch' });
  assert.equal(typeof started.startedAt, 'string');
  await assert.rejects(f.service.handle('dream', { store: 'scratch' }), /already running/);
  let last;
  for (let i = 0; i < 120; i += 1) {
    const entry = (await f.service.handle('status', {})).stores.find((s) => s.store === 'scratch');
    if (entry.running === null && entry.lastGuiRun) { last = entry.lastGuiRun; break; }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.ok(last, 'the run finished and left a result');
  assert.ok(['failed', 'noop', 'busy', 'merged'].includes(last.status), JSON.stringify(last));
});

test('settings writes keep the user file and commit the self store', async (t) => {
  // Only connected providers contribute to the built-in title ladder.
  const f = await fixture(t, { env: { OPENGATEWAY_API_KEY: 'fixture' } });
  const configFile = path.join(f.home, '.rubato', 'rubato.jsonc');
  await f.service.handle('config', { models: [{ model: 'xai/grok-4.7', reasoning: 'high' }, { model: 'anthropic/claude-haiku-5-5' }] });
  await f.service.handle('config', { store: 'scratch', enabled: false });
  const text = await readFile(configFile, 'utf8');
  assert.match(text, /\/\/ 사용자 주석은 남아야 한다/);
  assert.match(text, /\/\/ 꼬리 주석/);
  assert.deepEqual(jsoncModels(text), [{ model: 'xai/grok-4.7', reasoning: 'high' }, { model: 'anthropic/claude-haiku-5-5' }]);
  assert.match(text, /"scratch": \{ "enabled": false \}|"scratch": \{\s*"enabled": false\s*\}/);
  assert.match(text, /"_migrations": \["2026-08-reasoning-unification"\]/);
  await assert.rejects(f.service.handle('config', { publish: 'review' }), /Nothing to change/);
  await assert.rejects(f.service.handle('config', { models: [] }), /1 to 8 models/);
  await assert.rejects(f.service.handle('config', { models: [{ model: 'grok' }] }), /not valid/);
  await assert.rejects(f.service.handle('config', { models: [{ model: 'opengateway/deepseek/' }] }), /not valid/);
  await f.service.handle('config', { models: [{ model: 'opengateway/deepseek/deepseek-v4.1-flash-ultrafast' }] });
  assert.deepEqual(jsoncModels(await readFile(configFile, 'utf8')), [{ model: 'opengateway/deepseek/deepseek-v4.1-flash-ultrafast' }]);
  await assert.rejects(f.service.handle('config', { models: [{ model: 'xai/grok-4.7' }, { model: 'xai/grok-4.7' }] }), /twice/);
  // The title ladder shares the writer: built-in until set, the user's after, built-in again on null.
  const builtIn = await f.service.handle('title-models', {});
  assert.equal(builtIn.custom, false);
  const gateway = DEFAULT_TITLE_CANDIDATES.find(({ provider }) => provider === 'opengateway');
  assert.deepEqual(builtIn.models[0], { model: `opengateway/${gateway.id}`, reasoning: gateway.reasoning ?? null });
  await f.service.handle('config', { titleModels: [{ model: 'anthropic/claude-haiku-5-5', reasoning: 'off' }, { model: 'xai/grok-4.7' }] });
  assert.deepEqual(await f.service.handle('title-models', {}), {
    models: [{ model: 'anthropic/claude-haiku-5-5', reasoning: 'off' }, { model: 'xai/grok-4.7', reasoning: null }],
    custom: true,
    language: null,
  });
  assert.match(await readFile(configFile, 'utf8'), /\/\/ 사용자 주석은 남아야 한다/);
  // The language the small models write in shares the writer: null until set, validated, null again on null.
  await f.service.handle('config', { language: 'ko' });
  assert.equal((await f.service.handle('title-models', {})).language, 'ko');
  assert.match(await readFile(configFile, 'utf8'), /"language": "ko"/);
  await assert.rejects(f.service.handle('config', { language: 'not a language!!' }), /Language must be/);
  await f.service.handle('config', { language: null });
  assert.equal((await f.service.handle('title-models', {})).language, null);
  await assert.rejects(f.service.handle('config', { titleModels: [] }), /Titles and summaries needs 1 to 8 models/);
  await f.service.handle('config', { titleModels: null });
  assert.deepEqual(await f.service.handle('title-models', {}), builtIn);
  await assert.rejects(f.service.handle('config', { models: [{ model: 'xai/grok-4.7', reasoning: 'huge' }] }), /Reasoning/);
  await assert.rejects(f.service.handle('config', { store: 'ghost', enabled: true }), /No memory store/);

  const selfRepo = path.join(f.home, '.rubato', 'memory', 'self', 'repo');
  assert.deepEqual(await f.service.handle('self', {}), { soul: '', repo: false });
  const saved = await f.service.handle('self-save', { file: 'soul.md', content: '말투: 반말' });
  assert.match(saved.commit, /^[0-9a-f]{40}$/);
  assert.equal(await readFile(path.join(selfRepo, 'soul.md'), 'utf8'), '말투: 반말\n');
  assert.match(git(selfRepo, 'log', '-1', '--format=%s'), /^soul\.md: edit in settings \(\+\d+ -\d+\)$/);
  assert.equal((await f.service.handle('self-save', { file: 'soul.md', content: '말투: 반말\n' })).commit, null, 'no change, no commit');
  await f.service.handle('self-save', { content: '말투: 반말, 짧게\n', summary: '말투 정리' });
  assert.equal(git(selfRepo, 'log', '-1', '--format=%s'), 'soul.md: 말투 정리');
  // Facts about the user are asked for, not typed into a file that rides every prompt.
  await assert.rejects(f.service.handle('self-save', { file: 'user.md', content: '- 첫 줄' }), /Only soul\.md/);
  await assert.rejects(f.service.handle('self-save', { file: '../x.md', content: '' }), /Only soul\.md/);
  for (const gone of ['suggestions', 'add-suggestions', 'dismiss-suggestions'])
    await assert.rejects(f.service.handle(gone, { lines: ['x'] }), /Unknown memory action/);
});

// Stands in for `rubato`: `memory ask` waits until the test has observed the working state;
// everything else is the real launcher, so `memory view` reads what that fixture left.
async function askingRubato(home, { fail = false } = {}) {
  const script = path.join(home, 'fake-rubato.sh');
  const launcher = new URL('../../scripts/rubato-pi.sh', import.meta.url).pathname;
  await writeFile(script, `#!/bin/sh
if [ "$1" = memory ] && [ "$2" = ask ]; then
  dir="$HOME/.rubato/memory/agents/${USER_STORE}/runtime/asks/$3"
  ${fail ? 'echo "provider said no" >&2; exit 1' : ''}
  tries=0
  while [ ! -f "$dir/finish" ]; do
    [ -d "$dir" ] && [ "$tries" -lt 300 ] || exit 1
    tries=$((tries + 1))
    sleep 0.05
  done
  printf '%s' '{"id":"'"$3"'","status":"done","reply":"기억할게요.","changes":[],"forgotten":[],"attempts":[],"startedAt":"x","finishedAt":"y"}' > "$dir/result.json"
  exit 0
fi
exec /bin/sh "${launcher}" "$@"
`, { mode: 0o755 });
  return ['/bin/sh', script];
}

test('Settings confirms one current rule and refuses to confirm unseen edits', async (t) => {
  const f = await fixture(t);
  const root = path.join(f.home, 'isolated-memory');
  const service = createMemoryService({ env: { ...process.env, HOME: f.home, RUBATO_MEMORY_HOME: root }, rubato: await askingRubato(f.home) });
  const repo = path.join(root, 'agents', USER_STORE, 'repo');
  const record = 'preferences/length.md';
  await mkdir(path.join(repo, 'preferences'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const line = 'Start brief so the decision is easy to find.';
  const save = async (text) => { await writeFile(path.join(repo, record), `---\ndescription: ${text}\n---\n`); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'curate'); };
  const read = async () => (await service.handle('user-view', {})).topics[0].items[0].rule;
  await save(line);
  const rule = await read();
  assert.equal(rule.state, 'off');
  const choice = (load, blob = rule.blob) => service.handle('user-rule', { path: record, blob, load });
  await choice(true);
  assert.deepEqual(await read(), { ...rule, state: 'on' });
  await save('For reviews, start with the decision.');
  assert.equal((await read()).state, 'changed');
  await assert.rejects(choice(true), /changed/);
  await choice(false);
  assert.equal((await read()).state, 'off');
  await assert.rejects(service.handle('user-rule', { path: 'preferences/../background/x.md', blob: rule.blob, load: true }), /not valid/);
});

test('the user memory is read through rubato memory and changed by asking', { skip: !bunAvailable && 'bun is not installed' }, async (t) => {
  const f = await fixture(t);
  const service = createMemoryService({ env: { ...process.env, HOME: f.home, RUBATO_MEMORY_HOME: '' }, msearch: '/nonexistent/msearch', rubato: await askingRubato(f.home) });
  const empty = await service.handle('user-view', {});
  assert.deepEqual([empty.exists, empty.count, empty.asks], [false, 0, []]);

  await assert.rejects(service.handle('user-ask', { text: '   ' }), /Write what you want/);
  await assert.rejects(service.handle('user-ask', { text: 'x'.repeat(4001) }), /under 4000/);
  await assert.rejects(service.handle('user-ask', { text: '왜?', focus: { path: '../escape.md' } }), /not valid/);
  await assert.rejects(service.handle('user-ask', { text: '왜?', focus: { path: '/etc/x.md' } }), /not valid/);
  await assert.rejects(service.handle('user-reforget', { id: '../x' }), /not valid/);
  await assert.rejects(service.handle('user-reforget', { id: 'ask-none' }), /nothing left to record|nothing ran/);

  const started = await service.handle('user-ask', { text: '짧게 답해 줘. 기억해.', focus: { path: 'preferences/answers.md', text: '짧은 답' } });
  assert.match(started.id, /^ask-/);
  // One at a time: the page cannot send a second while the first is being handled.
  await assert.rejects(service.handle('user-ask', { text: '또' }), (error) => error.status === 409 && /still working/.test(error.message));
  const working = (await service.handle('user-view', {})).asks[0];
  assert.deepEqual([working.id, working.state, working.text, working.focus], [started.id, 'working', '짧게 답해 줘. 기억해.', { path: 'preferences/answers.md', text: '짧은 답' }]);
  const askDir = path.join(f.home, '.rubato', 'memory', 'agents', USER_STORE, 'runtime', 'asks', started.id);
  await writeFile(path.join(askDir, 'finish'), '');
  for (let attempt = 0; attempt < 100 && !(await readFile(path.join(askDir, 'result.json'), 'utf8').catch(() => '')); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  for (let attempt = 0; attempt < 100 && (await service.handle('user-view', {})).asks[0].state === 'working'; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  const done = (await service.handle('user-view', {})).asks[0];
  assert.deepEqual([done.state, done.result.reply], ['done', '기억할게요.']);

  // A request whose process dies without a result reads as failed, with the last line it printed.
  const failing = createMemoryService({ env: { ...process.env, HOME: f.home, RUBATO_MEMORY_HOME: '' }, rubato: await askingRubato(f.home, { fail: true }) });
  const broken = await failing.handle('user-ask', { text: '잊어 줘' });
  let seen;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    seen = (await failing.handle('user-view', {})).asks.find((ask) => ask.id === broken.id);
    if (seen.state !== 'working') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual([seen.state, seen.result.reason], ['failed', 'provider said no']);

  // The shared user store is not a project: it is not listed with them.
  const userRepo = path.join(f.home, '.rubato', 'memory', 'agents', USER_STORE, 'repo');
  await mkdir(path.join(userRepo, 'preferences'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', userRepo]);
  await writeFile(path.join(userRepo, 'preferences', 'answers.md'), '---\ndescription: Short answers\n---\n\n## Conclusion\n- Short answers, conclusion first.\n');
  git(userRepo, 'add', '-A');
  git(userRepo, 'commit', '-q', '-m', 'seed');
  assert.deepEqual((await service.handle('stores', {})).stores.map((s) => s.store), ['scratch']);
  assert.deepEqual((await service.handle('activity', {})).items.map((item) => item.store).filter((store) => store === USER_STORE), []);
  // Search still finds it, named as the user's.
  assert.deepEqual((await service.handle('search', { query: 'conclusion first' })).results.map((hit) => [hit.store, hit.path]), [[USER_STORE, 'preferences/answers.md']]);
  const view = await service.handle('user-view', {});
  assert.deepEqual(view.topics.map((topic) => [topic.id, topic.items.map((item) => item.text)]), [['preferences', ['Short answers, conclusion first.']]]);
});

test('HTTP exchange maps actions, bodies and errors', async (t) => {
  const f = await fixture(t);
  const call = async (action, body, method = 'POST') => {
    const response = await handleMemoryRequest(f.service, new Request(`http://x/rubato/memory/${action}`, {
      method, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }));
    return { status: response.status, body: await response.json() };
  };
  assert.deepEqual(await call('self', undefined, 'GET'), { status: 200, body: { soul: '', repo: false } });
  assert.equal((await call('nope', {})).status, 404);
  assert.equal((await call('runs', { store: '../x' })).status, 400);
  assert.equal((await call('runs', 'not json')).status, 400);
  assert.equal((await call('self', undefined, 'DELETE')).status, 405);
});

test('stores are listed with their project, browsed, pruned and archived', async (t) => {
  const f = await fixture(t);
  await mkdir(path.join(f.repo, 'decisions'), { recursive: true });
  await writeFile(path.join(f.repo, 'decisions', 'gui.md'), '---\ndescription: "Settings copy is English"\n---\n\n# GUI\n');
  await writeFile(path.join(f.repo, 'decisions', 'plain.md'), '# no frontmatter\n');
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-q', '-m', 'decisions');
  await writeFile(path.join(f.store, 'store.json'), JSON.stringify({ roots: ['/work/scratch'] }));
  // An older store: no store.json, so where it belongs is unknown.
  const older = path.join(f.home, '.rubato', 'memory', 'agents', 'older', 'repo');
  await mkdir(older, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', older]);
  // A directory that is not a store is not listed.
  await mkdir(path.join(f.home, '.rubato', 'memory', 'agents', 'not-a-store'), { recursive: true });

  const listed = await f.service.handle('stores', {});
  assert.deepEqual(listed.stores.map((s) => [s.store, s.roots, s.home, s.files, s.enabled]), [
    ['scratch', ['/work/scratch'], false, 3, true],
    ['older', null, null, 0, true],
  ]);
  // Every store dreams unless the config turns it off.
  await f.service.handle('config', { store: 'older', enabled: false });
  assert.equal((await f.service.handle('stores', {})).stores.find((s) => s.store === 'older').enabled, false);

  const browsed = await f.service.handle('files', { store: 'scratch' });
  assert.deepEqual(browsed.files.map(({ changedAt, ...file }) => file), [
    { path: 'decisions/gui.md', description: 'Settings copy is English', title: 'GUI', kind: 'decision', writer: 'session' },
    { path: 'decisions/plain.md', description: null, title: 'no frontmatter', kind: 'decision', writer: 'session' },
    { path: 'notes.md', description: null, title: null, kind: 'other', writer: 'session' },
  ]);
  assert.ok(browsed.files.every((file) => Number.isFinite(Date.parse(file.changedAt))));
  assert.match((await f.service.handle('file', { store: 'scratch', path: 'decisions/gui.md' })).content, /# GUI/);
  for (const bad of ['../older/repo/x.md', '/etc/passwd', '.git/config', 'decisions/../../x', 'decisions\\gui.md'])
    await assert.rejects(f.service.handle('file', { store: 'scratch', path: bad }), /not valid|No file/, bad);
  const { symlink } = await import('node:fs/promises');
  await symlink('/etc/hosts', path.join(f.repo, 'link.md'));
  await assert.rejects(f.service.handle('file', { store: 'scratch', path: 'link.md' }), /not valid/);

  // An edit commits that file alone, under the user's words, or under a plain default.
  await writeFile(path.join(f.repo, 'notes.md'), 'first\nleft by a session\n');
  const edited = await f.service.handle('save-file', { store: 'scratch', path: 'decisions/gui.md', content: '---\ndescription: "Settings copy is English"\n---\n\n# GUI, edited\n', message: '설명 고침' });
  assert.match(edited.commit, /^[0-9a-f]{40}$/);
  assert.equal(git(f.repo, 'log', '-1', '--format=%s'), '설명 고침');
  assert.equal(git(f.repo, 'show', '--name-only', '--format=', 'HEAD'), 'decisions/gui.md');
  assert.ok(git(f.repo, 'status', '--porcelain').split('\n').includes('M notes.md'), 'the session edit stays out of the commit');
  assert.equal((await f.service.handle('save-file', { store: 'scratch', path: 'decisions/gui.md', content: edited.content })).commit, null, 'no change, no commit');
  await f.service.handle('save-file', { store: 'scratch', path: 'decisions/gui.md', content: 'no frontmatter at all\n' });
  assert.equal(git(f.repo, 'log', '-1', '--format=%s'), 'Edit decisions/gui.md (Settings > Memory)');
  await assert.rejects(f.service.handle('save-file', { store: 'scratch', path: '../older/repo/x.md', content: 'x' }), /not valid/);
  await assert.rejects(f.service.handle('save-file', { store: 'scratch', path: 'decisions/new.md', content: 'x' }), /No file/);
  await assert.rejects(f.service.handle('save-file', { store: 'scratch', path: 'decisions/gui.md', content: 7 }), /under 1 MB/);
  git(f.repo, 'checkout', '--', 'notes.md');

  const removed = await f.service.handle('delete-file', { store: 'scratch', path: 'decisions/plain.md' });
  assert.match(removed.commit, /^[0-9a-f]{40}$/);
  assert.equal(git(f.repo, 'log', '-1', '--format=%s'), 'Delete decisions/plain.md (Settings > Memory)');
  assert.equal(git(f.repo, 'ls-files', 'decisions/plain.md'), '');

  await assert.rejects(f.service.handle('delete-store', { store: 'scratch', confirm: 'scratc' }), /Type the store name/);
  const deleted = await f.service.handle('delete-store', { store: 'scratch', confirm: 'scratch' });
  assert.match(deleted.archive, new RegExp(`^${f.home}/\\.rubato/backups/scratch-.*\\.tgz$`));
  assert.equal((await f.service.handle('stores', {})).stores.some((s) => s.store === 'scratch'), false);
  const archived = execFileSync('tar', ['-tzf', deleted.archive], { encoding: 'utf8' });
  assert.match(archived, /^scratch\/repo\/decisions\/gui\.md$/m);
  await assert.rejects(f.service.handle('delete-store', { store: 'scratch', confirm: 'scratch' }), /No memory store/);
});

test('a newcomer has no stores yet', async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-memory-empty-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = createMemoryService({ env: { ...process.env, HOME: home, RUBATO_MEMORY_HOME: '' } });
  assert.deepEqual((await service.handle('stores', {})).stores, []);
});

test('the overview reads who changed what across stores, newest first', async (t) => {
  const f = await fixture(t);
  // The subject the page reads as "saved without a reason" is the one memory-core writes.
  const repoTs = await readFile(new URL('../../../packages/memory-core/src/git/repo.ts', import.meta.url), 'utf8');
  assert.equal(/export const ADOPT_COMMIT = "([^"]+)"/.exec(repoTs)?.[1], ADOPT_SUBJECT);

  const commitAt = (when, ...args) => execFileSync('git', ['-C', f.repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
  });
  await writeFile(path.join(f.repo, 'tool.md'), '---\ndescription: by a tool\n---\n');
  git(f.repo, 'add', '-A');
  commitAt('2026-09-20T00:00:00Z', 'commit', '-q', '-m', '왜 이렇게 했나', '-m', 'Rubato-Writer: memory-tool');
  await writeFile(path.join(f.repo, 'shell.md'), 'written with a shell\n');
  git(f.repo, 'add', '-A');
  commitAt('2026-09-21T00:00:00Z', 'commit', '-q', '-m', ADOPT_SUBJECT);
  await landedDream(f, 'dream-a', 'second', '## 요약\n\n노트를 정리했다.\n');
  await f.service.handle('save-file', { store: 'scratch', path: 'tool.md', content: '---\ndescription: by me\n---\n', message: '내가 고침' });

  const { items } = await f.service.handle('activity', {});
  const read = items.map((item) => [item.kind, item.text, item.files.map((file) => `${file.change}:${file.path}`)]);
  assert.deepEqual(read.toSorted(), [
    ['dream', '노트를 정리했다.', ['modified:notes.md']],
    ['session', 'init', ['added:notes.md']],
    ['session', null, ['added:shell.md']],
    ['session', '왜 이렇게 했나', ['added:tool.md']],
    ['you', '내가 고침', ['modified:tool.md']],
  ].toSorted());
  assert.equal(items.find((item) => item.kind === 'dream').runId, 'dream-a');
  // Newest first: of the two dated commits, the later one comes first.
  assert.ok(read.findIndex(([, text]) => text === null) < read.findIndex(([, text]) => text === '왜 이렇게 했나'));
  assert.equal((await f.service.handle('activity', { limit: 2 })).items.length, 2);
});

test('search asks msearch across every store and falls back to plain text without it', async (t) => {
  const plain = await fixture(t);
  await mkdir(path.join(plain.repo, 'decisions'), { recursive: true });
  await writeFile(path.join(plain.repo, 'decisions', 'signing.md'), '---\ndescription: 앱 코드 서명\n---\n\n로컬 인증서로 서명한다.\n');
  const found = await plain.service.handle('search', { query: '인증서' });
  assert.deepEqual(found, { engine: 'plain', results: [{ store: 'scratch', path: 'decisions/signing.md', description: '앱 코드 서명', preview: '로컬 인증서로 서명한다.' }] });
  await assert.rejects(plain.service.handle('search', { query: '  ' }), /Type something/);

  // msearch names a file once per matching section and roots paths at the memory directory.
  const bin = path.join(plain.home, 'fake-msearch');
  const hit = (rel) => ({ rel_path: rel, content: '---\ndescription: 앱 코드 서명\n---\n## 결론\n로컬 인증서' });
  await writeFile(bin, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify([hit('scratch/repo/decisions/signing.md'), hit('scratch/repo/decisions/signing.md'), hit('../escape.md')])}\nEOF\n`, { mode: 0o755 });
  const viaMsearch = await createMemoryService({ env: { ...process.env, HOME: plain.home, RUBATO_MEMORY_HOME: '' }, msearch: bin }).handle('search', { query: '서명' });
  assert.deepEqual(viaMsearch, { engine: 'msearch', results: [{ store: 'scratch', path: 'decisions/signing.md', description: '앱 코드 서명', preview: '로컬 인증서' }] });
});

test('reads that overlap share one process, and a write ends the sharing', async (t) => {
  const f = await fixture(t);
  const count = path.join(f.home, 'view-count');
  const script = path.join(f.home, 'counting-rubato');
  await writeFile(script, `#!/bin/sh
case "$*" in
  *"memory view"*) echo x >> "${count}"; sleep 0.3; echo '{"exists":false,"count":0,"topics":[],"asks":[]}' ;;
  *"memory rule"*) echo '{"saved":true}' ;;
  *) echo '{"models":[],"stores":[]}' ;;
esac
`, { mode: 0o755 });
  const service = createMemoryService({ env: { ...process.env, HOME: f.home, RUBATO_MEMORY_HOME: '' }, msearch: '/nonexistent/msearch', rubato: ['/bin/sh', script] });
  const runs = async () => (await readFile(count, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  const views = () => service.handle('user-view', {});

  const together = await Promise.all([views(), views(), views()]);
  assert.equal(await runs(), 1);
  assert.equal(together[0], together[2]);

  await views();
  assert.equal(await runs(), 2, 'a read that already finished is not reused');

  const before = views();
  await service.handle('user-rule', { path: 'preferences/a.md', blob: 'a'.repeat(40), load: true });
  const after = views();
  await Promise.all([before, after]);
  assert.equal(await runs(), 4, 'a read started after a write does not join one that began before it');
});

test('search-config reads and updates memory.search route, rerank, and local OpenAI key without exposing secrets', async (t) => {
  const f = await fixture(t);
  const authPath = path.join(f.home, 'auth.json');
  const stateDir = path.join(f.home, '.rubato', 'memory', 'msearch-state');
  await mkdir(stateDir, { recursive: true });
  await writeFile(path.join(stateDir, '.env'), 'OTHER_TOKEN=keep-me\n');
  await writeFile(authPath, JSON.stringify({
    'openai-codex': { access: 'tok-live', accountId: 'acct-test', expires: Date.now() + 3_600_000 },
  }));
  const service = createMemoryService({
    env: { ...process.env, HOME: f.home, RUBATO_MEMORY_HOME: '', RUBATO_AUTH_PATH: authPath },
    msearch: '/nonexistent/msearch',
  });

  const initial = await service.handle('search-config', {});
  assert.equal(initial.route, 'gateway');
  assert.equal(initial.effectiveRoute, 'gateway');
  assert.equal(initial.rerank, true);
  assert.equal(initial.hasCodexLogin, true);
  assert.equal(initial.hasOpenaiKey, false);
  assert.equal(initial.openaiKeyHint, null);

  // Switch to Codex subscription and disable rerank
  await service.handle('config', { searchRoute: 'codex', searchRerank: false });
  const codex = await service.handle('search-config', {});
  assert.equal(codex.route, 'codex');
  assert.equal(codex.effectiveRoute, 'codex');
  assert.equal(codex.rerank, false);

  // Save OpenAI key: stored in msearch-state/.env without disturbing OTHER_TOKEN, never leaked in response
  const saved = await service.handle('config', { searchRoute: 'openai', searchOpenaiApiKey: 'sk-proj-secret1234567890abcd' });
  assert.ok(!JSON.stringify(saved).includes('secret1234567890'));
  const openai = await service.handle('search-config', {});
  assert.equal(openai.route, 'openai');
  assert.equal(openai.effectiveRoute, 'openai');
  assert.equal(openai.hasOpenaiKey, true);
  assert.equal(openai.openaiKeyHint, 'sk-pr…abcd');
  const envText = await readFile(path.join(stateDir, '.env'), 'utf8');
  assert.match(envText, /OTHER_TOKEN=keep-me/);
  assert.match(envText, /OPENAI_API_KEY="sk-proj-secret1234567890abcd"/);

  // Remove OpenAI key: preserves OTHER_TOKEN and falls back to gateway
  await service.handle('config', { searchOpenaiApiKey: null });
  const afterRemove = await service.handle('search-config', {});
  assert.equal(afterRemove.hasOpenaiKey, false);
  assert.equal(afterRemove.effectiveRoute, 'gateway');
  const envAfter = await readFile(path.join(stateDir, '.env'), 'utf8');
  assert.match(envAfter, /OTHER_TOKEN=keep-me/);
  assert.ok(!envAfter.includes('OPENAI_API_KEY'));

  // Reject invalid routes
  await assert.rejects(service.handle('config', { searchRoute: 'bogus' }), /gateway, codex, or openai/);
});
