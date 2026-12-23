import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRolePromptExtension, COMPANION_ROLE } from '../../pi-runtime/features/prompt-rules/role-prompt.mjs';
import { createCompanionAgyProvider, FRESH_COMPANION_WINDOW_SOURCE } from '../../pi-server/src/companion-agy.mjs';
import { SOURCE } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { AREA_LIMIT, DIRECTORY_CHARS, canonicalDirectory } from '../canonicals.mjs';
import { refreshLiveStatus } from '../control-tower.mjs';
import { REPLY_TOOL, localDate } from '../home.mjs';
import { openInbox } from '../inbox.mjs';
import { MEMORY_GUARD, TRANSCRIPT_BUDGET_CHARS, readDreamState, runCompanionDream } from '../dream/dream.mjs';
import { AREA_BYTES, EDIT_LIMIT, freshManual, gardenerPlan, integrityIssues } from '../dream/gardener.mjs';

const defaultsDir = path.resolve(import.meta.dirname, '../../prompts/companion');
const read = file => readFileSync(file, 'utf8');
const write = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const now = new Date(2026, 9, 25, 4, 7).getTime(); // Sunday, deliberately.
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
    getSessionId: () => 'segno', getBranch: () => branch, getEntries: () => branch,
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
    companionId: 'segno', account: { model: 'gemini-4-neon-high' }, sessionManager,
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
    put(craft, page('현장', '“invented”'));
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
  assert.equal(new Date(now).getDay(), 0);
  assert.equal((await run(() => assert.fail())).status, 'noop');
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
