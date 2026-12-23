import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRolePromptExtension, COMPANION_ROLE } from '../../pi-runtime/features/prompt-rules/role-prompt.mjs';
import { createCompanionAgyProvider, FRESH_COMPANION_WINDOW_SOURCE } from '../../pi-server/src/companion-agy.mjs';
import { NOTE_ENTRY, SOURCE } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { SESSION_MESSAGE_TYPE } from '../../pi-runtime/features/session-link/message.mjs';
import { loadMetaOverrides, metaFlag } from '../../msearch/src/chunk.mjs';
import { AREA_LIMIT, DIRECTORY_CHARS, canonicalDirectory, canonicalPages } from '../canonicals.mjs';
import { COMPANION_ENTRY, PIECES, composeCompanionPrompt, renderProfile, writeState } from '../companion.mjs';
import { companionEnv, usesGardener, usesProductTexts } from '../registry.mjs';
import { greetingText, refreshLiveStatus } from '../control-tower.mjs';
import { REPLY_TOOL, localDate, segnoSearchEnv } from '../home.mjs';
import { openInbox } from '../inbox.mjs';
import { CADENCE_HOURS, MEMORY_GUARD, TRANSCRIPT_BUDGET_CHARS, composeDreamPrompt, isoWeek, readDreamState,
  reindexSegnoMemory, runCompanionDream, searchSegnoJson, weeklySearchCheck } from '../dream/dream.mjs';
import { liveDreamSearch } from '../dream/service.mjs';
import { AREA_BYTES, EDIT_LIMIT, REGROWTH_BYTES, freshManual, gardenerPlan, integrityIssues } from '../dream/gardener.mjs';

const defaultsDir = path.resolve(import.meta.dirname, '../../prompts/companion');
const read = file => readFileSync(file, 'utf8');
const write = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const now = new Date(2026, 9, 24, 4, 7).getTime();
const sunday = new Date(2026, 9, 25, 4, 7).getTime();
const when = now - 8 * 3_600_000;
const daily = `memory/${localDate(when)}.md`;
const diary = `memory/diary/${localDate(when)}.md`;
const resident = 'memory/MEMORY.md';
const craft = 'memory/areas/상담.md';
const judgment = '인형을 다시 잡으면 말할 여유가 생긴 거라 그때 물어봐. 다칠 위험이 있으면 바로 개입해.';
const page = (description, text) => `---\ndescription: ${description}\n---\n## Now\n${text}\n`;
const line = { source: 't1', text: '아이와 놀며 기다리는 순간을 나눴다.' };
const message = (id, parentId, role, content, timestamp = when, extra = {}) =>
  ({ type: 'message', id, parentId, message: { role, content, timestamp, ...extra } });
const journal = [
  message('u', null, 'user', judgment),
  message('discarded', 'u', 'user', 'rewound'),
  message('a', 'u', 'assistant', [
    { type: 'text', text: 'private monologue' },
    { type: 'toolCall', name: REPLY_TOOL, id: 'ok', arguments: { text: '그 순간이구나.' } },
    { type: 'toolCall', name: REPLY_TOOL, id: 'bad', arguments: { text: 'failed delivery' } },
    { type: 'toolCall', name: REPLY_TOOL, id: 'unknown', arguments: { text: 'unconfirmed' } },
  ], when + 1),
  message('bad', 'a', 'toolResult', [], when + 2, { toolCallId: 'bad', isError: true }),
  message('ok', 'bad', 'toolResult', [], when + 3, { toolCallId: 'ok', isError: false }),
];

function fixture(t, entries = journal) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rb-garden-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const env = { HOME: dir, PATH: dir, RUBATO_COMPANION_HOME: home, RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent'),
    MSEARCH_STATE_DIR: path.join(dir, 'search'), RUBATO_PI_ROLE: COMPANION_ROLE, RUBATO_PROMPTS_DIR: path.dirname(defaultsDir),
    RUBATO_ROLE_PROMPT_MODULE: new URL('../../rubato-pi/src/system-prompt.mjs', import.meta.url).href,
    RUBATO_ROLE_CONTRACT_MODULE: new URL('../../rubato-pi/src/role-contract.mjs', import.meta.url).href };
  const file = name => path.join(home, name);
  const session = path.join(dir, 'sessions', 'case.jsonl');
  write(session, entries.map(row => JSON.stringify(row)).join('\n') + '\n');
  write(file(resident), '# Resident\n## Words to remember\n- "약속"\n');
  const calls = [];
  const run = (job, options = {}) => runCompanionDream({ env, defaultsDir, sessionFiles: () => [session],
    launch: { command: 'node', prefixArgs: [] }, models: [{ model: 'fixture' }], now: () => now,
    async spawnChild({ env, cwd, logPath }) {
      const plan = JSON.parse(read(path.join(env.DREAM_RUN_DIR, 'plan.json')));
      const turns = (plan.chunks ?? []).flatMap(chunk => read(chunk).trim().split('\n').map(JSON.parse));
      calls.push(plan.job);
      const out = await job({ plan, turns, get: name => read(path.join(cwd, name)),
        put: (name, text) => write(path.join(cwd, name), text), cwd });
      if (out?.fail) return { code: 1 };
      write(path.join(env.DREAM_OUT_DIR, 'result.json'), JSON.stringify({ status: 'done', ...out }));
      write(logPath, 'MEMORY_DONE memory ok');
      return { code: 0 };
    }, ...options });
  return { env, home, file, run, calls };
}

// Real role extension and ACP provider with only the remote model replaced. Inspect the exact
// system prompt handed to the native window, not a standalone directory formatter.
async function windowHarness(t, env, acp) {
  const branch = [], opened = [];
  const sessionManager = {
    getSessionId: () => env.RUBATO_COMPANION_ID ?? 'segno', getBranch: () => branch, getEntries: () => branch,
    appendCustomEntry: (customType, data) => branch.push({ type: 'custom', id: `e${branch.length}`, customType, data }),
  };
  const ctx = { sessionManager, model: { provider: 'anthropic', id: 'fixture', name: 'fixture' } };
  const hooks = {};
  async function start() {
    await createRolePromptExtension({ env })({ on(name, fn) { hooks[name] = fn; }, appendEntry: sessionManager.appendCustomEntry });
    await hooks.session_start({ reason: 'resume' }, ctx);
  }
  await start();
  let current;
  const provider = acp && createCompanionAgyProvider({
    companionId: env.RUBATO_COMPANION_ID ?? 'segno', account: { model: 'gemini-4-neon-high' }, sessionManager,
    createAssistantMessageEventStream: () => {
      const { promise, resolve } = Promise.withResolvers();
      return { result: promise, push() {}, end: resolve };
    },
    getCurrentSystemPrompt: () => current, markResolved() {},
    open: async ({ systemPrompt }) => {
      opened.push(systemPrompt);
      return { sessionId: `native-${opened.length}`, closed: false, close() {},
        async prompt({ onUpdate }) { onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } }); } };
    },
  });
  if (provider) t.after(() => provider.close());
  return { start, opened, boundary: source => branch.push({ id: `w${branch.length}`, type: 'compaction', details: { source } }),
    async turn(content) {
      branch.push(message(`e${branch.length}`, branch.at(-1)?.id, 'user', content));
      current = (await hooks.system_prompt({ systemPrompt: '' }, ctx)).systemPrompt;
      if (!provider) return current;
      const stream = provider.config.streamSimple(provider.config.models[0], { messages: [{ role: 'user', content }] }, {
        providerExecCwd: env.RUBATO_COMPANION_HOME, providerExecuteTool: async () => ({ content: [] }),
        providerOpenSessionMcp: async () => ({ url: 'http://localhost/x', headers: [{ value: 'x' }], close() {} }),
      });
      const reply = await stream.result;
      assert.notEqual(reply.stopReason, 'error', reply.errorMessage);
      assert.equal(opened.at(-1), current);
      return current;
    } };
}

function registeredHome(t) {
  const box = fixture(t);
  const { env, home, file } = box;
  rmSync(file(resident));
  const layout = { resident: 'MEMORY.md', held: 'notes/챙길거.md', status: 'memory/현황.md',
    searchCases: 'tests/memory-search-golden.json' };
  const work = 'memory/work/project.md';
  const inbox = 'inbox/pending-confirmations.md';
  const writes = [layout.resident, inbox, layout.searchCases];
  const profile = { id: 'existing', title: 'Existing', memoryAgent: 'existing', home, layout,
    dreamInstructions: file('agents-src/maintainer.md'), skillDirs: [file('.claude/skills')],
    historyPaths: writes, dreamWritePaths: writes, dreamReadPaths: [...writes, 'docs/'], promptFiles: {},
    searchPaths: [layout.resident, 'memory/', 'notes/', 'docs/'] };
  for (const { id, shared } of PIECES) {
    if (shared) continue;
    const target = file(id === 'memory' ? layout.resident : `${id}.md`);
    profile.promptFiles[id] = target;
    write(target, `own-${id}`);
  }
  write(profile.dreamInstructions, 'Legacy block instructions');
  write(file(layout.resident), '## 잊으면 안 되는 말들\n- "약속"\n');
  write(file(layout.status), 'live');
  write(file(layout.held), '## 날짜 있는 거\n');
  write(file(layout.searchCases), '{"cases":[{"query":"original"}]}');
  write(file(work), '## 지금\n이전\n## 이야기\n시작\n');
  write(file('docs/guide.md'), 'read only');
  write(file('.gitignore'), 'dream/\n');
  write(file('.claude/skills/personal/SKILL.md'), '---\nname: personal\ndescription: personal fixture\n---\n');
  const registry = path.join(env.HOME, '.rubato', 'companions.json');
  const configure = dreamMode => {
    write(registry, JSON.stringify({ companions: [{ ...profile, dreamMode }] }));
    return companionEnv(profile.id, { ...env, RUBATO_DEFAULT_COMPANION_HOME: path.join(env.HOME, 'builtin'),
      RUBATO_COMPANIONS_FILE: registry });
  };
  Object.assign(env, configure('gardener'));
  return { ...box, profile, layout, work, inbox, configure };
}

test('Gardener is an explicit job choice, not persona adoption, and does not follow a sibling', t => {
  const { env, profile, configure, file } = registeredHome(t);
  assert.equal(usesProductTexts(env), false);
  assert.equal(usesGardener(env), true);
  assert.equal(env.RUBATO_COMPANION_RECORDS_ONLY, '1');
  assert.deepEqual(JSON.parse(env.RUBATO_COMPANION_PROMPT_FILES), profile.promptFiles);
  assert.deepEqual(JSON.parse(env.RUBATO_COMPANION_SKILL_DIRS), profile.skillDirs);
  assert.deepEqual(JSON.parse(env.RUBATO_COMPANION_LAYOUT), profile.layout);
  const builtin = companionEnv('segno', env);
  assert.equal(usesGardener(builtin), true);
  assert.equal(builtin.RUBATO_COMPANION_DREAM_MODE, undefined);
  const legacy = configure(undefined);
  assert.equal(usesGardener(legacy), false);
  assert.match(composeDreamPrompt({ env: legacy, defaultsDir }), /Legacy block instructions/);
  assert.doesNotMatch(composeCompanionPrompt({ env: legacy, defaultsDir }), /Canonical Directory/);
  assert.throws(() => configure('garden'), /dreamMode/);
  rmSync(file('soul.md'));
  assert.throws(() => composeDreamPrompt({ env, defaultsDir }), /no private soul/);
});

test('only the account’s registered Gardener can refresh and check its own search channel', t => {
  const { env, configure } = registeredHome(t);
  const hooks = { reindex: reindexSegnoMemory, search: searchSegnoJson };
  const builtin = { HOME: env.HOME };
  assert.deepEqual(liveDreamSearch(builtin, env.HOME), hooks);
  assert.deepEqual(liveDreamSearch(env, env.HOME), hooks);
  assert.notEqual(segnoSearchEnv(env).MSEARCH_CHANNEL, segnoSearchEnv(builtin).MSEARCH_CHANNEL);
  assert.deepEqual(liveDreamSearch(env), {});
  assert.deepEqual(liveDreamSearch({ ...env, RUBATO_COMPANION_HOME: env.HOME }, env.HOME), {});
  assert.deepEqual(liveDreamSearch({ ...env, RUBATO_COMPANIONS_FILE: path.join(env.HOME, 'copy.json') }, env.HOME), {});
  assert.deepEqual(liveDreamSearch(configure(undefined), env.HOME), {});
  assert.deepEqual(liveDreamSearch(env, env.HOME), {}); // stale worker after opt-out
});

test('the weekly check judges legacy entity metadata from actual hits, without dropping constraints', t => {
  const { home, env, file, layout } = registeredHome(t);
  const rel = 'memory/entities/person.md';
  write(file(rel), '---\ncanonical: 한별\n---\n# 한별\n## 지금\n현재\n## 이야기\n과거\n');
  const match = { rel_path: rel, source: 'memory/entity', subtype: 'entity_current', canonical: '한별' };
  write(file(layout.searchCases), JSON.stringify({ cases: [{ query: '친구', expected_first: [match] }] }));
  const check = hit => weeklySearchCheck(home, () => [{ rel_path: rel, ...hit }], env).status;
  assert.equal(check({ section: '지금' }), 'passed');
  assert.equal(check({ section: '이야기' }), 'failed');
  assert.equal(check({ section: '지금', canonical: '다른 사람' }), 'failed');
  assert.equal(check({ section: '지금', rel_path: 'memory/work/person.md' }), 'failed');
});

for (const acp of [false, true]) test(`${acp ? 'AGY ACP' : 'Native'}: a registered home pins its own work and grown areas`, async t => {
  const { env, home, file, layout, work, inbox, run, calls } = registeredHome(t);
  const session = await windowHarness(t, env, acp);
  const initial = await session.turn(judgment);
  assert.match(initial, /own-soul[\s\S]*own-companion[\s\S]*personal fixture[\s\S]*## Canonical Directory/);
  assert.ok(initial.includes(work));
  assert.doesNotMatch(initial, /Chief of Staff|세뇨|memory\/areas\//);
  for (const id of [env.RUBATO_COMPANION_ID, 'segno']) {
    const rows = [{ type: 'session', cwd: home, id }, { type: 'custom', customType: COMPANION_ENTRY, data: { id } }, ...journal];
    write(path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'sessions', `${id}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n'));
  }
  const { MSEARCH_CHANNEL } = segnoSearchEnv(env);
  write(path.join(env.MSEARCH_STATE_DIR, 'recall-log.jsonl'), [1, 2, 3].map(n => JSON.stringify({
    ts: new Date(now - n * 86_400_000).toISOString(), caller: 'cli', hits: [{
      key: `msearch:memory:channel:${MSEARCH_CHANNEL}:project`, rel_path: work, section: '지금',
    }],
  })).join('\n'));
  const record = await run(({ plan, turns, put, get }) => {
    const prompt = get('../system-prompt.md');
    assert.match(prompt, /own-soul[\s\S]*own-identity[\s\S]*own-user[\s\S]*잊으면 안 되는 말들/);
    assert.doesNotMatch(prompt, /Legacy block instructions|세뇨|Chief of Staff|memory\/search-golden/);
    assert.deepEqual(plan.layout, { ...layout, diary: 'memory/diary', memory: 'memory' });
    if (plan.job === 'continuity') {
      assert.match(prompt, /# Dream: continuity/);
      assert.deepEqual(turns.map(turn => turn.id), ['t1']);
      put(layout.resident, get(layout.resident) + `- "${turns[0].text}"\n`);
      return {};
    }
    assert.ok(prompt.includes(layout.searchCases));
    assert.match(prompt, /"rel_path":"memory\/self.md"/);
    assert.equal(plan.recall[0].path, work);
    assert.deepEqual(turns.map(turn => turn.speaker), ['user', 'assistant']);
    assert.equal(get('docs/guide.md'), 'read only');
    assert.ok(plan.maintenance.pages.some(page => page.path === work));
    put(work, `---\ndescription: 기존 작업\n---\n${get(work)}이어서\n`);
    put(craft, `---\ndescription: 새 상담\n---\n## 지금\n${judgment}\n## 이야기\n시작\n`);
    put(layout.held, '## 날짜 있는 거\n- 내일\n');
    put(inbox, '확인할 것');
    put(layout.searchCases, '{"cases":[{"query":"original"},{"query":"next"}]}');
    return { sources: { [work]: [work], [craft]: ['t1'] }, timeline: [line], scenes: ['t1'] };
  }, { sessionFiles: undefined });
  assert.equal(record.status, 'done', JSON.stringify(record));
  assert.deepEqual(calls, ['evidence', 'continuity']);
  assert.match(read(file(daily)), /아이와/);
  assert.match(read(file(work)), /## 이야기\n시작\n이어서/);
  assert.match(read(file(layout.held)), /내일/);
  assert.match(read(file(layout.searchCases)), /next/);
  assert.equal(read(file(inbox)), '확인할 것');
  assert.ok(!existsSync(file(resident)) && !existsSync(file('memory/search-golden.json')));
  assert.equal(await session.turn('같은 창'), initial);
  session.boundary(SOURCE);
  const next = await session.turn('새 창');
  assert.ok(next.includes(craft) && next.includes(work) && next.includes(judgment));
});

test('registered evidence cannot edit status, root resident, read-only docs or replace custom search cases', async t => {
  const { file, run, calls, layout } = registeredHome(t);
  const protectedPaths = [layout.status, layout.resident, 'docs/guide.md', 'memory/search-golden.json'];
  const result = await run(({ put }) => {
    for (const name of protectedPaths) put(name, 'changed');
    put(layout.searchCases, '{"cases":[]}');
    return { timeline: [line] };
  });
  assert.deepEqual(calls, ['evidence']);
  assert.deepEqual(result.refused.sort(), protectedPaths.sort());
  assert.equal(result.guarded[0].path, layout.searchCases);
  assert.match(read(file(layout.searchCases)), /original/);
  assert.equal(read(file(layout.status)), 'live');
  assert.equal(read(file('docs/guide.md')), 'read only');
  assert.match(read(file(layout.resident)), /약속/);
});

test('an oversized root resident does not stall the timeline or lose protected Korean quotes', async t => {
  const { env, file, layout, run, calls } = registeredHome(t);
  const original = read(file(layout.resident)).padEnd(MEMORY_GUARD.targetChars + 1, '가');
  write(file(layout.resident), original);
  const record = await run(({ plan, put }) => {
    if (plan.job === 'evidence') return { timeline: [line] };
    assert.ok(plan.memoryGuard.overTarget);
    put(layout.resident, '## 잊으면 안 되는 말들\n');
  });
  assert.deepEqual(calls, ['evidence', 'continuity']);
  assert.equal(record.status, 'partial');
  assert.equal(record.guarded[0].path, layout.resident);
  assert.match(record.guarded[0].reason, /protected quote/);
  assert.equal(read(file(layout.resident)), original);
  assert.ok(read(file(daily)).includes(line.text));
  assert.ok(readDreamState(env).gardener.through >= when);
});

for (const acp of [false, true]) test(`${acp ? 'AGY ACP' : 'Native'}: no awake records, raw conversation to next-window field judgment`, async t => {
  const { env, file, calls, run } = fixture(t);
  const session = await windowHarness(t, env, acp);
  const initial = await session.turn(judgment);
  assert.ok(!existsSync(file(daily)));
  assert.doesNotMatch(initial, /## Canonical Directory/);
  const result = await run(({ plan, turns, put }) => {
    assert.deepEqual(plan.raw, { daily: [], diary: [] });
    assert.deepEqual(turns.map(row => row.speaker), ['user', 'assistant']);
    assert.equal(turns[0].text, judgment);
    assert.match(turns[1].text, /그 순간이구나/);
    assert.doesNotMatch(JSON.stringify(turns), /monologue|failed delivery|unconfirmed|rewound/);
    put(craft, page('아동상담 현장 판단과 예외', turns[0].text));
    return { sources: { [craft]: [turns[0].id] }, timeline: [line], scenes: [] };
  });
  assert.equal(result.status, 'done', JSON.stringify(result));
  assert.deepEqual(calls, ['evidence']);
  assert.equal(readDreamState(env).gardener.edits, 1);
  assert.match(read(file(craft)), /case.jsonl#u/);
  assert.match(read(file(daily)), /## 20:07\n아이와/);
  assert.equal(freshManual(read(file(daily))), '');
  assert.equal((await run(() => assert.fail('generated daily is not evidence'))).status, 'noop');
  assert.equal(await session.turn('한마디 더'), initial);
  await session.start();
  assert.equal(await session.turn('다시 열었어'), initial);
  session.boundary('engine');
  assert.equal(await session.turn('압축 뒤'), initial);
  if (acp) assert.equal(session.opened.length, 1);
  session.boundary(SOURCE);
  const question = '놀이 치료 중에 애가 입을 닫았어. 어느 타이밍이 좋을까?';
  const next = await session.turn(question);
  assert.match(next, /"약속"\n\n## Canonical Directory/);
  assert.doesNotMatch(next, /인형을 다시 잡으면/); // no pre-reply RAG
  // Model stand-in follows the visible directory, without knowing the canonical's path.
  const match = /^([^:\n]+\.md): .*아동상담/m.exec(next);
  assert.ok(match);
  const answer = read(file(match[1])).split('## Now\n')[1].split('\n')[0];
  assert.equal(answer, judgment);
  if (acp) assert.equal(session.opened.length, 2);
  write(file(craft), page('새 설명', judgment));
  assert.equal(await session.turn('이어서'), next);
  session.boundary(FRESH_COMPANION_WINDOW_SOURCE);
  assert.match(await session.turn('모델 전환'), /새 설명/);
});

test('B sees only selected raw turns, from a fresh copy, and can keep a diary without forcing one', async t => {
  const { file, calls, run } = fixture(t);
  const result = await run(({ plan, turns, put, get, cwd }) => {
    if (plan.job === 'evidence') {
      put(craft, page('A only digest', judgment));
      return { sources: { [craft]: ['t1'] }, scenes: ['t2'], timeline: [line] };
    }
    assert.deepEqual(turns.map(row => row.id), ['t2']);
    assert.match(turns[0].text, /그 순간이구나/);
    assert.doesNotMatch(JSON.stringify(plan), /A only digest|아이와 놀며/);
    assert.ok(!existsSync(path.join(cwd, craft)));
    assert.ok(!existsSync(path.join(cwd, daily)));
    put(resident, get(resident) + '## Words that were unmistakably me\n- “그 순간이구나.”\n');
    put(diary, '## 함께 기다린 순간\n“그 순간이구나.”');
  });
  assert.equal(result.status, 'done', JSON.stringify(result));
  assert.deepEqual(calls, ['evidence', 'continuity']);
  assert.match(read(file(diary)), /그 순간이구나/);
  assert.match(read(file(resident)), /약속.*\n## Words that were unmistakably me/);
  assert.ok(!existsSync(file(`dream/runs/${result.runId}/continuity/home`)));
});

test('a failed B publishes neither job; a retry starts from pristine files, even for the voice job', async t => {
  const { file, calls, run, env } = fixture(t);
  const scene = ({ plan, put }) => {
    if (plan.job === 'evidence') return { scenes: ['t1'], timeline: [line] };
    put(diary, 'failed attempt');
    return { fail: true };
  };
  assert.equal((await run(scene)).status, 'failed');
  assert.ok(!existsSync(file(daily)) && !existsSync(file(diary)));
  assert.equal(readDreamState(env).gardener, undefined);
  const retried = await run(args => {
    if (calls.length < 5) return scene(args);
    assert.ok(!existsSync(path.join(args.cwd, diary)));
    return {};
  }, { models: [{ model: 'one' }, { model: 'two' }] });
  assert.equal(retried.status, 'done', JSON.stringify(retried));
  assert.deepEqual(calls, ['evidence', 'continuity', 'evidence', 'continuity', 'continuity']);
  assert.ok(!existsSync(file(diary)));
});

test('resident guards enforce protected text, Unicode budget and who actually said a new quote', async t => {
  for (const [suffix, reason] of [[null, /protected quote/], ['🪴'.repeat(MEMORY_GUARD.targetChars), /budget/],
    ['- “그 순간이구나.”\n', /Unverified quote/]]) {
    const { file, run } = fixture(t);
    const before = read(file(resident));
    const record = await run(({ plan, put }) => {
      if (plan.job === 'evidence') return { scenes: ['t1', 't2'], timeline: [line] };
      put(resident, suffix === null ? '# Lost' : before + suffix);
    });
    assert.equal(record.status, 'partial');
    assert.match(record.guarded[0].reason, reason);
    assert.equal(read(file(resident)), before);
    assert.ok(existsSync(file(daily)));
  }
});

test('an oversized resident page alone wakes only B, with no fabricated scene', async t => {
  const { file, calls, run } = fixture(t, []);
  write(file(resident), '🪴'.repeat(MEMORY_GUARD.targetChars + 1));
  const record = await run(({ plan, turns, put }) => {
    assert.ok(plan.memoryGuard.overTarget);
    assert.deepEqual(turns, []);
    put(resident, '🪴'.repeat(MEMORY_GUARD.targetChars));
  });
  assert.equal(record.status, 'done', JSON.stringify(record));
  assert.deepEqual(calls, ['continuity']);
  assert.equal([...read(file(resident))].length, MEMORY_GUARD.targetChars);
});

test('a forged pointer or missed day cannot advance the raw cursor', async t => {
  for (const report of [{ scenes: ['t404'], timeline: [line] }, {}, { timeline: [{ source: 't1', text: '“invented”' }] }]) {
    const { env, file, run } = fixture(t);
    const record = await run(() => report);
    assert.equal(record.status, 'failed');
    assert.equal(readDreamState(env).gardener, undefined);
    assert.ok(!existsSync(file(daily)));
  }
});

test('both write fences, provenance and reviewed cards hold; retry has one timeline entry', async t => {
  const { env, file, run } = fixture(t);
  const card = 'memory/entities/person.md';
  write(file(card), '---\ntier: reviewed\n---\n# old');
  const record = await run(({ plan, put }) => {
    if (plan.job === 'continuity') {
      put('notes/held.md', 'wrong job');
      return;
    }
    put(craft, page('현장', '## Words to remember\n“invented”'));
    put('memory/areas/no-proof.md', page('missing', 'unknown'));
    put('memory/status.md', 'engine-owned');
    put(card, '# new');
    put(resident, 'wrong job');
    return { scenes: ['t1'], timeline: [line], sources: { [craft]: ['t1'], [card]: ['t1'] } };
  });
  assert.equal(record.watermarks, 'held', JSON.stringify(record));
  assert.deepEqual(record.refused.sort(), [resident, 'memory/status.md', 'notes/held.md'].sort());
  assert.deepEqual(record.guarded.map(row => row.reason).sort(), ['Missing source', 'Reviewed entity', 'Unverified quote']);
  assert.equal(readDreamState(env).gardener, undefined);
  assert.ok(!existsSync(file(craft)));
  assert.match(read(file(card)), /old/);
  assert.equal((await run(() => ({ timeline: [line] }))).status, 'done');
  assert.equal(read(file(daily)).split(line.text).length, 2);
});

test('a mixed daily preserves the handwritten part and only shows that part after another edit', async t => {
  const { file, run } = fixture(t);
  write(file(daily), 'manual\n');
  assert.equal((await run(() => ({ timeline: [line] }))).status, 'done');
  assert.match(read(file(daily)), /^manual/);
  assert.equal(freshManual(read(file(daily))), '');
  appendFileSync(file(daily), 'more\n');
  const record = await run(({ plan, get, turns }) => {
    assert.deepEqual(plan.raw.daily, [daily]);
    assert.equal(get(daily), 'manual\nmore\n');
    assert.deepEqual(turns, []);
  });
  assert.equal(record.status, 'done', JSON.stringify(record));
  assert.match(read(file(daily)), /아이와.*\n.*\nmore/);
});

test('a truncated night resumes from the precise millisecond, not from the next nightly run', async t => {
  const big = 'x'.repeat(Math.floor(TRANSCRIPT_BUDGET_CHARS * 0.6));
  const { env, file, run } = fixture(t, [message('one', null, 'user', big, when + 17), message('two', 'one', 'user', big, when + 18)]);
  for (const [id, through] of [['one', when + 17], ['two', now]]) {
    const record = await run(({ turns }) => {
      assert.deepEqual(turns.map(row => row.origin), [`case.jsonl#${id}`]);
      return { timeline: [{ source: 't1', text: `entry ${id}` }] };
    });
    assert.equal(record.status, 'done', JSON.stringify(record));
    assert.equal(readDreamState(env).gardener.through, through);
  }
  assert.match(read(file(daily)), /entry one[\s\S]*entry two/);
});

test('Sunday is not maintenance; byte size, broad-page count and cumulative edits are independent triggers', async t => {
  const { env, file, run } = fixture(t, []);
  assert.equal(new Date(sunday).getDay(), 0);
  assert.equal((await run(() => assert.fail(), { now: () => sunday })).status, 'noop');
  write(file(craft), 'x'.repeat(AREA_BYTES));
  const plan = edits => gardenerPlan(env, { gardener: { edits } });
  assert.equal(plan(EDIT_LIMIT - 1).due, false);
  assert.deepEqual(plan(EDIT_LIMIT).reasons, ['edits']);
  appendFileSync(file(craft), 'x');
  assert.deepEqual(plan(0).reasons, ['size']);
  write(file(craft), page('상담', judgment));
  for (let n = 1; n <= AREA_LIMIT; n++) {
    write(file(`memory/areas/p${n}.md`), page(`분야 ${n} ${'🪴'.repeat(90)}`, `item ${n}`));
    if (n === AREA_LIMIT - 1) assert.equal(plan(0).due, false);
  }
  assert.deepEqual(plan(0).reasons, ['count']);
  const directory = canonicalDirectory(env);
  assert.ok([...directory].length <= DIRECTORY_CHARS);
  assert.ok(!directory.includes('�'));
  assert.equal(directory, canonicalDirectory(env));
});

test('maintenance splits and prunes a large page, merges overlaps, resets its counter and preserves Git history', async t => {
  const { env, home, file, run } = fixture(t, []);
  const from = 'memory/areas/old.md', split = 'memory/areas/classes.md';
  write(file(from), page('옛 상담', '전환 단서'));
  write(file(craft), page('상담', `${judgment}\n수업 준비\n${'stale '.repeat(3000)}`));
  write(file('dream/state.json'), JSON.stringify({ gardener: { edits: EDIT_LIMIT } }));
  const result = await run(({ plan, put }) => {
    assert.deepEqual(plan.maintenance.reasons, ['size', 'edits']);
    put(craft, page('놀이 상담', '전환 단서\n' + judgment));
    put(split, page('수업', '수업 준비'));
    return { maintenance: 'done', sources: { [craft]: [from, craft], [split]: [craft] }, mergedInto: { [from]: craft } };
  });
  assert.equal(result.status, 'done', JSON.stringify(result));
  assert.ok(!existsSync(file(from)));
  assert.match(read(file(craft)), /전환 단서/);
  assert.doesNotMatch(read(file(craft)), /stale|수업 준비/);
  assert.match(read(file(split)), /수업 준비/);
  assert.equal(readDreamState(env).gardener.edits, 0);
  assert.match(execFileSync('git', ['show', `HEAD^:${from}`], { cwd: home, encoding: 'utf8' }), /전환 단서/);
  assert.equal((await run(() => assert.fail())).status, 'noop');
});

test('a merge conflict at the destination never retires the source', async t => {
  const { file, run } = fixture(t, []);
  const from = 'memory/areas/old.md';
  write(file(from), page('원본', '원본'));
  write(file(craft), page('기존', '기존'));
  write(file('dream/state.json'), JSON.stringify({ gardener: { edits: EDIT_LIMIT } }));
  const record = await run(({ put }) => {
    write(file(craft), page('사용자 편집', '사용자 편집'));
    put(craft, page('드림 편집', '원본\n기존'));
    return { maintenance: 'done', sources: { [craft]: [from, craft] }, mergedInto: { [from]: craft } };
  });
  assert.equal(record.watermarks, 'held');
  assert.match(read(file(from)), /원본/);
  assert.match(read(file(craft)), /사용자 편집/);
});

test('new duplicate aliases, missing cards and dangling references fail before any write; legacy issues are reported', async t => {
  const { file, run } = fixture(t);
  const aliases = 'memory/entities/aliases.md', card = 'memory/entities/mentor.md';
  write(file(aliases), '| Alias | Canonical | Type |\n| ghost | Missing | person |\n');
  const files = new Map([[card, Buffer.from('---\ncanonical: Jane\naka: [Jay]\n---\n')],
    ['memory/entities/Jay.md', Buffer.from('# Jay')], [craft, Buffer.from('[lost](../entities/lost.md)')]]);
  assert.match(integrityIssues(files).join('\n'), /Duplicate alias/);
  assert.match(integrityIssues(files).join('\n'), /Missing alias/);
  assert.match(integrityIssues(files).join('\n'), /Missing entity/);
  const invalid = await run(({ put }) => {
    put(aliases, read(file(aliases)) + '| fake | Wrong | person |\n');
    return { timeline: [line], sources: { [aliases]: ['t1'] } };
  });
  assert.equal(invalid.status, 'failed');
  assert.doesNotMatch(read(file(aliases)), /fake/);
  assert.ok(!existsSync(file(daily)));
  const valid = await run(() => ({ timeline: [line] }));
  assert.equal(valid.status, 'done');
  assert.match(valid.audit.join('\n'), /Unknown canonical/);
});

test('legacy paths and personal copies are preserved, without automatic relocation or rewriting', async t => {
  const { env, file, run } = fixture(t);
  const legacy = ['memory/user.md', 'memory/self.md', 'memory/us.md', 'memory/work/old.md',
    'memory/entities/person.md', 'prompt/user.md', resident];
  for (const name of legacy.slice(0, -1)) write(file(name), `# ${name}\n## 지금\n옛 기록`);
  const before = legacy.map(name => read(file(name)));
  const record = await run(() => ({ timeline: [line] }));
  assert.equal(record.status, 'done');
  assert.deepEqual(legacy.map(name => read(file(name))), before);
  assert.ok(!existsSync(file('memory/areas')));
  for (const name of legacy.slice(0, 4)) assert.ok(canonicalDirectory(env).includes(name));
});

test('live status refreshes leads and open inbox in place without touching held or personal sections', t => {
  const { env, file } = fixture(t, []);
  const status = file('memory/status.md');
  write(status, '# Personal\nold\n');
  write(file('notes/held.md'), 'deadline');
  const box = openInbox({ env });
  t.after(() => box.close());
  box.add({ title: 'urgent', source: 'user' });
  refreshLiveStatus({ leads: [{ sessionId: 'l', state: 'running', title: 'appointment' }] }, env);
  assert.match(read(status), /appointment[\s\S]*urgent/);
  box.update('S-1', { status: 'done' });
  refreshLiveStatus({ leads: [] }, env);
  assert.match(read(status), /^# Personal\nold/);
  assert.doesNotMatch(read(status), /urgent|appointment/);
  assert.equal(read(file('notes/held.md')), 'deadline');
});

test('large legacy chronicles and work archives do not demand structural maintenance or crowd out practice', async t => {
  const { env, file, run } = fixture(t, []);
  for (const [name, kb] of [['us', 87], ['self', 44], ['user', 40]]) write(file(`memory/${name}.md`), 'x'.repeat(kb * 1024));
  for (let i = 0; i < 18; i++) {
    const label = i < 3 ? `상담 현장에서 알아차리는 단서와 개입을 결정하는 예외 ${i}` : `분야 ${i}`;
    const work = file(`memory/work/domain-${String(i).padStart(2, '0')}.md`);
    write(work, page(label, `practice ${i}`));
    utimesSync(work, now / 1000 - i, now / 1000 - i);
    if (i < 6) write(file(`memory/work/archive/${i}.md`), page(`archived ${i}`, 'x'.repeat(65_000)));
  }
  write(file('memory/areas/archive/old.md'), page('archived area', 'x'.repeat(65_000)));
  const pages = canonicalPages(env);
  assert.equal(pages.length, 21);
  assert.ok(pages.every(p => !p.path.includes('archive/')));
  const directory = canonicalDirectory(env);
  assert.ok([...directory].length <= DIRECTORY_CHARS);
  assert.doesNotMatch(directory, /archive/);
  for (let n = 0; n < 3; n++) assert.ok(directory.includes(pages[n].label), directory);
  for (const at of [now, now + 2 * 86_400_000]) {
    assert.deepEqual(gardenerPlan(env, readDreamState(env)).reasons, []);
    assert.equal((await run(() => assert.fail('quiet legacy night'), { now: () => at })).status, 'noop');
  }
});

test('when an oversized or numerous set of areas is worth keeping, only meaningful growth retriggers it', async t => {
  const { env, run, file } = fixture(t, []);
  write(file(craft), page('긴 이야기', 'x'.repeat(AREA_BYTES)));
  for (let i = 0; i < AREA_LIMIT; i++) write(file(`memory/areas/p${i}.md`), page(`topic ${i}`, `content ${i}`));
  const record = await run(({ plan }) => {
    assert.deepEqual(plan.maintenance.reasons, ['size', 'count']);
    return { maintenance: 'done' };
  });
  assert.equal(record.status, 'done');
  const reasons = () => gardenerPlan(env, readDreamState(env)).reasons;
  assert.deepEqual(reasons(), []);
  assert.equal((await run(() => assert.fail())).status, 'noop');
  appendFileSync(file(craft), 'x'.repeat(REGROWTH_BYTES - 1));
  assert.deepEqual(reasons(), []);
  appendFileSync(file(craft), 'x');
  assert.deepEqual(reasons(), ['size']);
  write(file('memory/areas/one-more.md'), page('more', 'new'));
  assert.deepEqual(reasons(), ['size', 'count']);
});

test('water filling gives equally demanding descriptions the same space, with remainder in rank order', t => {
  const { file, env } = fixture(t, []);
  for (let i = 0; i < AREA_LIMIT; i++) {
    const path = file(`memory/areas/${i}.md`);
    write(path, page(i < 10 ? `${i} ${'🌱'.repeat(100)}` : `짧은 ${i}`, `${i}`));
    utimesSync(path, now / 1000 - i, now / 1000 - i);
  }
  const directory = canonicalDirectory(env);
  const rows = directory.split('\n').filter(row => row.includes('.md: '));
  const lengths = rows.slice(0, 10).map(row => [...row.split(': ')[1]].length);
  assert.deepEqual(lengths, lengths.toSorted((a, b) => b - a));
  assert.ok(lengths[0] - lengths.at(-1) <= 1);
  assert.ok(rows.slice(10).every(row => !row.endsWith('…')));
  assert.equal([...directory].length, DIRECTORY_CHARS);
});

test('quotation marks in prose, inline code, mail, a question, a diary and a reflection are ordinary text', async t => {
  const { env, file, run } = fixture(t);
  const record = await run(({ plan, get, put }) => {
    if (plan.job === 'evidence') {
      put(craft, page('상담', '“재개 신호”라고 부르자. `if (code === "ok")`'));
      put('notes/held.md', 'Reply to "Q4 Invoice"');
      put('memory/to-ask.md', '「공간」이라는 이름은 어때?');
      return { sources: { [craft]: ['t1'] }, scenes: ['t1'], timeline: [line] };
    }
    put(diary, '오늘은 “드디어”라는 말이 떠올랐다.');
    put(resident, get(resident) + '## Our own language\n“좋은 신호”\n');
  });
  assert.equal(record.status, 'done', JSON.stringify(record));
  assert.equal(readDreamState(env).gardener.through, now);
  assert.match(read(file(craft)), /재개 신호/);
  assert.match(read(file(diary)), /드디어/);
  assert.match(read(file('notes/held.md')), /Invoice/);
  assert.match(read(file('memory/to-ask.md')), /공간/);
  assert.match(read(file(resident)), /좋은 신호/);
});

test('fabricated and misattributed words stay out of both resident voice sections in both heading languages', async t => {
  for (const [heading, quote] of [['Words to remember', 'made up'], ['잊으면 안 되는 말들', '그 순간이구나.'],
    ['Words that were unmistakably me', 'made up'], ['내가 나였던 말들', '다칠 위험이 있으면']]) {
    const { file, run } = fixture(t);
    const record = await run(({ plan, get, put }) => {
      if (plan.job === 'evidence') return { scenes: ['t1', 't2'], timeline: [line] };
      put(resident, `${get(resident)}## ${heading}\n- “${quote}”\n`);
    });
    assert.match(record.guarded[0].reason, /Unverified quote/);
    assert.ok(!read(file(resident)).includes(quote));
  }
});

test('entity integrity is local to relative Markdown links and direct Markdown area pages', () => {
  const contents = Buffer.from(page('same', 'same content'));
  const card = 'memory/entities/guide.md';
  const files = new Map([[craft, contents], ['memory/areas/sample.json', contents],
    ['memory/work/sample.before-vaultone-split', contents], ['memory/work/archive/old.md', contents],
    [card, Buffer.from('[mac](/Users/a/doc.md) [web](https://example.test/story.md) [url](file:///path.md) [win](D:\\dev\\repo.md)')]]);
  assert.deepEqual(integrityIssues(files), []);
  files.set(card, Buffer.from('[local](other.md)'));
  files.set('memory/work/another.md', contents);
  assert.match(integrityIssues(files).join('\n'), /Missing entity.*other\.md/);
  assert.match(integrityIssues(files).join('\n'), /Duplicate area/);
});

test('lead completions and notices survive intact as other voices, never as dictation or attributed user words', async t => {
  const report = 'AcornPay ' + '진행 '.repeat(600) + '결제 작업 완료';
  const entries = ['notice', 'message'].map((kind, i) => ({
    id: `m${i}`, parentId: i ? 'm0' : null, type: 'custom_message', customType: SESSION_MESSAGE_TYPE,
    timestamp: new Date(when + i).toISOString(), details: { kind, from: { title: '결제 리드' }, text: i ? '다른 대화' : report },
  }));
  const { run, file } = fixture(t, entries);
  const result = await run(({ plan, turns, cwd, put, get }) => {
    if (plan.job === 'evidence') {
      assert.deepEqual(turns.map(row => row.text), [report, '다른 대화']);
      assert.deepEqual(turns.map(row => row.speaker), ['other', 'other']);
      assert.match(turns[0].who, /결제 리드/);
      write(path.join(cwd, '../out/dictation-terms.jsonl'), JSON.stringify({ term: 'AcornPay', quote: 'AcornPay 진행' }));
      return { timeline: [{ source: 't1', text: '리드가 결제 작업을 마쳤다.' }], scenes: ['t1'] };
    }
    put(resident, get(resident) + '- “결제 작업 완료”');
  });
  assert.equal(result.dictationTerms, undefined);
  assert.match(result.guarded[0].reason, /Unverified quote/);
  assert.match(read(file(daily)), /결제 작업/);
});

test('A reads actual work notes and recall paths, proposes persona updates, B can tend self-reproach without new scenes', async t => {
  const entries = [{ type: 'session', id: 'active' }, ...journal,
    { type: 'custom', customType: NOTE_ENTRY, id: 'n', parentId: 'ok', data: { path: 'now.md', text: '함께 익힌 신호' } }];
  const { env, file, run, calls } = fixture(t, entries);
  writeState({ sessionId: 'active' }, env);
  write(file(craft), page('상담', judgment));
  write(file('prompt/user.md'), '기존 사용자 소개');
  appendFileSync(file(resident), '## Our own language\nI am defective.\n');
  const { MSEARCH_CHANNEL } = segnoSearchEnv(env);
  write(path.join(env.MSEARCH_STATE_DIR, 'recall-log.jsonl'), [1, 2, 3].map(n => JSON.stringify({
    ts: new Date(now - n * 86_400_000).toISOString(), caller: 'cli', hits: [{
      key: `msearch:memory:channel:${MSEARCH_CHANNEL}:practice`, rel_path: 'areas/상담.md', section: 'Now',
    }],
  })).join('\n'));
  const record = await run(({ plan, turns, get, put }) => {
    assert.equal(plan.recall[0].path, craft);
    assert.equal(plan.recall[0].distinctDays, 3);
    if (plan.job === 'evidence') {
      assert.match(read(plan.workNotes), /함께 익힌 신호/);
      put('memory/us.md', page('우리의 배움', '함께 익힌 신호'));
      put('memory/to-ask.md', 'prompt/user.md: 기존 소개를 상담 선생님으로 바꿀까?');
      return { timeline: [line], sources: { 'memory/us.md': ['workNotes', craft] }, tendResident: true };
    }
    assert.deepEqual(turns, []);
    assert.ok(get(plan.recall[0].path).includes(judgment));
    put(resident, get(resident).replace('I am defective.', ''));
  });
  assert.equal(record.status, 'done', JSON.stringify(record));
  assert.deepEqual(calls, ['evidence', 'continuity']);
  assert.equal(read(file('prompt/user.md')), '기존 사용자 소개');
  assert.match(read(file('memory/to-ask.md')), /상담 선생님/);
  assert.match(read(file('memory/us.md')), /함께 익힌 신호/);
  assert.doesNotMatch(read(file(resident)), /defective/);
  assert.match(read(file(resident)), /약속/);
});

test('A sweeps existing personal drafts and due records, preserving facts and a simultaneous B diary append', async t => {
  const { run, file, env } = fixture(t);
  const old = 'memory/2026-06-11.md';
  const targets = ['memory/self.md', 'memory/us.md', 'notes/now.md', diary, old];
  const clean = '속상했다. “그래도 내일 다시 만나자.”\n';
  for (const name of targets) write(file(name), clean + '또 세 번이나 틀렸다.\n');
  const record = await run(({ plan, put, get }) => {
    if (plan.job === 'evidence') {
      assert.ok(plan.cleanup.due);
      assert.deepEqual(plan.cleanup.files.sort(), [old, diary].sort());
      assert.ok(plan.cleanup.backlog.includes('2026-06-11'));
      assert.ok(plan.cleanup.newRange.includes(localDate(when)));
      for (const name of targets) put(name, clean);
      put(craft, page('다음 만남', '내일 다시 만나기로 했다.'));
      return { sources: { [craft]: [old] }, timeline: [line], scenes: ['t1'] };
    }
    put(diary, get(diary) + '\n## 오늘의 장면\n나도 마음이 놓였다.');
  });
  assert.equal(record.status, 'done', JSON.stringify(record));
  for (const name of targets) {
    assert.ok(read(file(name)).includes(clean));
    assert.doesNotMatch(read(file(name)), /세 번/);
  }
  assert.match(read(file(diary)), /마음이 놓였다/);
  assert.equal(readDreamState(env).blocks.cleanup.cleanedBacklogThrough, '2026-06-11');
  assert.equal((await run(() => assert.fail(), { now: () => now + (CADENCE_HOURS.cleanup - 1) * 3_600_000 })).status, 'noop');
});

test('Sunday story uses the week once, keeps follow-ups, and the engine reads new and legacy search exceptions', async t => {
  const { run, file, env } = fixture(t);
  assert.equal((await run(() => ({ timeline: [{ ...line, meta: true }] }))).status, 'done');
  assert.match(read(file(daily)), /^## 20:07 \[메타\]$/m);
  const sundayClock = { now: () => sunday };
  const weekly = `memory/weekly/${isoWeek(sunday)}.md`;
  const searchCase = { name: '면담', query: '말할 때', top_k: 3, expected_any: [{ rel_path: 'us.md', section: 'Story' }] };
  write(file('memory/memory/meta-overrides.json'), JSON.stringify([{ rel_path: 'self.md', section: 'Earlier' }]));
  const record = await run(({ plan, put, turns }) => {
    assert.ok(plan.weekly.due);
    assert.equal(plan.weekly.file, weekly);
    assert.deepEqual(plan.weekly.files, [daily]);
    assert.equal(plan.maintenance.due, false);
    assert.equal(plan.cleanup.due, false);
    assert.deepEqual(plan.raw.daily, []);
    assert.deepEqual(turns, []);
    put(weekly, '## Story\n그 아이의 표정이 바뀌던 날.\n## Watch next week\n다음 만남 준비');
    put('notes/held.md', '다음에 만나면 이어서 이야기하기');
    put('memory/meta-overrides.json', JSON.stringify([{ rel_path: 'us.md', section: '찾기', note: '검색 회고' }]));
    put('memory/search-golden.json', JSON.stringify({ cases: [searchCase] }));
  }, { ...sundayClock, search: query => query === searchCase.query ? searchCase.expected_any : [] });
  assert.equal(record.status, 'done', JSON.stringify(record));
  assert.equal(record.searchHealth.passed, 1);
  assert.match(read(file(weekly)), /Watch next week/);
  assert.match(read(file('notes/held.md')), /이어서/);
  const overrides = loadMetaOverrides(segnoSearchEnv(env).MSEARCH_ROOT);
  assert.equal(metaFlag('self.md', 'Earlier', overrides), '1');
  assert.equal(metaFlag('us.md', '찾기', overrides), '1');
  assert.equal(metaFlag('us.md', '[메타] 기억 검색', overrides), '1');
  assert.equal(metaFlag('us.md', 'Story', overrides), '0');
  assert.equal(readDreamState(env).blocks.weekly.week, isoWeek(sunday));
  assert.equal((await run(() => assert.fail(), sundayClock)).status, 'noop');
});

test('Sunday checks search cases even in a quiet week without calling a model', async t => {
  const { run, file, calls } = fixture(t, []);
  write(file('memory/search-golden.json'), JSON.stringify({ cases: [{ query: 'ghost', expected_empty: true }] }));
  const result = await run(() => assert.fail(), { now: () => sunday, search: () => [] });
  assert.equal(result.searchHealth.passed, 1);
  assert.deepEqual(calls, []);
});

test('mistake sweep permissions stay narrow, even on a night when cleanup is due', async t => {
  const { run, file } = fixture(t);
  const blocked = ['notes/research/interview.md', 'prompt/user.md', 'memory/weekly/2021-W10.md', 'memory/2020-02-03.md',
    'memory/diary/2020-02-03.md', 'memory/other.json', 'memory/work/archive/backup.md'];
  for (const name of blocked) write(file(name), 'original');
  for (let n = 1; n <= 7; n++) write(file(`memory/2026-09-0${n}.md`), 'recent backlog');
  const record = await run(({ put }) => {
    for (const name of blocked) put(name, 'attempt');
    put('notes/new.md', 'not an existing draft');
    return { timeline: [line] };
  });
  assert.equal(record.watermarks, 'held');
  assert.deepEqual(record.refused.sort(), [...blocked, 'notes/new.md'].sort());
  for (const name of blocked) assert.equal(read(file(name)), 'original');
  assert.ok(!existsSync(file('notes/new.md')));
});

test('invalid or destructive search sidecar replacements leave the originals intact', async t => {
  const { run, file } = fixture(t);
  const meta = 'memory/meta-overrides.json', golden = 'memory/search-golden.json';
  write(file(meta), '[{"rel_path":"self.md","section":"Story"}]');
  write(file(golden), '{"cases":[{"query":"where?"}]}');
  const result = await run(({ put }) => {
    put(meta, '[]');
    put(golden, 'not JSON');
    return { timeline: [line] };
  });
  assert.equal(result.guarded.length, 2);
  assert.match(read(file(meta)), /Story/);
  assert.match(read(file(golden)), /where/);
});

test('actual job prompts carry the writing, review, search, persona and sweep contracts', t => {
  const { env } = fixture(t, []);
  const a = composeDreamPrompt({ env, defaultsDir });
  const b = composeDreamPrompt({ env, defaultsDir, job: 'continuity' });
  for (const phrase of ['living prose', 'private shorthand', 'why it mattered', 'commit hashes', 'code identifiers', '[MM-DD]',
    'workNotes', 'recall', 'before-and-after proposal', 'memory/to-ask.md', 'memory/self.md', 'memory/us.md',
    'cleanup.files', 'failure tallies', 'lesson', 'exact quotes', 'real feelings', 'weekly.due', '## Story', '## Watch next week',
    'talk about this later', '[메타]', 'memory/meta-overrides.json', 'memory/search-golden.json', 'expected_any']) {
    assert.ok(a.includes(phrase), phrase);
  }
  assert.match(b, /sweep `MEMORY.md`.*failure tallies.*real emotions/);
  assert.doesNotMatch(a + b, /[—]/);
});

test('the app-made user piece keeps both profile facts without assuming a developer or outgoing drafts', t => {
  const { env, home } = fixture(t, []);
  const source = read(path.join(defaultsDir, 'new/user.pi.md'));
  const text = renderProfile(source, { facts: { callsUser: '선생님', work: '상담' } }, { ...env, RUBATO_COMPANION_MADE_IN_APP: '1' }, 'user');
  assert.match(text, /선생님[\s\S]*상담/);
  assert.doesNotMatch(text, /repositor|business domain|drafts|outsiders|—/i);
  for (const e of [env, { ...env, RUBATO_COMPANION_ID: 'private' }]) {
    const fallback = greetingText('night', home, e);
    assert.match(fallback, /남기고 싶은 순간이 있으면/);
    assert.doesNotMatch(fallback, /일기를 먼저|남긴 뒤/);
  }
});
