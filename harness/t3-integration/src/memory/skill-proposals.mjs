import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { installLeadSkills } from '../../agy-lead.mjs';
import { proposalEnvironment } from '../../../companion/proposal-target.mjs';
import {
  applySkill, detectAuthorEnvironment, inspectSkillTarget, isAuthorOnly, isPublicProposal,
  mutateProposal, normalizeContent, readProposals, SkillProposalError,
} from '../../../companion/proposal-store.mjs';
export {
  detectAuthorEnvironment, hashContent, MANAGED_SKILL_MARKER, normalizeContent, SKILL_PROPOSAL_VERSION, SkillProposalError,
} from '../../../companion/proposal-store.mjs';

/** Simple LCS line diff for compact before/after review cards (no external dependency). */
export function buildLineDiff(beforeText, afterText, { maxLines = 400 } = {}) {
  const a = beforeText === '' ? [] : normalizeContent(beforeText).split('\n');
  const b = afterText === '' ? [] : normalizeContent(afterText).split('\n');
  if (a.length === 0) {
    return b.slice(0, maxLines).map((text) => ({ kind: 'add', text }));
  }
  // Guard quadratic DP for unusually large files by falling back to prefix/suffix diff.
  if (a.length * b.length > 160_000) {
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
    let suffix = 0;
    while (
      suffix < a.length - prefix
      && suffix < b.length - prefix
      && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) suffix += 1;
    const lines = [];
    for (let i = Math.max(0, prefix - 2); i < prefix; i += 1) lines.push({ kind: 'context', text: a[i] });
    for (let i = prefix; i < a.length - suffix; i += 1) lines.push({ kind: 'remove', text: a[i] });
    for (let i = prefix; i < b.length - suffix; i += 1) lines.push({ kind: 'add', text: b[i] });
    for (let i = a.length - suffix; i < Math.min(a.length, a.length - suffix + 2); i += 1) {
      lines.push({ kind: 'context', text: a[i] });
    }
    return lines.slice(0, maxLines);
  }

  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const raw = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ kind: 'context', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ kind: 'remove', text: a[i] });
      i += 1;
    } else {
      raw.push({ kind: 'add', text: b[j] });
      j += 1;
    }
  }
  while (i < m) raw.push({ kind: 'remove', text: a[i++] });
  while (j < n) raw.push({ kind: 'add', text: b[j++] });

  // Trim long unchanged spans to 2 context lines around edits.
  const changedIdx = new Set();
  raw.forEach((line, idx) => {
    if (line.kind !== 'context') {
      for (let k = Math.max(0, idx - 2); k <= Math.min(raw.length - 1, idx + 2); k += 1) changedIdx.add(k);
    }
  });
  const compacted = [];
  let skipped = false;
  for (let idx = 0; idx < raw.length; idx += 1) {
    if (changedIdx.has(idx)) {
      skipped = false;
      compacted.push(raw[idx]);
    } else if (!skipped && compacted.length > 0) {
      skipped = true;
      compacted.push({ kind: 'hunk', text: '…' });
    }
    if (compacted.length >= maxLines) break;
  }
  return compacted;
}

function card(p) {
  return {
    id: p.id, revision: p.revision, kind: p.kind, state: p.state, operation: p.operation,
    status: ['ready_for_user', 'in_progress'].includes(p.state) ? 'pending' : p.state,
    skillName: p.skillName, title: p.title || p.brief.action || p.brief.problem,
    summary: p.review?.summary || p.brief.problem, store: p.origin.store ?? '', createdAt: p.createdAt,
    targetScope: p.target.type === 'bundled-skill' ? 'bundled-source' : 'user',
    publication: { revision: p.publication?.revision },
  };
}

export function compatible(p) {
  return {
    ...p, ...card(p), publication: p.publication, language: p.brief.locale,
    behaviorChange: p.details.change, preservedGuarantees: p.details.guarantees,
    baseHash: p.target.baseRevision, draftContent: p.details.draft,
    decidedAt: p.decision?.at, appliedPath: p.decision?.appliedPath, rejectReason: p.decision?.reason,
  };
}

// Do not close the proposal while dispatch still needs to commit its launch receipt.
export function launchInFlight(p) {
  if (p.action?.result !== 'starting') return false;
  const pid = p.action.pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

function delayed(p) {
  const end = p.review?.expiresAt;
  return (p.state === 'drafted' || p.state === 'reviewing') && (Boolean(p.review?.error)
    || (p.state === 'reviewing' && (typeof end === 'number' ? end : Date.parse(end)) <= Date.now()));
}

export function createSkillProposalsService({
  memoryRoot, home, repoRoot, env = process.env, platform = process.platform,
  agentsSkillsDir = path.join(home, '.agents', 'skills'), allowBundledProposals, syncAgySkills,
} = {}) {
  const options = { agentsSkillsDir, repoRoot, env, allowBundledProposals };
  const author = () => detectAuthorEnvironment(options).isAuthor;
  const local = p => p.origin.environment === 'legacy' || p.origin.environment === proposalEnvironment(env);
  const reviewDelayed = rows => rows.some(p => delayed(p) && local(p) && (author() || !isAuthorOnly(p, options)));

  function authorize(p) {
    if (!p || !isPublicProposal(p) || !local(p)) throw new SkillProposalError(404, 'not-found', 'Proposal not found.');
    if (isAuthorOnly(p, options) && !author()) {
      throw new SkillProposalError(403, 'bundled-forbidden', 'This proposal requires a Rubato author checkout.');
    }
    if (p.kind === 'skill') return inspectSkillTarget(p, options);
    return { bundled: false, targetPath: null, beforeContent: '', currentHash: null, conflict: false };
  }

  function visible(p) {
    try { return authorize(p); } catch (error) {
      if (!(error instanceof SkillProposalError)) throw error;
      return null;
    }
  }

  function enrich(p, info) {
    return {
      ...compatible(p), ...info, conflict: p.state === 'ready_for_user' && info.conflict,
      diffLines: p.kind === 'skill' ? buildLineDiff(info.beforeContent, p.details.draft) : [],
    };
  }

  async function list({ status = 'all' } = {}) {
    const proposals = [];
    const rows = readProposals(memoryRoot);
    for (const p of rows) {
      if (!isPublicProposal(p) || (status !== 'all' && card(p).status !== status && p.state !== status)) continue;
      const info = visible(p);
      if (info) proposals.push(enrich(p, info));
    }
    return { isAuthor: author(), pendingCount: proposals.filter(p => p.state === 'ready_for_user').length,
      reviewDelayed: reviewDelayed(rows), proposals };
  }

  async function summary() {
    const rows = readProposals(memoryRoot);
    const pending = rows.filter(p => p.state === 'ready_for_user' && visible(p));
    return {
      isAuthor: author(), pendingCount: pending.length, pendingIds: pending.map(p => p.id),
      newest: pending.length ? card(pending[0]) : null,
      reviewDelayed: reviewDelayed(rows),
    };
  }

  async function diff({ id } = {}) {
    const p = readProposals(memoryRoot).find(row => row.id === id);
    return enrich(p, authorize(p));
  }

  function assertDecidable(p, revision, operation) {
    const info = authorize(p);
    const rejectRunning = operation === 'reject' && p.kind === 'structural' && p.state === 'in_progress';
    if (p.state !== 'ready_for_user' && !rejectRunning) throw new SkillProposalError(409, 'already-decided', 'Proposal is no longer awaiting a decision.');
    if (rejectRunning && launchInFlight(p)) throw new SkillProposalError(409, 'stale-revision', 'The lead is still starting. Refresh before deciding.');
    if (revision !== undefined && revision !== p.revision) throw new SkillProposalError(409, 'stale-revision', 'Proposal changed. Refresh before deciding.');
    return info;
  }

  async function approve({ id, revision, requestId } = {}) {
    const approved = await mutateProposal(memoryRoot, id, p => {
      const info = assertDecidable(p, revision, 'approve');
      if (p.kind !== 'skill') throw new SkillProposalError(409, 'not-skill', 'Structural proposals require dispatch or resolution.');
      if (info.conflict) throw new SkillProposalError(409, 'conflict', 'The target skill changed after drafting.', {
        ...info, diffLines: buildLineDiff(info.beforeContent, p.details.draft),
      });
      const appliedPath = applySkill(p, options);
      return {
        ...p, state: 'approved', action: { ...p.action, requestId, result: 'applied' },
        decision: { kind: 'applied', at: new Date().toISOString(), appliedPath, agySync: 'pending' },
      };
    });

    // A failed mirror is not a failed application. Never hold the store lock during sync.
    const { appliedPath } = approved.decision;
    const { skillName } = approved;
    let syncedAgy = false;
    try {
      if (syncAgySkills) {
        syncedAgy = await syncAgySkills({ home, skillName, targetPath: appliedPath }) !== false;
      } else if (home) {
        const skillsDir = repoRoot ? path.join(repoRoot, 'harness', 'skills') : undefined;
        const result = await installLeadSkills(home, { skillsDir, platform });
        const mirror = path.join(home, '.gemini', 'config', 'skills', skillName, 'SKILL.md');
        syncedAgy = [...result.linked, ...result.updated, ...result.unchanged].includes(skillName)
          && await realpath(mirror) === await realpath(appliedPath);
      }
    } catch { /* Recorded separately below. */ }
    const saved = await mutateProposal(memoryRoot, id, p => ({
      ...p, decision: { ...p.decision, agySync: syncedAgy ? 'synced' : 'failed' },
    }));
    return { proposal: compatible(saved), appliedPath, syncedAgy };
  }

  async function reject({ id, revision, reason, requestId } = {}) {
    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) || undefined : undefined;
    const saved = await mutateProposal(memoryRoot, id, p => {
      assertDecidable(p, revision, 'reject');
      return {
        ...p, state: 'rejected',
        // Rejecting a suggestion does not cancel its lead or replace its dispatch receipt.
        action: p.state === 'in_progress' ? p.action : { ...p.action, requestId, result: 'rejected' },
        decision: { kind: 'rejected', at: new Date().toISOString(), reason: cleanReason },
      };
    });
    return { proposal: compatible(saved) };
  }

  return { get isAuthor() { return author(); }, list, summary, diff, approve, reject };
}
