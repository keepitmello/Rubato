import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { companionPaths, readState } from './companion.mjs';
import { accountHome } from './home.mjs';
import { DEFAULT_COMPANION_ID } from './registry.mjs';
import { proposalEnvironment, readProposalSource } from './proposal-target.mjs';
import { privateReview, segnoModel } from './proposal-review-model.mjs';
import {
  detectAuthorEnvironment, draftProblems, hashContent, inspectSkillTarget, isAuthorOnly, mutateProposal,
  normalizeContent, readProposals, readRejectedFingerprints, SkillProposalError,
} from './proposal-store.mjs';

const READY = 'ready_for_user';
const dismiss = basis => ({ verdict: 'auto_dismissed', basis });
const resolved = basis => ({ verdict: 'auto_resolved', basis });
const expires = review => typeof review?.expiresAt === 'number' ? review.expiresAt : Date.parse(review?.expiresAt);
const due = (p, at) => p.state === 'drafted' || (p.state === 'reviewing' && !(expires(p.review) > at));

function policy({ env, policyGeneration }) {
  // The gardener serves all companions. Only the built-in room can review.
  const room = path.resolve(env.RUBATO_DEFAULT_COMPANION_HOME ||
    ((!env.RUBATO_COMPANION_ID || env.RUBATO_COMPANION_ID === DEFAULT_COMPANION_ID) && env.RUBATO_COMPANION_HOME) ||
    path.join(accountHome(env), '.rubato', 'companion'));
  const scoped = { ...env, RUBATO_COMPANION_HOME: room };
  const file = companionPaths(scoped).settings;
  const info = statSync(file, { bigint: true, throwIfNoEntry: false });
  // Malformed or temporarily unreadable settings are not an opt-out.
  const settings = info ? JSON.parse(readFileSync(file, 'utf8')) : {};
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      (settings.enabled !== undefined && typeof settings.enabled !== 'boolean')) throw new Error('Invalid Segno settings');
  const enabled = settings.enabled === true;
  const sessionId = enabled ? readState(scoped).sessionId : null;
  const generation = typeof policyGeneration === 'function' ? policyGeneration() : policyGeneration;
  return { enabled, sessionId, room, generation: hashContent(JSON.stringify([generation, room, enabled, sessionId, String(info?.mtimeNs)])) };
}

function duplicate(p, memoryRoot) {
  if (readRejectedFingerprints(memoryRoot).some(r => r.fingerprint === p.fingerprint)) return true;
  return readProposals(memoryRoot).some(other => {
    if (other.id === p.id || other.kind !== p.kind) return false;
    const same = other.fingerprint === p.fingerprint || (other.target.stableId === p.target.stableId &&
      other.target.type === p.target.type && other.origin.workspacePath === p.origin.workspacePath &&
      normalizeContent(other.details.draft).trim() === normalizeContent(p.details.draft).trim());
    if (!same) return false;
    if (['rejected', READY, 'in_progress'].includes(other.state)) return true;
    if (p.kind === 'structural' && ['approved', 'auto_resolved'].includes(other.state) &&
        other.origin.workspacePath === p.origin.workspacePath && other.target.baseRevision === p.target.baseRevision) return true;
    // Two private copies can race. Keep the earlier one, including on a tie.
    return ['drafted', 'reviewing'].includes(other.state) && `${other.createdAt}:${other.id}` < `${p.createdAt}:${p.id}`;
  });
}

const plain = text => typeof text === 'string' && text.trim() &&
  !/[`<>\\]|\b\w+\.(?:tsx?|jsx?|mjs|md|py|sh|json|sql)\b|[a-z]+_[a-z]+|\b[A-Za-z]+\(\)|\b(?:CLI|JSON|SDK|SQL|API|diff|regex)\b/i.test(text);

function inspect(p, options) {
  if (p.origin.environment === 'legacy') {
    // The old filter uppercased even the verb "pass" and retained neither
    // the verifier's completed task nor two independent confirmations. A
    // legacy label alone can never stand in for an independent review.
    if (p.origin.store === 'companion' || !p.origin.store || p.review.reviewer !== 'segno' ||
        !p.evidence?.some(e => e.kind === 'verifier_pass' && e.verdict === 'PASS' && /\bPASS\b/.test(e.excerpt)) ||
        ![p.brief.problem, p.brief.effect, p.brief.action].every(plain)) return dismiss('Unverified legacy draft');
  } else if (p.origin.environment !== proposalEnvironment(options.env)) return dismiss('Not a local target');
  if (isAuthorOnly(p, options) && (p.target.owner !== 'author' || !detectAuthorEnvironment(options).isAuthor)) return dismiss('Author-only target');
  if (!p.fingerprint || p.target.stableId !== p.skillName || !p.details.draft?.trim()) return dismiss('Incomplete draft');
  if (duplicate(p, options.memoryRoot)) return dismiss('Duplicate');
  if (p.kind === 'skill') {
    const { beforeContent, currentHash, conflict } = inspectSkillTarget(p, options);
    if (normalizeContent(beforeContent).trim() === normalizeContent(p.details.draft).trim()) return resolved('Already applied');
    if (conflict) return dismiss('Skill changed since drafting');
    if (draftProblems({ ...p, draftContent: p.details.draft, existingContent: beforeContent }).length) return dismiss('Invalid skill change');
    return { revision: currentHash ?? 'absent', files: { 'SKILL.md': currentHash ? beforeContent : null } };
  }
  const workspace = p.origin.workspacePath;
  const hashes = Object.entries(p.target.relevantHashes ?? {});
  if (p.kind !== 'structural' || p.operation !== 'note' || !['workspace', 'rubato-internal'].includes(p.target.type) ||
      !workspace || !path.isAbsolute(workspace) || !p.target.checkSpec?.trim() || !hashes.length || hashes.length > 8) {
    // A legacy memo without a trusted workspace cannot authorize guessing a
    // project from a store name or opening files named in arbitrary prose.
    return dismiss('No verifiable target');
  }
  const revision = hashContent(JSON.stringify(p.target.relevantHashes));
  if (revision !== p.target.baseRevision) return dismiss('Target changed since drafting');
  const files = {};
  let available = 100_000;
  for (const [name, expected] of hashes) {
    const text = readProposalSource(workspace, name, options);
    if (hashContent(text) !== expected) return dismiss('Source changed since drafting');
    const count = Math.min(text.length, Math.floor(available / (hashes.length - Object.keys(files).length)));
    files[name] = count < text.length ? `${text.slice(0, count)}\n[truncated]` : text;
    available -= count;
  }
  return { revision, files };
}

function checkTarget(p, options) {
  try { return inspect(p, options); }
  catch (error) {
    if (error instanceof SkillProposalError && [400, 403].includes(error.status)) return dismiss('Invalid or protected target');
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return dismiss('Target unavailable');
    throw error;
  }
}

function verdictOf(result) {
  const { verdict, summary, recommendation, basis } = result ?? {};
  if ((verdict === READY && ![summary, recommendation].every(plain)) ||
      ![READY, 'auto_resolved', 'auto_dismissed'].includes(verdict) ||
      (verdict === READY ? [basis, summary, recommendation] : [basis]).some(s => typeof s !== 'string' || !s.trim() || s.length > 1200)) {
    throw new Error('Incomplete verdict');
  }
  return verdict === READY ? { verdict, summary, recommendation, basis } : { verdict, basis };
}

async function reviewOne(p, options) {
  const { memoryRoot, now, leaseMs, ctx, getModel, review, canReview } = options;
  const leaseId = randomUUID();
  let currentPolicy;
  const leased = await mutateProposal(memoryRoot, p.id, current => {
    if (current.revision !== p.revision || !due(current, now()) || !canReview()) return;
    try { currentPolicy = policy(options); } catch { /* hold privately for retry */ }
    return { ...current, state: 'reviewing', review: {
      reviewer: currentPolicy?.enabled === false ? 'engine' : 'segno', policyGeneration: currentPolicy?.generation,
      leaseId, expiresAt: new Date(now() + leaseMs).toISOString(), checkedRevision: current.revision,
      ...(current.review?.error ? { error: current.review.error } : {}),
    } };
  });
  if (leased.review?.leaseId !== leaseId) return;
  let target, result;
  try {
    if (!currentPolicy) throw new Error('Unknown policy');
    target = checkTarget(leased, options);
    if (target.verdict) result = target;
    else if (!currentPolicy.enabled) result = { verdict: READY, basis: 'Current target verified' };
    else {
      const model = await getModel(ctx, currentPolicy);
      if (ctx?.signal?.aborted || !canReview() || policy(options).generation !== currentPolicy.generation ||
          expires(leased.review) <= now()) throw new Error('Review permission changed');
      const signal = AbortSignal.timeout(Math.min(120_000, leaseMs));
      const snapshot = { kind: leased.kind, operation: leased.operation, brief: leased.brief,
        details: leased.details, evidence: leased.evidence, checkSpec: leased.target.checkSpec, files: target.files };
      const verdict = await review({ model, snapshot, signal: ctx?.signal ? AbortSignal.any([signal, ctx.signal]) : signal });
      if (!signal.aborted && await getModel(ctx, currentPolicy) === model) result = verdictOf(verdict);
    }
  } catch { /* Do not persist provider errors: they can contain prompt or account data. */ }
  let claimed = false;
  const saved = await mutateProposal(memoryRoot, p.id, current => {
    const active = current.review;
    if (current.state !== 'reviewing' || current.revision !== leased.revision || active?.leaseId !== leaseId ||
        active.policyGeneration !== leased.review.policyGeneration || ctx?.signal?.aborted || !canReview()) return;
    claimed = true;
    const delayed = () => ({ ...current, review: { ...active, error: 'review-delayed' } });
    if (!result || !(expires(active) > now())) return delayed();
    try {
      if (policy(options).generation !== active.policyGeneration) return delayed();
      const live = checkTarget(current, options);
      if (live.verdict) result = live;
      else if (target.verdict || live.revision !== target.revision) return delayed();
    } catch { return delayed(); }
    const { reviewer, policyGeneration, checkedRevision } = active;
    const revision = (current.publication?.revision ?? 0) + 1;
    return { ...current, state: result.verdict,
      review: { reviewer, policyGeneration, checkedRevision, targetRevision: target.revision, ...result },
      publication: result.verdict !== READY ? {} : { revision,
        ...(reviewer === 'segno' ? { chatDeliveryId: `${current.id}:${revision}` } : {}) } };
  });
  if (claimed) return saved;
}

/** Resident clock entry. No network or model work inside the store lock. */
export async function reviewProposals({ memoryRoot, repoRoot, env = process.env, home = accountHome(env), ctx,
  agentsSkillsDir = path.join(home, '.agents', 'skills'), allowBundledProposals, now = Date.now, leaseMs = 180_000,
  canReview = () => true, policyGeneration, onPublished, getModel = segnoModel, review }) {
  env = { ...env, HOME: home, USERPROFILE: home };
  review ??= input => privateReview(input, { env, ctx });
  const options = { memoryRoot, repoRoot, env, home, ctx, agentsSkillsDir, allowBundledProposals, now, leaseMs,
    canReview, policyGeneration, getModel, review };
  const saved = [];
  for (const p of readProposals(memoryRoot).reverse()) {
    if (ctx?.signal?.aborted || !canReview()) break;
    if (!due(p, now())) continue;
    const row = await reviewOne(p, options);
    if (row) saved.push(row);
    if (row?.state === READY) await onPublished?.(row);
  }
  return saved;
}
