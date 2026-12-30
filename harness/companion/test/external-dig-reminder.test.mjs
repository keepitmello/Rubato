import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EXTERNAL_DIG_REMINDER,
  EXTERNAL_DIG_REMINDER_TYPE,
  EXTERNAL_DIG_THRESHOLD,
  classifyExternalDig,
  installExternalDigReminder,
} from '../../pi-runtime/features/companion-home/external-dig-reminder.mjs';

function harness({ home = '/Users/x/.rubato/companion' } = {}) {
  const handlers = {};
  const notices = [];
  const env = { HOME: '/Users/x', RUBATO_COMPANION_HOME: home };
  const pi = {
    on: (name, handler) => (handlers[name] ??= []).push(handler),
    sendMessage: (msg, opts) => notices.push({ msg, opts }),
  };
  installExternalDigReminder(pi, { env });
  let id = 0;
  const ctx = { cwd: home };
  const emit = (name, event) => {
    for (const h of handlers[name] ?? []) h(event, ctx);
  };
  return {
    env,
    notices,
    agentStart: () => emit('agent_start', {}),
    call(toolName, input) {
      const event = { toolCallId: `c${++id}`, toolName, input };
      emit('tool_call', event);
      emit('tool_result', { ...event, isError: false, content: [{ type: 'text', text: 'ok' }] });
    },
  };
}

test('companion home, skills, telegram, and vo-reconcile desk calls are exempt from external-dig reminders', () => {
  const run = harness();
  for (let i = 0; i < 5; i++) {
    run.call('read', { path: `/Users/x/.rubato/companion/notes/item-${i}.md` });
    run.call('read', { path: '/Users/x/.agents/skills/dispatching/SKILL.md' });
    run.call('bash', { command: 'tg read -5305863852 --limit 5' });
    run.call('bash', { command: 'bin/vo-reconcile flex88' });
  }
  assert.equal(run.notices.length, 0);
});

test('1-2 external lookups stay quiet; 3rd in the same turn emits one non-blocking steer reminder', () => {
  const run = harness();
  run.call('read', { path: '/Users/x/Github-repos/hash-game/server/a.ts' });
  run.call('bash', { command: 'rg -n "rtp" /Users/x/Github-repos/hash-game/m4ta-vendor/' });
  assert.equal(run.notices.length, 0, 'under threshold stays quiet');

  run.call('read', { path: '/Users/x/.rubato-pi/agent/sessions/lead.jsonl' });
  assert.equal(run.notices.length, 1);
  assert.equal(run.notices[0].msg.customType, EXTERNAL_DIG_REMINDER_TYPE);
  assert.equal(run.notices[0].msg.content, EXTERNAL_DIG_REMINDER);
  assert.deepEqual(run.notices[0].opts, { triggerTurn: false, deliverAs: 'steer' });
  assert.equal(run.notices[0].msg.details.count, EXTERNAL_DIG_THRESHOLD);

  // Further calls in the same turn do not spam.
  run.call('read', { path: '/Users/x/Github-repos/hash-game/server/b.ts' });
  assert.equal(run.notices.length, 1);

  // Next turn resets.
  run.agentStart();
  run.call('read', { path: '/Users/x/Github-repos/hash-game/server/c.ts' });
  assert.equal(run.notices.length, 1);
});

test('direct ssh commands emit the non-blocking reminder immediately', () => {
  const run = harness();
  assert.equal(classifyExternalDig({ toolName: 'bash', input: { command: 'ssh sgp-casino-01 "systemctl status app"' } }, { env: run.env }), 'remote-ssh');
  run.call('bash', { command: 'ssh sgp-casino-01 "systemctl status app"' });
  assert.equal(run.notices.length, 1);
  assert.equal(run.notices[0].msg.details.kind, 'remote-ssh');
  assert.deepEqual(run.notices[0].opts, { triggerTurn: false, deliverAs: 'steer' });
});
