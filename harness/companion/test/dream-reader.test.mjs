import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { COMPANION_ENTRY } from '../companion.mjs';
import { REPLY_TOOL } from '../home.mjs';
import { exportTranscript, segnoSessionFiles } from '../dream/dream.mjs';
import { SESSION_MESSAGE_TYPE } from '../../pi-runtime/features/session-link/message.mjs';

test('Native + AGY: Gardener keeps lead reports and late deliveries, not reviews, tasks, bridge state or other homes', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'companion-reader-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'private');
  const agent = path.join(root, 'agent');
  mkdirSync(home);
  const env = { HOME: root, RUBATO_PI_CODING_AGENT_DIR: agent, RUBATO_COMPANION_HOME: home, RUBATO_COMPANION_ID: 'own' };
  const write = (id, rows, { cwd = home, marker = 'own', dir = 'agy-bridge-sessions' } = {}) => {
    const file = path.join(agent, dir, `${id}.jsonl`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, [{ type: 'session', id, cwd }, { type: 'custom', customType: COMPANION_ENTRY, data: { id: marker } }, ...rows]
      .map(row => JSON.stringify(row)).join('\n'));
    return file;
  };
  const say = (id, text, at) => [
    { type: 'message', message: { role: 'assistant', timestamp: at, content: [{ type: 'toolCall', id, name: REPLY_TOOL, arguments: { text } }] } },
    { type: 'message', message: { role: 'toolResult', timestamp: at + 2, toolCallId: id, isError: false } },
  ];
  const custom = (timestamp, details) => ({ type: 'custom_message', customType: SESSION_MESSAGE_TYPE, timestamp, details });
  const talk = [{ type: 'message', message: { role: 'user', timestamp: 1, content: '내가 한 말' } }];
  const pi = write('native', talk, { dir: 'sessions' });
  write('helper', talk, { marker: 'sibling' });
  write('wrong', talk, { cwd: root });
  write('header', []);
  const agy = write('agy', [
    ...['schedule', 'persona-review', 'dream', 'self-summary'].flatMap(what => [custom(2, { kind: 'wake', what }), ...say(what, '자동', 3)]),
    custom(6, { kind: 'notice', text: '리드 보고', from: { sessionId: 'lead' } }),
    custom(7, { kind: 'channel', text: '메신저 질문', from: { channel: 'telegram', isUser: true } }),
    ...say('delivered', '늦게 보낸 답', 8),
  ]);
  const files = segnoSessionFiles(env);
  assert.deepEqual(files, [agy, pi].sort());
  const before = files.map(file => readFileSync(file));
  const read = (sinceMs, untilMs) => exportTranscript(files, sinceMs, { garden: true, untilMs }).turns.map(turn => turn.text);
  assert.deepEqual(read(0, 9), ['내가 한 말', '리드 보고', '메신저 질문']);
  assert.deepEqual(read(9, 12), [`[${REPLY_TOOL}] 늦게 보낸 답`]);
  assert.deepEqual(read(12, 14), []);
  assert.deepEqual(files.map(file => readFileSync(file)), before);
});
