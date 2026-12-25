import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { activateSettlement, recordUserMessage, settlementRow } from '../presentations.mjs';
import { companionSettings } from '../settings.mjs';
import { DEFAULT_SETTINGS, readSettings, writeState } from '../companion.mjs';
import { replaceSystemPrompt } from '../../rubato-pi/src/system-prompt.mjs';
import { localDate } from '../home.mjs';
import { createCompanionHomeFactories } from '../../pi-runtime/features/companion-home/index.mjs';
import { wakeEntry } from '../messenger/test/helpers.mjs';
import { heartbeatText } from '../control-tower.mjs';

function fixture(t) {
  const HOME = mkdtempSync(path.join(tmpdir(), 'first-week-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  return { HOME, RUBATO_COMPANION_HOME: path.join(HOME, 'companion'), RUBATO_COMPANION_ID: 'segno' };
}
const defaultsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../prompts/companion');
const hooks = env => ({ env, skillDirs: [], loadRolePrompt: () => 'Role' });
const guide = /"companion-first-week"/;
const patch = (env, value) => settlementRow(env, { event: 'patch', patch: value });

test('only a pristine built-in home starts the guide, even if state.json was lost', t => {
  for (const file of ['state.json', 'memory/2026-01-01.md', 'memory/MEMORY.md', 'diary/old', 'sessions/old.jsonl', 'prompt/identity.md']) {
    const env = fixture(t);
    const target = path.join(env.RUBATO_COMPANION_HOME, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, '{}');
    assert.equal(activateSettlement(env, []), undefined, file);
    assert.doesNotMatch(replaceSystemPrompt('', 'companion', hooks(env)), guide);
  }
  assert.equal(activateSettlement(fixture(t), [{ companion: true, sessionId: 'previous' }]), undefined);
  const other = { ...fixture(t), RUBATO_COMPANION_ID: 'other', RUBATO_COMPANION_MADE_IN_APP: '1' };
  assert.equal(activateSettlement(other, []), undefined);
  assert.doesNotMatch(replaceSystemPrompt('', 'companion', hooks(other)), guide);
  const env = fixture(t);
  activateSettlement(env, []);
  assert.doesNotMatch(replaceSystemPrompt('', 'lead', hooks(env)), guide);
  assert.equal(DEFAULT_SETTINGS.heartbeat.enabled, true);
  for (const key of ['enabled', 'morning', 'night']) assert.equal(DEFAULT_SETTINGS.greetings[key], true);
});

test('only settlement bookkeeping crosses wake authority, and graduation removes even the pinned catalog entry', async t => {
  const env = fixture(t);
  activateSettlement(env, []);
  writeState({ sessionId: 'S' }, env);
  const before = readSettings(env);
  let pinned;
  const prompt = () => replaceSystemPrompt('', 'companion', { ...hooks(env), pinSkills: read => pinned ??= read() });
  assert.match(prompt(), guide);
  const call = (request, kind = 'wake') => companionSettings({ env, defaultsDir, sessionId: 'S', origin: { kind }, request });
  const change = (settlement, origin) => call({ action: 'settlement', settlement }, origin);
  const initial = (await call({ action: 'show' })).settlement;
  assert.equal(initial.firstChatAt, null);
  assert.ok(Date.parse(initial.activatedAt));
  assert.equal(Object.keys(initial.topics).length, 6);
  await change({ firstGreetingDelivered: true, topics: { style: 'discovered' } });
  await change({ topics: { memory: 'declined' } }, 'app');
  const view = (await call({ action: 'show' })).settlement;
  assert.equal(view.topics.style, 'discovered');
  assert.equal(view.topics.memory, 'declined');
  assert.equal(view.firstGreetingDelivered, true);
  for (const bad of [{ firstChatAt: null }, { graduatedAt: null }, { enabled: true }, { topics: { style: 'done' } },
    { topics: { secrets: 'open' } }, { lastTipDate: '2026-02-30' }, { consecutiveIgnoredTips: -1 }, { guideOptOut: 1 }])
    await assert.rejects(change(bad), { code: 'invalid' });
  await assert.rejects(call({ action: 'change', change: { companion: { enabled: true } } }), { code: 'not-the-user' });
  assert.deepEqual(readSettings(env), before);
  assert.ok((await change({ guideOptOut: true })).settlement.graduatedAt);
  assert.equal('settlement' in await call({ action: 'show' }), false);
  assert.doesNotMatch(prompt(), guide);
  await assert.rejects(change({ guideOptOut: false }), { code: 'invalid' });
});

test('graduation: explicit, last topic, or seven local date boundaries from first chat, not activation', t => {
  for (const reason of ['explicit', 'topics', 'clock']) {
    const env = fixture(t);
    const when = day => new Date(2025, 2, day, 23, 59).getTime();
    const { state } = activateSettlement(env, [], when(1));
    assert.ok(settlementRow(env, { at: when(10) }));
    if (reason === 'explicit') patch(env, { graduate: true });
    if (reason === 'topics') patch(env, { topics: Object.fromEntries(Object.keys(state.topics).map(k => [k, 'declined'])) });
    if (reason === 'clock') {
      recordUserMessage(env, when(10));
      assert.ok(settlementRow(env, { at: when(16) }));
    }
    assert.equal(settlementRow(env, { at: new Date(2025, 2, 17).getTime() }), undefined);
  }
});

test('real message and reply hooks record only visible successes; silent Own Time backoff rolls over once and resets on engagement', async t => {
  const env = fixture(t);
  activateSettlement(env, []);
  const events = {}, tools = {};
  createCompanionHomeFactories({ env })[0].factory({ registerTool: tool => { tools[tool.name] = tool; },
    on: (name, handler) => { events[name] = handler; }, sendMessage() {} });
  const at = Date.now();
  const message = { role: 'user', rubatoOrigin: 'person', content: 'Hi', timestamp: at - 36 * 3_600_000 };
  events.message_start({ message: { ...message, timestamp: 0 } });
  assert.equal(settlementRow(env).state.firstChatAt, null);
  events.message_start({ message });
  assert.equal(settlementRow(env).state.firstChatAt, new Date(message.timestamp).toISOString());
  await assert.rejects(tools.reply.execute('failed', { text: 'Hi', voice: 'only' }));
  assert.equal(settlementRow(env).state.firstGreetingDelivered, false);
  await tools.reply.execute('visible', { text: 'Hi!', urgency: 'silent' });
  assert.equal(settlementRow(env).state.firstGreetingDelivered, true);
  assert.equal(settlementRow(env).state.lastTipDate, null);
  const branch = [wakeEntry('w', 'heartbeat', heartbeatText({ tick: 1, at, action: 'own_time' }))];
  const { writeSettings } = await import('../companion.mjs');
  writeSettings({ heartbeat: { quietHours: { enabled: false } } }, env);
  const tip = text => tools.reply.execute('tip', { text, urgency: 'silent' }, null, null, { sessionManager: { getBranch: () => branch } });
  patch(env, { consecutiveIgnoredTips: 2 });
  await assert.rejects(tip('Not now'), /tips are paused/);
  patch(env, { consecutiveIgnoredTips: 0, lastTipDate: localDate(at) });
  await assert.rejects(tip('Not twice'), /tips are paused/);
  patch(env, { lastTipDate: null });
  await tip('Look?');
  assert.equal(settlementRow(env).state.lastTipDate, localDate(at));
  const tomorrow = at + 26 * 3_600_000;
  for (let i = 0; i < 2; i++) assert.equal(settlementRow(env, { at: tomorrow }).state.consecutiveIgnoredTips, 1);
  events.message_start({ message });
  assert.equal(settlementRow(env).state.consecutiveIgnoredTips, 0);
});
