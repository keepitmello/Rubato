import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCompanionHomeFactories } from '../../pi-runtime/features/companion-home/index.mjs';
import { installModelGuideRuntime, activeSkillReads, MODEL_GUIDE_SKILL, DISPATCH_SKILL } from '../../pi-runtime/features/session-link/model-guide-runtime.mjs';
import {
  LEAD_ROLE_REMINDER,
  LEAD_ROLE_SKILL,
  PIECE_REMINDER,
  PIECE_REMINDER_TYPE,
  PIECE_SKILL,
  installPromptPieceReminder,
} from '../../pi-runtime/features/companion-home/prompt-piece-reminder.mjs';

function home(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-piece-reminder-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'companion');
  for (const sub of ['prompt/lead-roles', 'memory', 'notes']) mkdirSync(path.join(root, sub), { recursive: true });
  for (const file of ['prompt/soul.md', 'prompt/identity.md', 'prompt/lead-roles/demo-role.md', 'memory/MEMORY.md', 'memory/2026-11-27.md', 'notes/a.md'])
    writeFileSync(path.join(root, file), `old ${file}\n`);
  return { root, env: { HOME: dir, RUBATO_COMPANION_HOME: root } };
}

/** The reminder as the runtime installs it: Pi's call and result events, run for real when a shell is the tool. */
function session(env, cwd) {
  const handlers = {};
  const sent = [];
  const pi = {
    on: (name, handler) => (handlers[name] ??= []).push(handler),
    sendMessage: (message, options) => sent.push({ message, options }),
  };
  const sessionManager = {};
  installModelGuideRuntime(pi, { env, companion: true, connected: new Set(['agy']) });
  installPromptPieceReminder(pi, { env });
  let id = 0;
  const emit = (name, event) => (handlers[name] ?? []).map((handler) => handler(event, { cwd, sessionManager })).find(Boolean);
  return {
    sessionManager,
    sent,
    agentEnd: () => emit('agent_end', {}),
    agentStart: () => emit('agent_start', {}),
    /** One tool call: the call event, whatever `run` does, then the result event. Asserts tool_result is never mutated and returns any sent notice content. */
    async call(toolName, input, run = () => {}, isError = false) {
      const beforeSent = sent.length;
      const event = { toolCallId: `c${++id}`, toolName, input };
      emit('tool_call', event);
      await run();
      const patched = emit('tool_result', { ...event, content: [{ type: 'text', text: 'ok' }], isError });
      assert.equal(patched, undefined, 'prompt-piece-reminder must never mutate tool_result.content');
      const newNotices = sent.slice(beforeSent);
      if (newNotices.length === 0) return undefined;
      for (const notice of newNotices) {
        assert.equal(notice.message.customType, PIECE_REMINDER_TYPE);
        assert.equal(notice.message.display, false);
        assert.deepEqual(notice.options, { triggerTurn: false, deliverAs: 'steer' });
      }
      return newNotices.length === 1 ? newNotices[0].message.content : newNotices.map((n) => n.message.content);
    },
  };
}
const patch = (file) => `*** Begin Patch\n*** Update File: ${file}\n@@\n-old\n+new\n*** End Patch`;
const shell = (home, rel) => () => execFileSync("python3", ["-c", `open(${JSON.stringify(path.join(home, rel))}, "a").write("x")`]);

test('own pieces remind prompting-principles, lead-roles remind harness-engineering, tool_result is never mutated, and other files emit none', async (t) => {
  const { root, env } = home(t);
  const run = session(env, root);
  assert.equal(await run.call('apply_patch', { input: patch('prompt/soul.md') }), PIECE_REMINDER);
  const bashPiece = await run.call('bash', { command: 'python3 write soul' }, shell(root, 'prompt/identity.md'));
  assert.equal(bashPiece, PIECE_REMINDER);
  assert.match(readFileSync(path.join(root, 'prompt/identity.md'), 'utf8'), /x$/);
  // Lead-role prompts must route to harness-engineering, never prompting-principles.
  assert.equal(await run.call('bash', { command: 'python3 write lead role' }, shell(root, 'prompt/lead-roles/demo-role.md')), LEAD_ROLE_REMINDER);
  assert.equal(await run.call('bash', { command: 'python3 write resident' }, shell(root, 'memory/MEMORY.md')), PIECE_REMINDER);
  // The same files by the file tools, and the other tools' routes.
  assert.equal(await run.call('edit', { path: path.join(root, 'prompt/user.md') }), PIECE_REMINDER);
  assert.equal(await run.call('write', { path: 'prompt/lead-roles/new-role.md' }), LEAD_ROLE_REMINDER);
  assert.equal(await run.call('companion_settings', { action: 'propose', proposal: { items: [{ piece: 'identity' }] } }), PIECE_REMINDER);
  assert.equal(await run.call('companion_settings', { action: 'propose', proposal: { piece: 'soul', label: '말투', before: 'a', after: 'b' } }), PIECE_REMINDER);
  // Not pieces.
  assert.equal(await run.call('apply_patch', { input: patch('memory/2026-11-27.md') }), undefined);
  assert.equal(await run.call('bash', { command: 'python3 write daily' }, shell(root, 'memory/2026-11-27.md')), undefined);
  assert.equal(await run.call('bash', { command: 'python3 write note' }, shell(root, 'notes/a.md')), undefined);
  assert.equal(await run.call('edit', { path: 'notes/a.md' }), undefined);
  assert.equal(await run.call('bash', { command: 'cat prompt/soul.md' }), undefined, 'reading a piece is not editing it');
  assert.equal(await run.call('companion_settings', { action: 'propose', proposal: { image: '/tmp/a.png', label: '프사' } }), undefined);
  assert.equal(await run.call('companion_settings', { action: 'show', piece: 'soul' }), undefined);
});

test('a run that opened the skill is not reminded; the next run is', async (t) => {
  const { root, env } = home(t);
  const run = session(env, root);
  assert.equal(await run.call('read', { path: '/x/companion/skills/prompting-principles/SKILL.md' }), undefined);
  assert.equal(await run.call('apply_patch', { input: patch('prompt/soul.md') }), undefined);
  run.agentStart();
  assert.equal(await run.call('apply_patch', { input: patch('prompt/soul.md') }), PIECE_REMINDER);
  // A write that only mentions the skill's name has not read it.
  assert.equal(await run.call('bash', { command: 'python3 write mention prompting-principles' }, shell(root, 'prompt/soul.md')), PIECE_REMINDER);

  // Opening prompting-principles does not suppress lead-role harness-engineering reminders, and vice versa.
  run.agentStart();
  assert.equal(await run.call('read', { path: `/x/companion/skills/${PIECE_SKILL}/SKILL.md` }), undefined);
  assert.equal(await run.call('write', { path: 'prompt/lead-roles/new-role.md' }), LEAD_ROLE_REMINDER);
  assert.equal(await run.call('read', { path: `/x/skills/${LEAD_ROLE_SKILL}/SKILL.md` }), undefined);
  assert.equal(await run.call('write', { path: 'prompt/lead-roles/new-role.md' }), undefined);
});

test("the reminder is installed in the companion's own extension, which only a companion session loads", () => {
  const seen = [];
  const [feature] = createCompanionHomeFactories({ env: {} });
  feature.factory({ registerTool() {}, on: (name) => seen.push(name), sendMessage() {} });
  assert.ok(seen.includes('tool_result'));
  assert.match(readFileSync(new URL('../../pi-runtime/features/rubato-components/bootstrap.mjs', import.meta.url), 'utf8'),
    /RUBATO_PI_ROLE === "companion" \? createCompanionHomeFactories/);
});

test('native ACP skill completions inside cwd share the model-guide hook only for this run', async (t) => {
  const { root, env } = home(t);
  const run = session(env, root);
  const hook = Symbol.for('rubato.agy.skillRead');
  const write = () => run.call('companion_settings', { action: 'propose', proposal: { piece: 'identity' } });
  for (const separator of ['/', '\\']) {
    run.agentStart();
    const reads = run.sessionManager[hook];
    const file = (name) => path.join(root, 'skills', name, 'SKILL.md').replaceAll(path.sep, separator);
    assert.equal(await write(), PIECE_REMINDER);
    reads.complete(file(DISPATCH_SKILL));
    const stamp = reads.complete(file(MODEL_GUIDE_SKILL), text => Boolean(text));
    assert.ok(stamp);
    reads.complete(file(`not-${PIECE_SKILL}`));
    reads.complete(`${file(PIECE_SKILL)}.bak`);
    assert.equal(await write(), PIECE_REMINDER);
    assert.equal(reads.complete(file(PIECE_SKILL)), undefined);
    assert.equal(await write(), undefined);
    const state = activeSkillReads(run);
    assert.equal(state.dispatching, true);
    assert.equal(state.modelGuideStamp, stamp);
    run.agentEnd();
    assert.equal(run.sessionManager[hook], undefined);
  }
});

test('Pi read and shell accept Windows skill paths, not similarly named files', async (t) => {
  const { root, env } = home(t);
  const run = session(env, root);
  const file = `C:\\skills\\${PIECE_SKILL}\\SKILL.md`;
  const edit = () => run.call('edit', { path: 'prompt/soul.md' });
  for (const [name, args] of [['read', { path: file }], ['bash', { command: `cat "${file}"` }],
    ['bash', { command: `Get-Content -LiteralPath "${file}"` }], ['bash', { command: `TYPE "${file}"` }]]) {
    run.agentStart();
    await run.call('read', { path: `${file}.bak` });
    await run.call('bash', { command: `type unrelated.txt && echo "${file}"` });
    assert.equal(await edit(), PIECE_REMINDER);
    await run.call(name, args, undefined, true);
    assert.equal(await edit(), PIECE_REMINDER);
    await run.call(name, args);
    assert.equal(await edit(), undefined);
  }
});
