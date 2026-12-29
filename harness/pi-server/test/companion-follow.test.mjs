import test from 'node:test';
import assert from 'node:assert/strict';
import { AWAIT_GRACE_MS, createFollower, FOLLOW_PREVIEW_CHARS, judge, LOST_AFTER_MS, NOTICE_TRIES, noticeText } from '../src/companion-follow.mjs';
import { HANDOFF_RETURN_MAX_CHARS } from '../../pi-runtime/features/prompt-rules/handoff-return.mjs';
import { panelSummary } from '../../companion/panel-summary.mjs';

/** Conversations whose state the test sets; the follower polls them by hand. */
function world() {
  const state = new Map();
  const notices = [];
  let at = 0;
  const follower = (options = {}) => createFollower({ pollMs: 3_600_000, now: () => at,
    inspect: async (id) => {
      if (!state.has(id)) throw Object.assign(new Error('gone'), { code: 'unknown_session' });
      return { ui: [], ...state.get(id) };
    },
    notify: async (companionId, targetId, text) => { notices.push({ companionId, targetId, text }); },
    ...options });
  return { state, notices, follower, tick: (ms) => { at += ms; } };
}

test('panel summarizes only public prose and caps a long line without splitting a surrogate pair', () => {
  assert.equal(panelSummary('## 배포\n\n```html\n<div>A</div>\n```\n| A | B |\n- **결제**   확인 중\n다음'), '결제 확인 중');
  assert.equal(panelSummary('~~~sh\ncat file\n~~~\n<html>\n| a | b |'), null);
  assert.equal(panelSummary('<style>\nbody { margin: 0 }\n</style>\n로그인 오류 수정'), '로그인 오류 수정');
  assert.equal(panelSummary('a' + '🙂'.repeat(100)), 'a' + '🙂'.repeat(94) + '…');
});

test('the panel follows changing activity, the held wait and its result, not the previous answer', async (t) => {
  const w = world();
  let saved = {}, waits = 0, writes = 0;
  const finished = [];
  const store = { load: () => saved, save: records => { saved = structuredClone(records); writes++; }, finished: entry => finished.push(entry) };
  const f = w.follower({ store, awaiting: async () => waits });
  t.after(() => f.close());
  f.follow('lead', 'segno', { final: 'old' });
  const running = async (entryId, text) => {
    w.state.set('lead', { status: 'running', latestAssistant: { entryId, text } });
    await f.poll();
  };
  await running('old', '이전 답');
  assert.equal(saved.lead.summary, undefined);
  await running('a', '**정산** 확인 중');
  assert.equal(saved.lead.summary, '정산 확인 중');
  await running('b', '배포 대조 중\n\n다음');
  assert.equal(saved.lead.summary, '배포 대조 중');
  const before = writes;
  await f.poll();
  assert.equal(writes, before);
  waits = 1;
  w.state.set('lead', { status: 'idle', final: { entryId: 'c', text: '빌드 대기 중' } });
  await f.poll();
  assert.equal(saved.lead.summary, '빌드 대기 중');
  assert.equal(finished.length, 0);
  waits = 0;
  w.state.set('lead', { status: 'idle', final: { entryId: 'd', text: '[빌드](https://example.org) 성공\n\n세부 내용' } });
  await f.poll();
  w.tick(AWAIT_GRACE_MS);
  await f.poll();
  assert.equal(finished[0].summary, '빌드 성공');
  await running('d', '빌드 성공');
  assert.equal(saved.lead.summary, undefined);
  w.state.set('lead', { status: 'error', final: { entryId: 'e', error: 'raw diagnostics' } });
  await f.poll();
  assert.equal(finished[1].summary, null);
});

test('external handoffs retain each parent run across restart and retry notices without dropping them', async (t) => {
  const w = world();
  let saved = {};
  const store = { load: () => saved, save: records => { saved = structuredClone(records); } };
  const first = w.follower({ store });
  first.follow('child', 'parent-a', { key: 'handoff-a', messageId: 'm1', originRunId: 'r1' });
  first.follow('child', 'parent-b', { key: 'handoff-b', messageId: 'm2', originRunId: 'r2' });
  await first.close();
  let fail = true;
  const events = [];
  const restarted = w.follower({ store, followsOn: () => false, noticeTries: Infinity,
    notify: async (parent, child, text, completed, event) => {
      if (fail) throw Error('app queue unavailable');
      events.push({ parent, child, ...event });
    } });
  t.after(() => restarted.close());
  w.state.set('child', { status: 'idle', handoff: 'before', final: { entryId: 'f1', text: 'done' } });
  for (let i = 0; i < NOTICE_TRIES + 1; i++) await restarted.poll();
  assert.deepEqual(restarted.following(), ['child', 'child']);
  fail = false;
  await restarted.poll();
  await restarted.poll();
  assert.deepEqual(events.map(e => [e.parent, e.child, e.originRunId, e.messageId, e.outcome, e.final]),
    [['parent-a', 'child', 'r1', 'm1', 'completed', 'f1'], ['parent-b', 'child', 'r2', 'm2', 'completed', 'f1']]);
  assert.deepEqual(restarted.following(), []);
});

test('a finished turn is told once with its answer; once its runtime unloads idle the conversation is no longer followed', async (t) => {
  const w = world();
  const f = w.follower();
  t.after(() => f.close());
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'running' });
  await f.poll();
  assert.deepEqual(w.notices, []);
  w.state.set('lead', { status: 'idle', final: { entryId: 'e1', text: 'done: fixed' } });
  await f.poll();
  assert.deepEqual(w.notices, [{ companionId: 'segno', targetId: 'lead', text: 'Finished its turn.\n\nIts answer:\ndone: fixed' }]);
  assert.deepEqual(f.following({ ended: true }), ['lead'], 'its loaded runtime may still be woken by its own work');
  await f.poll();
  assert.equal(w.notices.length, 1);
  w.state.set('lead', { status: 'stored', final: { entryId: 'e1', text: 'done: fixed' } });
  await f.poll();
  assert.deepEqual(f.following(), []);
  assert.equal(w.notices.length, 1, 'unloading idle is not an end to tell');
});

test('a lead that ends its turns on background work is told once, with the answer of the turn after the last wait', async (t) => {
  // The 10-22 tgd lead: "waiting for the flush", several woken turns still waiting, then the result.
  const w = world();
  let waits = 0;
  const finished = [];
  let saved = {};
  const store = { load: () => saved, save: (records) => { saved = JSON.parse(JSON.stringify(records)); }, finished: (entry) => finished.push(entry) };
  const f = w.follower({ store, awaiting: async () => waits });
  t.after(() => f.close());
  f.follow('lead', 'segno', { final: null, messageId: 'm1' });
  w.state.set('lead', { status: 'running', handoff: 'before' });
  await f.poll();
  waits = 1;
  w.state.set('lead', { status: 'idle', final: { entryId: 'f1', text: 'waiting for the flush' }, handoff: 'before' });
  await f.poll();
  w.tick(AWAIT_GRACE_MS);
  await f.poll();
  assert.equal(saved.lead.holding, true, 'the hold survives an engine restart');
  // Woken by the job, it waits on another one.
  w.state.set('lead', { status: 'running', final: { entryId: 'f1', text: 'waiting for the flush' }, handoff: 'before' });
  await f.poll();
  w.state.set('lead', { status: 'idle', final: { entryId: 'f2', text: 'still waiting on the control tower' }, handoff: 'before' });
  await f.poll();
  assert.deepEqual(w.notices, [], 'no notice while it waits');
  // The last wait ends: its wake has the grace to start the next turn.
  waits = 0;
  await f.poll();
  w.state.set('lead', { status: 'running', final: { entryId: 'f2', text: 'still waiting on the control tower' }, handoff: 'before' });
  w.tick(AWAIT_GRACE_MS);
  await f.poll();
  w.state.set('lead', { status: 'idle', final: { entryId: 'f3', text: 'the path is fine: it was late' }, handoff: 'before' });
  await f.poll();
  assert.deepEqual(w.notices, [], 'a wait that just ended may still wake it');
  w.tick(AWAIT_GRACE_MS - 1);
  await f.poll();
  assert.deepEqual(w.notices, []);
  w.tick(1);
  await f.poll();
  await f.poll();
  assert.deepEqual(w.notices.map((n) => n.text), ['Finished its turn.\n\nIts answer:\nthe path is fine: it was late']);
  assert.deepEqual(finished.map((entry) => entry.outcome), ['completed']);
});

test('a lead that ends its turn with nothing left to wait on is told at once', async (t) => {
  const w = world();
  const asked = [];
  const f = w.follower({ awaiting: async (id) => { asked.push(id); return 0; } });
  t.after(() => f.close());
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'running' });
  await f.poll();
  assert.deepEqual(asked, [], 'only an ended turn asks what it waits on');
  w.state.set('lead', { status: 'idle', final: { entryId: 'f1', text: 'done' } });
  await f.poll();
  assert.deepEqual(w.notices.map((n) => n.text), ['Finished its turn.\n\nIts answer:\ndone']);
});

test('a stop is told at once even while background work is left', async (t) => {
  const w = world();
  const f = w.follower({ awaiting: async () => 2 });
  t.after(() => f.close());
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'idle', final: { entryId: 'f1', text: 'half', stopReason: 'aborted' } });
  await f.poll();
  assert.deepEqual(w.notices.map((n) => n.text), ['Was stopped before finishing.\n\nIts last words:\nhalf']);
});

test('a lead whose runtime goes away while it waits on background work is told so, with its last words', async (t) => {
  const w = world();
  let waits = 1;
  const finished = [];
  const f = w.follower({ awaiting: async () => waits, store: { load: () => ({}), save: () => {}, finished: (entry) => finished.push(entry) } });
  t.after(() => f.close());
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'idle', final: { entryId: 'f1', text: 'waiting on the build' } });
  await f.poll();
  waits = null;
  w.state.set('lead', { status: 'stored', final: { entryId: 'f1', text: 'waiting on the build' } });
  await f.poll();
  assert.deepEqual(w.notices.map((n) => n.text), [noticeText('lost-waiting', { final: { text: 'waiting on the build' } })]);
  assert.match(w.notices[0].text, /^Stopped while waiting on background work/);
  assert.deepEqual(f.following(), []);
  assert.deepEqual(finished.map((entry) => entry.outcome), ['lost']);
});

test('a lead followed on after its end tells a later end once', async (t) => {
  const w = world();
  const f = w.follower();
  t.after(() => f.close());
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'idle', final: { entryId: 'f1', text: 'done' } });
  await f.poll();
  w.state.set('lead', { status: 'running', final: { entryId: 'f1', text: 'done' } });
  await f.poll();
  w.state.set('lead', { status: 'idle', final: { entryId: 'f2', text: 'one more thing' } });
  await f.poll();
  await f.poll();
  assert.deepEqual(w.notices.map((n) => n.text), ['Finished its turn.\n\nIts answer:\ndone', 'Finished its turn.\n\nIts answer:\none more thing']);
});

test('a conversation not followed on (another companion) is told once and let go; one saved as ended is dropped untold', async (t) => {
  const w = world();
  let saved = { peer: { companionId: 'roo', base: { final: 'p0', waiting: false, ui: [] }, started: false, since: 0, ended: true, skip: 0 } };
  const store = { load: () => saved, save: (records) => { saved = JSON.parse(JSON.stringify(records)); } };
  const f = w.follower({ store, followsOn: (id) => !['segno', 'peer'].includes(id) });
  t.after(() => f.close());
  w.state.set('peer', { status: 'idle', final: { entryId: 'p1', text: 'woken by a notice' } });
  await f.poll();
  assert.deepEqual(w.notices, [], 'a later turn of a companion is not told');
  assert.deepEqual(saved, {});
  f.follow('segno', 'roo', { final: 's0', messageId: 'm1' });
  w.state.set('segno', { status: 'idle', final: { entryId: 's1', text: 'hi Roo' }, handoff: 'before' });
  await f.poll();
  assert.deepEqual(w.notices.map((n) => n.text), ['Finished its turn.\n\nIts answer:\nhi Roo']);
  assert.deepEqual(f.following(), []);
  w.state.set('segno', { status: 'idle', final: { entryId: 's2', text: '.' } });
  await f.poll();
  assert.equal(w.notices.length, 1);
});

test('a lead followed on after its end is told lost when its runtime goes away mid-turn', async (t) => {
  const w = world();
  const f = w.follower();
  t.after(() => f.close());
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'idle', final: { entryId: 'f1', text: 'waiting' } });
  await f.poll();
  w.state.set('lead', { status: 'running', final: { entryId: 'f1', text: 'waiting' } });
  await f.poll();
  w.state.set('lead', { status: 'stored', final: { entryId: 'f1', text: 'waiting' } });
  await f.poll();
  w.tick(LOST_AFTER_MS);
  await f.poll();
  assert.deepEqual(w.notices.map((n) => n.text), ['Finished its turn.\n\nIts answer:\nwaiting', noticeText('lost', {})]);
  assert.deepEqual(f.following(), []);
});

test('new work handed to a lead followed on after its end is a new handoff', async (t) => {
  const w = world();
  let saved = {};
  const f = w.follower({ store: { load: () => saved, save: (records) => { saved = JSON.parse(JSON.stringify(records)); } } });
  t.after(() => f.close());
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'idle', final: { entryId: 'f1', text: 'first' } });
  await f.poll();
  w.tick(5000);
  f.follow('lead', 'segno', { final: 'f1', messageId: 'm2' });
  assert.deepEqual([saved.lead.ended, saved.lead.since, saved.lead.messageId, saved.lead.base.final], [undefined, 5000, 'm2', 'f1']);
  await f.poll();
  assert.equal(w.notices.length, 1, 'the end already told is not told again');
});

test('a stop, an error and a question to the user are each told as what they are', async (t) => {
  const w = world();
  const f = w.follower();
  t.after(() => f.close());
  for (const id of ['stopped', 'failed', 'asking', 'crashed']) f.follow(id, 'segno');
  w.state.set('stopped', { status: 'idle', final: { entryId: 's', text: 'half', stopReason: 'aborted' } });
  w.state.set('failed', { status: 'idle', final: { entryId: 'f', text: '', stopReason: 'error' } });
  w.state.set('asking', { status: 'waiting', latestAssistant: { entryId: 'q', text: 'Deploy now?' }, latestTool: { name: 'ask' } });
  w.state.set('crashed', { status: 'error' });
  await f.poll();
  const text = Object.fromEntries(w.notices.map((notice) => [notice.targetId, notice.text]));
  assert.equal(text.stopped, 'Was stopped before finishing.\n\nIts last words:\nhalf');
  assert.equal(text.failed, 'Ended with an error. No cause was recorded.');
  assert.equal(text.asking, 'Is waiting for the user to answer it (ask).\n\nWhat it said:\nDeploy now?');
  assert.equal(text.crashed, 'Ended with an error. No cause was recorded.');
  assert.deepEqual(f.following({ ended: false }), ['asking'], 'a question is not the end: its turn goes on once the user answers');
  assert.deepEqual(f.following({ ended: true }).sort(), ['failed', 'stopped'], 'a runtime that errored is not followed on');
  await f.poll();
  assert.equal(w.notices.length, 4, 'the same question is not told twice');
  w.state.set('asking', { status: 'idle', final: { entryId: 'a', text: 'deployed' } });
  await f.poll();
  assert.equal(w.notices.at(-1).text, 'Finished its turn.\n\nIts answer:\ndeployed');
});

test('work handed to a conversation mid-turn waits for the turn after the current one', async (t) => {
  const w = world();
  const f = w.follower();
  t.after(() => f.close());
  w.state.set('lead', { status: 'running', final: { entryId: 'old', text: 'old' } });
  f.follow('lead', 'segno', { final: 'old', busy: true });
  w.state.set('lead', { status: 'idle', final: { entryId: 'current', text: 'its own turn' } });
  await f.poll();
  assert.deepEqual(w.notices, []);
  w.state.set('lead', { status: 'idle', final: { entryId: 'mine', text: 'my work' } });
  await f.poll();
  assert.match(w.notices[0].text, /my work/);
});

test('a runtime that went away mid-turn and stays away is told as stopped; a deleted conversation is dropped quietly', async (t) => {
  const w = world();
  const f = w.follower();
  t.after(() => f.close());
  f.follow('lead', 'segno');
  f.follow('deleted', 'segno');
  w.state.set('lead', { status: 'running' });
  await f.poll();
  w.state.set('lead', { status: 'stored' });
  await f.poll();
  w.tick(LOST_AFTER_MS - 1);
  await f.poll();
  assert.deepEqual(w.notices.map((n) => n.targetId), []);
  w.tick(1);
  await f.poll();
  assert.deepEqual(w.notices.map((n) => [n.targetId, n.text]), [['lead', noticeText('lost', {})]]);
  assert.deepEqual(f.following(), []);
});

test('what is followed survives a restart through the store, and a notice that cannot be delivered is retried, then dropped', async (t) => {
  const w = world();
  let saved = {};
  const store = { load: () => saved, save: (records) => { saved = JSON.parse(JSON.stringify(records)); } };
  const first = w.follower({ store });
  first.follow('lead', 'segno');
  await first.close();
  assert.deepEqual(Object.keys(saved), ['lead']);

  let fails = 0;
  const second = w.follower({ store, notify: async () => { fails++; throw new Error('segno is loading'); }, onError: () => {} });
  t.after(() => second.close());
  w.state.set('lead', { status: 'idle', final: { entryId: 'e', text: 'done' } });
  for (let i = 0; i < NOTICE_TRIES; i++) await second.poll();
  assert.equal(fails, NOTICE_TRIES);
  assert.deepEqual(second.following(), []);
  assert.deepEqual(saved, {});
});

test('judge waits while the turn runs', () => {
  const record = { base: { final: null, waiting: false, ui: [] }, skip: 0 };
  assert.equal(judge(record, { status: 'running', ui: [], final: { entryId: 'x' } }, 0), undefined);
  assert.equal(judge(record, { status: 'idle', ui: [] }, 0), undefined);
});

test('a lead that dies mid-turn with the engine is reported lost by the next engine', async () => {
  const w = world();
  let saved = {};
  const store = { load: () => JSON.parse(JSON.stringify(saved)), save: (records) => { saved = JSON.parse(JSON.stringify(records)); } };
  const before = w.follower({ store });
  before.follow('lead', 'segno');
  w.state.set('lead', { status: 'running' });
  await before.poll();
  assert.equal(saved.lead.started, true, 'seeing the turn run is saved');
  // The engine is killed: no close(), and the lead's runtime died with it.
  w.state.set('lead', { status: 'stored' });
  const after = w.follower({ store });
  await after.poll();
  w.tick(LOST_AFTER_MS);
  await after.poll();
  await after.close();
  assert.deepEqual(w.notices.map((notice) => [notice.targetId, notice.text]), [['lead', noticeText('lost', {})]]);
  assert.deepEqual(after.following(), []);
});

test('work handed to a busy lead whose turn is then stopped or fails is told at once: the held message starts no turn', async () => {
  for (const [stopReason, outcome] of [['aborted', 'Was stopped before finishing.'], ['error', 'Ended with an error.']]) {
    const w = world();
    const f = w.follower();
    w.state.set('lead', { status: 'running', final: { entryId: 'old', text: 'old' } });
    f.follow('lead', 'segno', { final: 'old', busy: true });
    w.state.set('lead', { status: 'idle', final: { entryId: 'cur', text: 'half', stopReason } });
    await f.poll();
    await f.close();
    assert.equal(w.notices.length, 1, stopReason);
    assert.match(w.notices[0].text, new RegExp(`^${outcome.replace('.', '\\.')}`));
  }
});

test('work handed to a busy lead is told when the turn that read it ends, even when both turns end between two looks', async () => {
  // The lead's transcript in write order; the inspector says where the handoff message stands
  // relative to the newest final, as session-link does from the file.
  const transcript = [];
  let status = 'running';
  const notices = [];
  const f = createFollower({ pollMs: 3_600_000,
    inspect: async (_id, record) => {
      const final = transcript.findLast((entry) => entry.final);
      const message = transcript.findIndex((entry) => entry.messageId === record.messageId);
      return { status, ui: [], ...(final ? { final, handoff: message >= 0 && message < transcript.indexOf(final) ? 'before' : 'after' } : {}) };
    },
    notify: async (_companion, _target, text) => { notices.push(text); } });
  transcript.push({ entryId: 'old', final: true, text: 'earlier' });
  f.follow('lead', 'segno', { final: 'old', busy: true, messageId: 'm1' });
  // The current turn ends; the held message is not written yet: not the handed work.
  transcript.push({ entryId: 'f1', final: true, text: 'the turn it was in' });
  status = 'idle';
  await f.poll();
  assert.deepEqual(notices, []);
  // The message is written, its turn runs and ends — all before the next look.
  transcript.push({ entryId: 'msg', messageId: 'm1' }, { entryId: 'f2', final: true, text: 'handed work done' });
  await f.poll();
  assert.deepEqual(notices, ['Finished its turn.\n\nIts answer:\nhanded work done']);
  assert.deepEqual(f.following({ ended: false }), []);
  await f.close();
});

test('a handed message written after a stopped turn, with no turn of its own, is told as stopped', async () => {
  const notices = [];
  const f = createFollower({ pollMs: 3_600_000,
    inspect: async () => ({ status: 'idle', ui: [], final: { entryId: 'f1', text: 'half', stopReason: 'aborted' }, handoff: 'after' }),
    notify: async (_companion, _target, text) => { notices.push(text); } });
  f.follow('lead', 'segno', { final: 'old', busy: true, messageId: 'm1' });
  await f.poll();
  await f.close();
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^Was stopped before finishing\./);
});

test('the follower records when work was handed over, that a lead asked the user, and what finished', async () => {
  const w = world();
  const finished = [];
  let saved = {};
  const store = { load: () => saved, save: (records) => { saved = JSON.parse(JSON.stringify(records)); }, finished: (entry) => finished.push(entry) };
  const f = w.follower({ store });
  w.tick(5000);
  f.follow('lead', 'segno');
  assert.equal(saved.lead.since, 5000);
  // A question asked mid-turn: the turn still reads running, the runtime holds it unanswered.
  w.state.set('lead', { status: 'running', title: 'Deploy', cwd: '/w/ops', ui: ['q1'], pending: ['q1'] });
  await f.poll();
  assert.equal(saved.lead.asked, true, 'asked the user');
  await f.poll();
  assert.equal(saved.lead.asked, true, 'still unanswered on the next look');
  w.state.set('lead', { status: 'running', title: 'Deploy', cwd: '/w/ops', ui: ['q1'], pending: [] });
  await f.poll();
  assert.equal(saved.lead.asked, undefined, 'answered: nothing pending');
  w.state.set('lead', { status: 'idle', title: 'Deploy', cwd: '/w/ops', final: { entryId: 'e1', text: 'deployed' }, ui: ['q1'], pending: [] });
  w.tick(1000);
  await f.poll();
  await f.close();
  assert.deepEqual(finished, [{ sessionId: 'lead', outcome: 'completed', summary: 'deployed', at: 6000, since: 5000, title: 'Deploy', cwd: '/w/ops' }]);
});

test('a handed message whose runtime unloads while handoff still reads after is told as lost instead of hanging forever', async () => {
  const w = world();
  const f = w.follower();
  f.follow('lead', 'segno', { final: null, busy: true, messageId: 'm-steer' });
  w.state.set('lead', { status: 'running', final: { entryId: 'f1', text: 'done', stopReason: 'stop' }, handoff: 'after' });
  await f.poll();
  w.state.set('lead', { status: 'stored', final: { entryId: 'f1', text: 'done', stopReason: 'stop' }, handoff: 'after' });
  await f.poll();
  assert.deepEqual(w.notices, [], 'waits LOST_AFTER_MS before declaring lost');
  w.tick(LOST_AFTER_MS);
  await f.poll();
  await f.close();
  assert.deepEqual(w.notices.map((notice) => notice.text), [noticeText('lost', {})]);
  assert.deepEqual(f.following(), []);
});

test('handoffOrderInTranscript recognizes steered AGY messages recorded before final even when custom_message is appended after final', async () => {
  const { handoffOrderInTranscript } = await import('../src/session-link.mjs');
  const steeredBeforeFinal = [
    JSON.stringify({ type: 'custom', customType: 'rubato.companion-agy-session', data: { steeredMessageIds: ['m1'] } }),
    JSON.stringify({ type: 'message', id: 'f1', message: { role: 'assistant', stopReason: 'stop' } }),
    JSON.stringify({ type: 'custom_message', customType: 'rubato-session-message', details: { messageId: 'm1' } }),
  ].join('\n');
  assert.equal(handoffOrderInTranscript(steeredBeforeFinal, 'm1', 'f1'), 'before');
  assert.equal(handoffOrderInTranscript(steeredBeforeFinal, 'm2', 'f1'), 'after');

  const steeredAfterFinal = [
    JSON.stringify({ type: 'message', id: 'f1', message: { role: 'assistant', stopReason: 'stop' } }),
    JSON.stringify({ type: 'custom', customType: 'rubato.companion-agy-session', data: { steeredMessageIds: ['m1'] } }),
  ].join('\n');
  assert.equal(handoffOrderInTranscript(steeredAfterFinal, 'm1', 'f1'), 'after');
});

test('a runtime lost mid-turn is still told as lost when the inspector reports pending questions', async () => {
  const w = world();
  const f = w.follower();
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'running', pending: [] });
  await f.poll();
  w.state.set('lead', { status: 'stored', pending: [] });
  await f.poll();
  w.tick(LOST_AFTER_MS);
  await f.poll();
  await f.close();
  assert.deepEqual(w.notices.map((notice) => notice.text), [noticeText('lost', {})]);
});

test('while the companion is turned off a lead ending does not wake it: the notice waits and goes once it is on', async (t) => {
  const w = world();
  let off = true;
  const f = w.follower({ store: { load: () => ({}), save: () => {}, paused: () => off } });
  t.after(() => f.close());
  f.follow('lead', 'segno');
  w.state.set('lead', { status: 'running' });
  await f.poll();
  w.state.set('lead', { status: 'idle', final: { entryId: 'e1', text: 'done' } });
  await f.poll();
  await f.poll();
  assert.deepEqual(w.notices, [], 'off: nothing delivered, nothing counted as a failure');
  assert.deepEqual(f.following(), ['lead']);
  off = false;
  await f.poll();
  assert.deepEqual(w.notices.map((notice) => notice.text), ['Finished its turn.\n\nIts answer:\ndone']);
});

test('the notice says how a lead\'s goal ended: done, blocked with its reason, or paused by a stop; an active goal adds nothing', () => {
  const final = { text: 'all green' };
  assert.equal(noticeText('completed', { final, goal: { status: 'complete' } }), 'Finished its turn.\n\nIts answer:\nall green\n\nGoal complete: the lead called it achieved.');
  assert.equal(noticeText('completed', { final, goal: { status: 'blocked', reason: 'registry down' } }), 'Finished its turn.\n\nIts answer:\nall green\n\nGoal blocked: registry down.');
  assert.match(noticeText('stopped', { final, goal: { status: 'paused' } }), /\n\nGoal paused: its turn was stopped, so it does not continue by itself until you send it a message\.$/);
  assert.equal(noticeText('completed', { final, goal: { status: 'active' } }), 'Finished its turn.\n\nIts answer:\nall green');
  assert.equal(noticeText('completed', { final }), 'Finished its turn.\n\nIts answer:\nall green');
});

test('a conversation let go gives back what inspecting it held, once no other handoff still follows it', async () => {
  const w = world();
  const released = [];
  const f = w.follower({ followsOn: () => false, release: (id) => released.push(id) });
  f.follow('child', 'parent-a', { key: 'a', messageId: 'm1' });
  f.follow('child', 'parent-b', { key: 'b', messageId: 'm2' });
  f.follow('other', 'parent-a', { messageId: 'm3' });
  w.state.set('child', { status: 'idle', handoff: 'before', final: { entryId: 'f1', text: 'done' } });
  w.state.set('other', { status: 'running' });
  await f.poll();
  assert.deepEqual(f.following(), ['other']);
  assert.deepEqual(released, ['child'], 'released once, after its last handoff');
  await f.close();
  assert.deepEqual(released, ['child', 'other'], 'closing gives back the rest');
});

test('FOLLOW_PREVIEW_CHARS caps companion-follow inline previews at 1200 chars and covers HANDOFF_RETURN_MAX_CHARS', () => {
  assert.equal(FOLLOW_PREVIEW_CHARS, 1200);
  assert.ok(
    FOLLOW_PREVIEW_CHARS >= HANDOFF_RETURN_MAX_CHARS,
    `FOLLOW_PREVIEW_CHARS (${FOLLOW_PREVIEW_CHARS}) must be >= HANDOFF_RETURN_MAX_CHARS (${HANDOFF_RETURN_MAX_CHARS})`,
  );
});

test('followsOn receives the record so owned leads stay followed while non-owned sessions drop after one notice and can be re-followed on resend', async (t) => {
  const w = world();
  let saved = {
    staleUser: { companionId: 'segno', base: { final: 'u0', waiting: false, ui: [] }, started: false, since: 0, ended: true, skip: 0 },
  };
  const store = { load: () => saved, save: (records) => { saved = structuredClone(records); } };
  const f = w.follower({ store, followsOn: (_id, record) => record?.owned === true });
  t.after(() => f.close());

  // Stale ended non-owned record from an older engine drops untold on first poll.
  w.state.set('staleUser', { status: 'idle', final: { entryId: 'u1', text: 'user kept chatting' } });
  await f.poll();
  assert.deepEqual(w.notices, []);
  assert.equal(saved.staleUser, undefined);

  // Non-owned session: notified once, dropped, later user turns ignored, re-notified on next send.
  f.follow('user-chat', 'segno', { final: 'c0', messageId: 'm1' });
  assert.equal(saved['user-chat'].owned, undefined);
  w.state.set('user-chat', { status: 'idle', final: { entryId: 'c1', text: 'first reply' }, handoff: 'before' });
  await f.poll();
  assert.deepEqual(w.notices.map((n) => [n.targetId, n.text]), [['user-chat', 'Finished its turn.\n\nIts answer:\nfirst reply']]);
  assert.deepEqual(f.following(), []);
  assert.equal(saved['user-chat'], undefined);
  w.state.set('user-chat', { status: 'idle', final: { entryId: 'c2', text: 'later user turn' } });
  await f.poll();
  assert.equal(w.notices.length, 1);

  f.follow('user-chat', 'segno', { final: 'c2', messageId: 'm2' });
  w.state.set('user-chat', { status: 'idle', final: { entryId: 'c3', text: 'second reply' }, handoff: 'before' });
  await f.poll();
  assert.equal(w.notices.length, 2);
  assert.match(w.notices[1].text, /second reply/);
  assert.deepEqual(f.following(), []);
  w.state.set('user-chat', { status: 'idle', final: { entryId: 'c4', text: 'another user turn' } });
  await f.poll();
  assert.equal(w.notices.length, 2);

  // Owned lead: keeps owned across turns and same-companion follow-ups, but never leaks to another companion.
  f.follow('lead', 'segno', { owned: true });
  assert.equal(saved.lead.owned, true);
  w.state.set('lead', { status: 'idle', final: { entryId: 'l1', text: 'lead done' } });
  await f.poll();
  assert.equal(w.notices.length, 3);
  assert.deepEqual(f.following({ ended: true }), ['lead']);
  assert.equal(saved.lead.owned, true);
  w.state.set('lead', { status: 'idle', final: { entryId: 'l2', text: 'lead follow-up' } });
  await f.poll();
  assert.equal(w.notices.length, 4);
  assert.match(w.notices[3].text, /lead follow-up/);

  f.follow('lead', 'segno', { final: 'l2', messageId: 'm3' });
  assert.equal(saved.lead.owned, true, 'same companion keeps ownership on follow-up send');
  f.follow('lead', 'roo', { final: 'l2', messageId: 'm4' });
  assert.equal(saved.lead.owned, undefined, 'another companion does not inherit ownership');
});

test('finishing a one-shot notice does not drop a second send to the same chat', async (t) => {
  const w = world();
  const delivered = [];
  const started = Promise.withResolvers();
  const ack = Promise.withResolvers();
  const f = w.follower({ followsOn: () => false, notify: async (_companion, _target, _text, _current, event) => {
    delivered.push([event.messageId, event.final]);
    if (event.messageId === 'm1') {
      started.resolve();
      await ack.promise;
    }
  } });
  t.after(() => f.close());
  f.follow('chat', 'segno', { messageId: 'm1' });
  w.state.set('chat', { status: 'idle', final: { entryId: 'reply1', text: 'first result' }, handoff: 'before' });
  const first = f.poll();
  await started.promise;
  f.follow('chat', 'segno', { messageId: 'm2', final: 'reply1' });
  ack.resolve();
  await first;
  w.state.set('chat', { status: 'idle', final: { entryId: 'reply2', text: 'second result' }, handoff: 'before' });
  await f.poll();
  assert.deepEqual(delivered, [['m1', 'reply1'], ['m2', 'reply2']]);
  assert.deepEqual(f.following(), []);
});
