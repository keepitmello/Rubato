import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  migrateProposal, mutateProposal, readProposals, readRejectedFingerprints, recordRejectedFingerprint,
  skillProposalsDir, writeProposal,
} from '../proposal-store.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'proposal-store-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(skillProposalsDir(root));
  return root;
}

const legacy = {
  version: 1, id: 'legacy-proposal', status: 'pending', store: 'companion', skillName: 'test-skill',
  kind: 'skill', targetScope: 'user', action: 'create', title: 'test', summary: 'test summary',
  draftContent: 'test', fingerprint: 'test-fingerprint', createdAt: '2026-12-10', evidence: [],
};

test('v1 migration keeps acknowledgments, decisions, and suppression without publishing or assigning a companion', async t => {
  const root = fixture(t);
  const file = id => path.join(skillProposalsDir(root), `${id}.json`);
  for (const status of ['pending', 'rejected', 'approved', 'superseded']) {
    writeFileSync(file(status), JSON.stringify({ ...legacy, status, id: status, kind: 'structural', action: 'note', rejectReason: 'unchanged' }));
  }
  writeFileSync(file('rejected-fingerprints'), JSON.stringify([{ fingerprint: 'prior' }]));
  writeFileSync(file('corrupt'), '{');
  const rows = Object.fromEntries(readProposals(root).map(p => [p.id, p]));
  assert.equal(rows.pending.origin.companionId, undefined);
  assert.equal(rows.pending.state, 'drafted');
  assert.equal(rows.approved.decision.kind, 'acknowledged');
  assert.equal(rows.rejected.decision.reason, 'unchanged');
  assert.equal(rows.superseded.state, 'auto_dismissed');
  assert.equal(JSON.parse(readFileSync(file('pending'))).version, 1);
  const saved = await mutateProposal(root, 'pending', p => ({ ...p, state: 'reviewing' }));
  assert.equal(saved.revision, 2);
  assert.equal(JSON.parse(readFileSync(file('pending'))).version, 2);
  assert.equal((await mutateProposal(root, 'pending', () => undefined)).revision, 2);
  assert.equal(readRejectedFingerprints(root)[0].fingerprint, 'prior');
});

test('concurrent processes keep one draft, every revision and every suppression', async t => {
  const root = fixture(t);
  const module = new URL('../proposal-store.mjs', import.meta.url).href;
  const draft = migrateProposal(legacy);
  await Promise.all(Array.from({ length: 6 }, (_, i) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { writeProposal, mutateProposal, readProposals, recordRejectedFingerprint } from ${JSON.stringify(module)};
    const root = ${JSON.stringify(root)};
    const draft = ${JSON.stringify(draft)};
    await writeProposal(root, { ...draft, id: 'draft-${i}' });
    const [{ id }] = readProposals(root);
    for (let n = 0; n < 5; n++) await mutateProposal(root, id, p => ({ ...p, count: (p.count ?? 0) + 1 }));
    await recordRejectedFingerprint(root, { fingerprint: 'rejection-${i}' });
  `])));
  const rows = readProposals(root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].revision, 31);
  assert.equal(rows[0].count, 30);
  assert.equal(readRejectedFingerprints(root).length, 6);
});

test('duplicate identifiers, suppression, traversal, asynchronous and failed writes cannot replace state', async t => {
  const root = fixture(t);
  const p = migrateProposal(legacy);
  await writeProposal(root, p);
  await recordRejectedFingerprint(root, { fingerprint: 'blocked' });
  assert.equal(await writeProposal(root, { ...p, fingerprint: 'new' }), undefined);
  assert.equal(await writeProposal(root, { ...p, id: 'new', fingerprint: 'blocked' }), undefined);
  for (const id of ['../x', 'rejected-fingerprints', 'other/../../x']) {
    await assert.rejects(writeProposal(root, { ...p, id }), { code: 'bad-id' });
    await assert.rejects(mutateProposal(root, id, () => undefined), { code: 'bad-id' });
  }
  await assert.rejects(mutateProposal(root, p.id, async row => row), TypeError);
  await assert.rejects(mutateProposal(root, p.id, () => { throw Error('failed'); }), /failed/);
  assert.equal(readProposals(root)[0].revision, 1);
  await mutateProposal(root, p.id, row => ({ ...row, state: 'rejected', decision: { at: 'now' } }));
  assert.equal(await writeProposal(root, { ...p, id: 'copy' }), undefined);
  assert.deepEqual(readRejectedFingerprints(root).map(row => row.fingerprint), [p.fingerprint, 'blocked']);
});
