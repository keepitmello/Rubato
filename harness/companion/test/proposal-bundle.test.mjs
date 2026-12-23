import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { companionPaths, personalPiecePath, PIECE_LIMIT, writeState } from '../companion.mjs';
import { changedDefaultsText, requestedReviewText } from '../control-tower.mjs';
import { applyProposal, decideProposal, listProposals, propose } from '../manage.mjs';
import { companionSettings } from '../settings.mjs';
import { createCompanionMessengerFactories } from '../../pi-runtime/features/companion-messenger/index.mjs';

const defaultsDir = path.resolve(import.meta.dirname, '../../prompts/companion');
const edit = (before, after, piece = 'identity') => ({ label: before, piece, before, after });
function setup(t) {
  const HOME = mkdtempSync(path.join(tmpdir(), 'proposals-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const env = { HOME, RUBATO_COMPANION_HOME: path.join(HOME, 'home') };
  const options = { env, defaultsDir, reviewId: 'review' };
  mkdirSync(companionPaths(env).prompt, { recursive: true });
  const write = (piece, text) => writeFileSync(personalPiecePath(env, piece), text);
  const read = piece => readFileSync(personalPiecePath(env, piece), 'utf8');
  write('identity', 'alpha beta gamma');
  write('soul', 'quiet');
  return { env, options, write, read };
}

test('one turn, one card, replacing only overlapping edits and rejecting decisions from an older revision', t => {
  const { options, read } = setup(t);
  const first = propose(edit('alpha', 'beta'), options);
  const second = propose(edit('gamma', 'last'), options);
  const final = propose({ items: [edit('beta gamma', 'end'), edit('quiet', 'warm', 'soul')] }, options);
  assert.equal(first.id, final.id);
  assert.equal(first.createdAt, final.createdAt);
  assert.deepEqual(final.items.map(item => item.before), ['alpha', 'beta gamma', 'quiet']);
  assert.equal(first.items[0].id, final.items[0].id);
  assert.deepEqual(listProposals(options), [final]);
  for (const applyIds of [second.items.map(item => item.id), [first.items[0].id, first.items[0].id, final.items[2].id]]) {
    assert.throws(() => decideProposal(final.id, { applyIds, declineIds: [] }, options), { code: 'changed' });
  }
  assert.throws(() => applyProposal(first.id, options), { code: 'changed' });
  assert.equal(read('identity'), 'alpha beta gamma');
  const next = propose(edit('alpha', 'another'), { ...options, reviewId: 'later' });
  assert.notEqual(next.id, final.id);
  assert.deepEqual(listProposals(options).find(card => card.id === final.id).items.map(item => item.before), ['beta gamma', 'quiet']);
});

test('a piece uses one snapshot, even when another replacement would duplicate an excerpt', t => {
  const { options, read } = setup(t);
  const { id, items } = propose({ items: [edit('beta', 'B'), edit('alpha', 'beta'), edit('quiet', 'loud', 'soul')] }, options);
  const [a, b, c] = items.map(item => item.id);
  const result = decideProposal(id, { applyIds: [a, b], declineIds: [c], reasons: { [a]: 'never', [c]: '  원문이 좋아  ' } }, options);
  assert.equal(read('identity'), 'beta B gamma\n');
  assert.equal(read('soul'), 'quiet');
  assert.deepEqual(result.items.map(item => [item.status, item.reason]), [['applied', undefined], ['applied', undefined], ['declined', '원문이 좋아']]);
  assert.deepEqual(listProposals(options), [result]);
  assert.throws(() => decideProposal(id, {}, options), { code: 'closed' });
});

test('rejects conflicting, read-only, non-unique and over-limit revisions before replacing an open card', t => {
  const { options, write } = setup(t);
  const old = propose(edit('alpha', 'a'), options);
  for (const items of [[], [edit('alpha', 'x'), edit('pha', 'y')], [edit('alpha', 'x'), edit('a', 'y', 'delivery')],
    [edit('alpha', 'x'.repeat(PIECE_LIMIT / 2)), edit('gamma', 'y'.repeat(PIECE_LIMIT / 2))]]) {
    assert.throws(() => propose({ items }, options), { code: 'invalid' });
  }
  write('identity', 'aaaa');
  assert.throws(() => propose(edit('aaa', 'x'), options), /more than once/);
  assert.deepEqual(listProposals(options), [old]);
});

for (const changed of ['alpha moved', 'alpha beta beta', 'alpha beta' + '.'.repeat(PIECE_LIMIT - 10)]) {
  test(`a changed piece is all stale, another piece still lands (${changed.slice(0, 13)})`, t => {
    const { options, write, read } = setup(t);
    const { id, items } = propose({ items: [edit('alpha', 'alpha!'), edit('beta', 'beta!'), edit('quiet', 'kind', 'soul')] }, options);
    write('identity', changed);
    const result = decideProposal(id, { applyIds: items.map(item => item.id), declineIds: [] }, options);
    assert.deepEqual(result.items.map(item => item.status), ['stale', 'stale', 'applied']);
    assert.equal(read('identity'), changed);
    assert.equal(read('soul'), 'kind\n');
    assert.deepEqual(listProposals(options), [result]);
  });
}

test('both review wakes and the registered tool use one run-scoped bundle without granting apply authority', async t => {
  const { env } = setup(t);
  for (const message of [changedDefaultsText([{ id: 'identity' }, { id: 'soul' }]), requestedReviewText(defaultsDir)])
    assert.equal(message.match(/proposal\.items/g).length, 1);
  writeState({ sessionId: 'S' }, env);
  const sessionLink = { companionSettings: ({ sessionId, reviewId, ...request }) => companionSettings({ sessionId, reviewId, request, env,
    defaultsDir, origin: { kind: 'persona-review' } }) };
  let tool, start;
  createCompanionMessengerFactories({ sessionLink })[0].factory({ registerTool(value) { tool = value; }, on(name, handler) { if (name === 'agent_start') start = handler; } });
  assert.equal(tool.parameters.properties.proposal.properties.items.type, 'array');
  const call = async (proposal, action = 'propose') => (await tool.execute('t', { action, proposal }, null, null,
    { sessionManager: { getSessionId: () => 'S' } })).details;
  start();
  const a = await call(edit('alpha', 'A'));
  const b = await call({ items: [edit('beta', 'B'), edit('quiet', 'warm', 'soul')] });
  assert.equal(a.proposal.id, b.proposal.id);
  assert.equal(b.proposal.items.length, 3);
  start();
  const c = await call(edit('gamma', 'C'));
  assert.notEqual(c.proposal.id, b.proposal.id);
  assert.equal((await call(undefined, 'proposals')).proposals.length, 2);
  await assert.rejects(call(undefined, 'apply-proposal'), { code: 'invalid' });
});
