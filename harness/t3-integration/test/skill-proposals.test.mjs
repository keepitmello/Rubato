import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createMemoryService, handleMemoryRequest } from '../src/memory/service.mjs';
import { migrateProposal, readProposals } from '../../companion/proposal-store.mjs';
import { createSkillProposalsService, hashContent, MANAGED_SKILL_MARKER } from '../src/memory/skill-proposals.mjs';

function makeTemp() {
  return mkdtempSync(path.join(tmpdir(), 'rubato-skill-svc-'));
}

function stageProposal(memoryRoot, proposal) {
  const dir = path.join(memoryRoot, 'skill-proposals');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${proposal.id}.json`), `${JSON.stringify(proposal, null, 2)}\n`, 'utf8');
}

function makeProposal(overrides = {}) {
  const converted = migrateProposal({
    version: 1,
    id: 'sp-20261210-test01',
    status: 'pending',
    kind: 'skill',
    action: 'create',
    store: 'demo',
    skillName: 'release-check',
    targetScope: 'user',
    language: 'ko',
    title: '릴리스 전 점검 절차',
    summary: '검증을 통과한 배포 전 체크리스트를 개인 스킬로 추가합니다.',
    behaviorChange: '배포 전 회귀 테스트 누락을 방지합니다.',
    preservedGuarantees: '수동 태그 푸시 승인 원칙을 유지합니다.',
    baseHash: null,
    draftContent: '---\nname: release-check\ndescription: Pre-release checks\n---\n\n# 릴리스 전 점검\n- 테스트 통과 후에만 태그를 푸시한다.\n',
    evidence: [{
      kind: 'verifier_pass',
      sessionId: 'sess-123',
      timestamp: '2026-12-09T10:00:00.000Z',
      teamRunId: 'team-abc',
      verdict: 'PASS',
      excerpt: 'Independent verifier PASS',
    }],
    fingerprint: 'fp-release-check-1',
    createdAt: '2026-12-10T01:00:00.000Z',
    ...overrides,
  });
  return { ...converted, state: 'ready_for_user', publication: { revision: 1 } };
}

test('approves new user skill, writes atomically, syncs AGY skills, and blocks duplicate approval', async () => {
  const root = makeTemp();
  try {
    const home = path.join(root, 'home');
    const memoryRoot = path.join(home, '.rubato', 'memory');
    const agentsSkillsDir = path.join(home, '.agents', 'skills');
    const synced = [];

    stageProposal(memoryRoot, makeProposal());

    const svc = createMemoryService({
      env: { ...process.env, HOME: home, RUBATO_MEMORY_HOME: memoryRoot },
      skillProposals: {
        agentsSkillsDir,
        allowBundledProposals: false,
        syncAgySkills: async (info) => { synced.push(info); },
      },
    });

    const summaryBefore = await svc.handle('skill-proposals-summary', {});
    assert.equal(summaryBefore.pendingCount, 1);

    const listRes = await svc.handle('skill-proposals', { status: 'pending' });
    assert.equal(listRes.proposals.length, 1);
    assert.equal(listRes.proposals[0].conflict, false);
    assert.ok(listRes.proposals[0].diffLines.some((l) => l.kind === 'add'));

    const approved = await svc.handle('skill-proposal-approve', { id: 'sp-20261210-test01' });
    assert.equal(approved.proposal.status, 'approved');
    assert.equal(approved.syncedAgy, true);
    assert.equal(synced.length, 1);
    assert.equal(synced[0].skillName, 'release-check');

    const written = readFileSync(path.join(agentsSkillsDir, 'release-check', 'SKILL.md'), 'utf8');
    assert.ok(written.includes('name: release-check'));

    const summaryAfter = await svc.handle('skill-proposals-summary', {});
    assert.equal(summaryAfter.pendingCount, 0);

    await assert.rejects(
      () => svc.handle('skill-proposal-approve', { id: 'sp-20261210-test01' }),
      (err) => err.status === 409 && err.code === 'already-decided',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detects on-disk conflict (HTTP 409) even on stale force-overwrite requests', async () => {
  const root = makeTemp();
  try {
    const home = path.join(root, 'home');
    const memoryRoot = path.join(home, '.rubato', 'memory');
    const agentsSkillsDir = path.join(home, '.agents', 'skills');
    const skillFile = path.join(agentsSkillsDir, 'my-skill', 'SKILL.md');
    mkdirSync(path.dirname(skillFile), { recursive: true });

    const original = '---\nname: my-skill\ndescription: Old\n---\n# Old\n';
    const editedLater = '---\nname: my-skill\ndescription: User edited manually\n---\n# Manual edit\n';
    writeFileSync(skillFile, editedLater, 'utf8');

    stageProposal(memoryRoot, makeProposal({
      id: 'sp-conflict-1',
      action: 'update',
      skillName: 'my-skill',
      baseHash: hashContent(original),
      draftContent: '---\nname: my-skill\ndescription: Drafted\n---\n# Drafted\n',
    }));

    const svc = createMemoryService({
      env: { ...process.env, HOME: home, RUBATO_MEMORY_HOME: memoryRoot },
      skillProposals: { agentsSkillsDir, allowBundledProposals: false, syncAgySkills: async () => {} },
    });

    // HTTP request returns 409 with refreshed diff lines and preserves user's manual edit on disk.
    const req = new Request('http://localhost/rubato/memory/skill-proposal-approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'sp-conflict-1' }),
    });
    const res = await handleMemoryRequest(svc, req);
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error.code, 'conflict');
    assert.ok(Array.isArray(body.error.diffLines));
    assert.equal(readFileSync(skillFile, 'utf8'), editedLater);

    await assert.rejects(
      () => svc.handle('skill-proposal-approve', { id: 'sp-conflict-1', forceOverwriteOnConflict: true }),
      { status: 409, code: 'conflict' },
    );
    assert.equal(readFileSync(skillFile, 'utf8'), editedLater);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('treats deletion after drafting an update as a conflict', async () => {
  const root = makeTemp();
  try {
    const home = path.join(root, 'home');
    const memoryRoot = path.join(home, '.rubato', 'memory');
    const agentsSkillsDir = path.join(home, '.agents', 'skills');
    const original = '# Original skill\n';
    const skill = makeProposal({ action: 'update', baseHash: hashContent(original) });
    const skillFile = path.join(agentsSkillsDir, skill.skillName, 'SKILL.md');
    mkdirSync(path.dirname(skillFile), { recursive: true });
    writeFileSync(skillFile, original, 'utf8');
    stageProposal(memoryRoot, skill);
    rmSync(skillFile);

    const svc = createMemoryService({
      env: { ...process.env, HOME: home, RUBATO_MEMORY_HOME: memoryRoot },
      skillProposals: { agentsSkillsDir, allowBundledProposals: false, syncAgySkills: async () => {} },
    });
    const view = await svc.handle('skill-proposal-diff', { id: skill.id });
    assert.equal(view.conflict, true);
    assert.equal(view.currentHash, null);

    await assert.rejects(
      () => svc.handle('skill-proposal-approve', { id: skill.id }),
      (err) => err.status === 409 && err.code === 'conflict',
    );
    assert.equal(existsSync(skillFile), false);

    await assert.rejects(
      () => svc.handle('skill-proposal-approve', { id: skill.id, forceOverwriteOnConflict: true }),
      { status: 409, code: 'conflict' },
    );
    assert.equal(existsSync(skillFile), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('enforces author-only visibility for bundled skills and blocks symlink/Windows-marker overwrites', async () => {
  const root = makeTemp();
  try {
    const home = path.join(root, 'home');
    const memoryRoot = path.join(home, '.rubato', 'memory');
    const agentsSkillsDir = path.join(home, '.agents', 'skills');
    const fakeRepo = path.join(root, 'rubato-repo');
    const bundledSkillDir = path.join(fakeRepo, 'harness', 'skills', 'agent-taskforce');
    mkdirSync(path.join(fakeRepo, '.git'), { recursive: true });
    mkdirSync(bundledSkillDir, { recursive: true });
    mkdirSync(agentsSkillsDir, { recursive: true });

    const bundledOriginal = '---\nname: agent-taskforce\ndescription: Team\n---\n# Original bundled\n';
    writeFileSync(path.join(bundledSkillDir, 'SKILL.md'), bundledOriginal, 'utf8');
    symlinkSync(bundledSkillDir, path.join(agentsSkillsDir, 'agent-taskforce'));

    // Windows managed marker skill.
    const winSkillDir = path.join(agentsSkillsDir, 'keep-simple');
    mkdirSync(winSkillDir, { recursive: true });
    writeFileSync(path.join(winSkillDir, 'SKILL.md'), '---\nname: keep-simple\ndescription: Simple\n---\n# Win\n', 'utf8');
    writeFileSync(path.join(winSkillDir, MANAGED_SKILL_MARKER), JSON.stringify({ managedBy: 'rubato' }), 'utf8');

    stageProposal(memoryRoot, makeProposal({
      id: 'sp-bundled-1',
      action: 'update',
      skillName: 'agent-taskforce',
      targetScope: 'bundled-source',
      baseHash: hashContent(bundledOriginal),
      draftContent: '---\nname: agent-taskforce\ndescription: Team v2\n---\n# Updated bundled\n',
    }));

    stageProposal(memoryRoot, makeProposal({
      id: 'sp-win-managed',
      action: 'update',
      skillName: 'keep-simple',
      targetScope: 'user',
      baseHash: hashContent('---\nname: keep-simple\ndescription: Simple\n---\n# Win\n'),
      draftContent: '---\nname: keep-simple\ndescription: Hacked\n---\n# Hacked\n',
    }));

    // Non-author service: bundled proposals are completely hidden and approval is 403 forbidden.
    const userSvc = createMemoryService({
      env: { ...process.env, HOME: home, RUBATO_MEMORY_HOME: memoryRoot },
      skillProposals: { repoRoot: fakeRepo, agentsSkillsDir, allowBundledProposals: false, syncAgySkills: async () => {} },
    });
    const userList = await userSvc.handle('skill-proposals', { status: 'all' });
    assert.equal(userList.isAuthor, false);
    assert.equal(userList.proposals.length, 0);

    await assert.rejects(
      () => userSvc.handle('skill-proposal-approve', { id: 'sp-bundled-1' }),
      (err) => err.status === 403 && err.code === 'bundled-forbidden',
    );
    await assert.rejects(
      () => userSvc.handle('skill-proposal-approve', { id: 'sp-win-managed' }),
      (err) => err.status === 403,
    );
    assert.equal(readFileSync(path.join(bundledSkillDir, 'SKILL.md'), 'utf8'), bundledOriginal);

    // Author service: sees bundled proposal and can explicitly approve into checkout harness/skills/.
    const authorSvc = createMemoryService({
      env: { ...process.env, HOME: home, RUBATO_MEMORY_HOME: memoryRoot },
      skillProposals: { repoRoot: fakeRepo, agentsSkillsDir, allowBundledProposals: true, syncAgySkills: async () => {} },
    });
    const authorList = await authorSvc.handle('skill-proposals', { status: 'pending' });
    assert.equal(authorList.isAuthor, true);
    assert.ok(authorList.proposals.some((p) => p.id === 'sp-bundled-1' && p.bundled === true));

    const applied = await authorSvc.handle('skill-proposal-approve', { id: 'sp-bundled-1' });
    assert.equal(applied.proposal.status, 'approved');
    assert.ok(readFileSync(path.join(bundledSkillDir, 'SKILL.md'), 'utf8').includes('# Updated bundled'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects proposal, records fingerprint, and handles structural notes without touching files', async () => {
  const root = makeTemp();
  try {
    const home = path.join(root, 'home');
    const memoryRoot = path.join(home, '.rubato', 'memory');
    const agentsSkillsDir = path.join(home, '.agents', 'skills');

    stageProposal(memoryRoot, makeProposal({ id: 'sp-rej-1', fingerprint: 'fp-reject-me' }));
    stageProposal(memoryRoot, makeProposal({
      id: 'sp-struct-1',
      kind: 'structural',
      action: 'note',
      skillName: 'tool-guard',
      draftContent: 'Add mechanical guard in tool executor rather than adding prompt rules.',
      fingerprint: 'fp-struct-1',
    }));

    const svc = createMemoryService({
      env: { ...process.env, HOME: home, RUBATO_MEMORY_HOME: memoryRoot },
      skillProposals: { agentsSkillsDir, allowBundledProposals: false, syncAgySkills: async () => {} },
    });

    const rejected = await svc.handle('skill-proposal-reject', { id: 'sp-rej-1', reason: 'Not needed' });
    assert.equal(rejected.proposal.status, 'rejected');
    const fpList = JSON.parse(readFileSync(path.join(memoryRoot, 'skill-proposals', 'rejected-fingerprints.json'), 'utf8'));
    assert.ok(fpList.some((entry) => entry.fingerprint === 'fp-reject-me'));

    assert.equal(rejected.proposal.decision.reason, 'Not needed');
    await assert.rejects(() => svc.handle('skill-proposal-approve', { id: 'sp-struct-1' }), { code: 'not-skill' });
    assert.equal(existsSync(path.join(agentsSkillsDir, 'tool-guard', 'SKILL.md')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('saves and clears configurable 1st/2nd-stage skill proposal models including AGY Gemini ids', async () => {
  const root = makeTemp();
  try {
    const home = path.join(root, 'home');
    const memoryRoot = path.join(home, '.rubato', 'memory');
    mkdirSync(path.join(home, '.rubato'), { recursive: true });
    writeFileSync(path.join(home, '.rubato', 'rubato.jsonc'), '{ "memory": { "dream": {} } }\n', 'utf8');

    const svc = createMemoryService({
      env: { ...process.env, HOME: home, RUBATO_MEMORY_HOME: memoryRoot },
    });

    await svc.handle('config', {
      skillTriageModels: [{ model: 'agy/main/gemini-4-neon', reasoning: 'low' }],
      skillDraftModels: [{ model: 'openai-codex/gpt-6.2-astra', reasoning: 'high' }],
    });

    const savedText = readFileSync(path.join(home, '.rubato', 'rubato.jsonc'), 'utf8');
    assert.ok(savedText.includes('agy/main/gemini-4-neon'));
    assert.ok(savedText.includes('openai-codex/gpt-6.2-astra'));
    assert.ok(savedText.includes('skill_triage_models'));
    assert.ok(savedText.includes('skill_draft_models'));

    await svc.handle('config', { skillTriageModels: null, skillDraftModels: null });
    const clearedText = readFileSync(path.join(home, '.rubato', 'rubato.jsonc'), 'utf8');
    assert.equal(clearedText.includes('skill_triage_models'), false);
    assert.equal(clearedText.includes('skill_draft_models'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(t, overrides = {}) {
  const home = makeTemp();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const memoryRoot = path.join(home, 'memory');
  const repoRoot = path.join(home, 'rubato');
  const agentsSkillsDir = path.join(home, '.agents', 'skills');
  const service = createSkillProposalsService({ home, memoryRoot, repoRoot, agentsSkillsDir,
    syncAgySkills: async () => {}, allowBundledProposals: false, ...overrides });
  return { home, memoryRoot, repoRoot, agentsSkillsDir, service };
}

test('private, dismissed, and expired reviews do not expose content or accept direct decisions', async t => {
  const { memoryRoot, service } = fixture(t);
  for (const state of ['drafted', 'reviewing', 'auto_resolved', 'auto_dismissed']) {
    const p = { ...makeProposal({ id: `secret-${state}` }), state, review: { expiresAt: '2001-01-01' } };
    stageProposal(memoryRoot, p);
    for (const method of ['diff', 'approve', 'reject']) await assert.rejects(service[method]({ id: p.id }), { status: 404 });
  }
  assert.deepEqual((await service.list()).proposals, []);
  assert.equal((await service.list()).reviewDelayed, true);
  assert.deepEqual(await service.summary(), { pendingCount: 0, newest: null, pendingIds: [], isAuthor: false, reviewDelayed: true });
  stageProposal(memoryRoot, { ...makeProposal({ id: 'secret-reviewing' }), state: 'drafted', review: { error: 'private' } });
  assert.equal((await service.summary()).reviewDelayed, true);
  const ready = makeProposal();
  stageProposal(memoryRoot, ready);
  stageProposal(memoryRoot, { ...ready, id: 'running', state: 'in_progress', action: { sessionId: 's' } });
  const summary = await service.summary();
  assert.equal(summary.pendingCount, 1);
  assert.equal(summary.newest.publication.revision, 1);
  assert.equal(summary.newest.id, ready.id);
  assert.equal((await service.list({ status: 'pending' })).proposals.length, 2);
  assert.equal((await service.diff({ id: 'running' })).action.sessionId, 's');
  await assert.rejects(service.reject({ id: ready.id, revision: 42 }), { code: 'stale-revision' });
});

test('a copied proposal from another device cannot reveal a local skill or authorize a decision', async t => {
  const { memoryRoot, service } = fixture(t, { env: { RUBATO_ENVIRONMENT_ID: 'here' } });
  const p = makeProposal();
  p.origin.environment = 'elsewhere';
  stageProposal(memoryRoot, p);
  stageProposal(memoryRoot, { ...p, id: 'late', state: 'reviewing', review: { error: 'review-delayed' } });
  assert.deepEqual((await service.list()).proposals, []);
  assert.equal((await service.summary()).reviewDelayed, false);
  for (const method of ['diff', 'approve', 'reject']) {
    await assert.rejects(service[method]({ id: p.id }), { status: 404 });
  }
});

test('a changed rule, missing base, managed marker, or linked skill file blocks apply', async t => {
  const { memoryRoot, home, agentsSkillsDir, service } = fixture(t);
  const before = 'Never publish without approval.\n';
  const p = makeProposal({ action: 'update', baseHash: hashContent(before) });
  const dir = path.join(agentsSkillsDir, p.skillName);
  const file = path.join(dir, 'SKILL.md');
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, before);
  stageProposal(memoryRoot, p);
  await assert.rejects(service.approve(p), { code: 'unsafe-draft' });
  stageProposal(memoryRoot, { ...p, target: { ...p.target, baseRevision: null } });
  await assert.rejects(service.approve(p), { code: 'conflict' });
  stageProposal(memoryRoot, { ...p, details: { ...p.details, draft: p.details.draft + before } });
  writeFileSync(path.join(dir, MANAGED_SKILL_MARKER), '{}');
  await assert.rejects(service.approve(p), { status: 403 });
  rmSync(path.join(dir, MANAGED_SKILL_MARKER));
  rmSync(file);
  const outside = path.join(home, 'outside');
  writeFileSync(outside, before);
  symlinkSync(outside, file);
  for (const method of ['diff', 'approve']) await assert.rejects(service[method](p), { status: 403 });
  assert.equal(readFileSync(outside, 'utf8'), before);
  rmSync(file);
  writeFileSync(file, before);
  const applied = await service.approve(p);
  assert.equal(applied.proposal.decision.agySync, 'synced');
  assert.equal(readFileSync(file, 'utf8'), p.details.draft + before);
});

test('approval persists before AGY sync and concurrent decisions cannot reapply', async t => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const { memoryRoot, service } = fixture(t, { syncAgySkills: async () => { await blocked; throw Error('offline'); } });
  const p = makeProposal();
  stageProposal(memoryRoot, p);
  const pending = service.approve(p);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(readProposals(memoryRoot)[0].decision.agySync, 'pending');
  await assert.rejects(service.reject(p), { code: 'already-decided' });
  await assert.rejects(service.approve(p), { code: 'already-decided' });
  release();
  const result = await pending;
  assert.equal(result.syncedAgy, false);
  assert.equal(result.proposal.state, 'approved');
  assert.equal(readProposals(memoryRoot)[0].decision.agySync, 'failed');
});

test('an internal workspace cannot be disguised by changing target type or owner', async t => {
  const { memoryRoot, repoRoot, service, home } = fixture(t);
  mkdirSync(repoRoot);
  const alias = path.join(home, 'alias');
  symlinkSync(repoRoot, alias, 'junction');
  const p = makeProposal({ kind: 'structural', action: 'note' });
  stageProposal(memoryRoot, { ...p, origin: { ...p.origin, workspacePath: alias } });
  assert.equal((await service.summary()).pendingCount, 0);
  assert.deepEqual((await service.list()).proposals, []);
  for (const method of ['approve', 'diff', 'reject']) await assert.rejects(service[method](p), { status: 403 });
});

test('the stock AGY installer links the applied skill but leaves an independent copy alone', async t => {
  for (const occupied of [false, true]) {
    const { home, memoryRoot, service } = fixture(t, { syncAgySkills: undefined });
    const p = makeProposal();
    stageProposal(memoryRoot, p);
    const mirror = path.join(home, '.gemini', 'config', 'skills', p.skillName, 'SKILL.md');
    if (occupied) {
      mkdirSync(path.dirname(mirror), { recursive: true });
      writeFileSync(mirror, 'independent');
    }
    const result = await service.approve(p);
    assert.equal(result.proposal.decision.agySync, occupied ? 'failed' : 'synced');
    assert.equal(readFileSync(mirror, 'utf8'), occupied ? 'independent' : p.details.draft);
  }
});

test('authorization is checked again at apply time, even with an explicit allow flag', async t => {
  const { repoRoot, memoryRoot, service } = fixture(t, { env: {}, allowBundledProposals: true });
  const p = makeProposal({ targetScope: 'bundled-source' });
  stageProposal(memoryRoot, p);
  const git = path.join(repoRoot, '.git');
  mkdirSync(git, { recursive: true });
  mkdirSync(path.join(repoRoot, 'harness', 'skills'), { recursive: true });
  assert.equal((await service.summary()).pendingCount, 1);
  rmSync(git, { recursive: true });
  await assert.rejects(service.approve(p), { code: 'bundled-forbidden' });
  assert.equal((await service.summary()).pendingCount, 0);
  assert.equal(existsSync(path.join(repoRoot, 'harness', 'skills', p.skillName)), false);
});
