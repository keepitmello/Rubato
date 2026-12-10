import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createMemoryService, handleMemoryRequest } from '../src/memory/service.mjs';
import { hashContent, MANAGED_SKILL_MARKER } from '../src/memory/skill-proposals.mjs';

function makeTemp() {
  return mkdtempSync(path.join(tmpdir(), 'rubato-skill-svc-'));
}

function stageProposal(memoryRoot, proposal) {
  const dir = path.join(memoryRoot, 'skill-proposals');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${proposal.id}.json`), `${JSON.stringify(proposal, null, 2)}\n`, 'utf8');
}

function makeProposal(overrides = {}) {
  return {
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
  };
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

test('detects on-disk conflict (HTTP 409) without overwriting until explicitly re-confirmed', async () => {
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

    // Explicit re-confirmation applies cleanly.
    const forced = await svc.handle('skill-proposal-approve', { id: 'sp-conflict-1', forceOverwriteOnConflict: true });
    assert.equal(forced.proposal.status, 'approved');
    assert.ok(readFileSync(skillFile, 'utf8').includes('# Drafted'));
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

    const approved = await svc.handle('skill-proposal-approve', { id: skill.id, forceOverwriteOnConflict: true });
    assert.equal(approved.proposal.status, 'approved');
    assert.equal(readFileSync(skillFile, 'utf8'), skill.draftContent);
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

    const acked = await svc.handle('skill-proposal-approve', { id: 'sp-struct-1' });
    assert.equal(acked.proposal.status, 'approved');
    assert.equal(acked.appliedPath, null);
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
