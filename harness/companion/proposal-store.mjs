import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SKILL_PROPOSAL_VERSION = 2;
export const MANAGED_SKILL_MARKER = '.rubato-managed.json';
export const SAFE_SKILL_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
export const MAX_SKILL_DRAFT_CHARS = 12_000;
const PUBLIC = new Set(['ready_for_user', 'in_progress', 'approved', 'rejected']);
export const isPublicProposal = p => PUBLIC.has(p.state);
export const isPendingProposal = p => ['drafted', 'reviewing', 'ready_for_user', 'in_progress'].includes(p.state);
export const skillProposalsDir = root => path.join(root, 'skill-proposals');
export const rejectedFingerprintsPath = root => path.join(skillProposalsDir(root), 'rejected-fingerprints.json');

export class SkillProposalError extends Error {
  constructor(status, code, message, extra = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function normalizeContent(text) {
  return String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function hashContent(text) {
  return createHash('sha256').update(normalizeContent(text), 'utf8').digest('hex');
}

function stat(file) {
  return lstatSync(file, { throwIfNoEntry: false });
}

function proposalPath(root, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || /^rejected-fingerprints$/i.test(id)) {
    throw new SkillProposalError(400, 'bad-id', 'Invalid skill proposal id.');
  }
  return path.join(skillProposalsDir(root), `${id}.json`);
}

function atomicWrite(file, content, createOnly = false) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 });
  try {
    if (createOnly) linkSync(tmp, file);
    else renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function save(file, value) {
  atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);
}

// SQLite supplies only the OS-backed mutex (including process-death recovery).
// JSON remains canonical. Never wait for an agent, network or AGY under this lock.
function locked(root, work) {
  const dir = skillProposalsDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, '.writer.sqlite');
  const lock = stat(file);
  if (!stat(dir)?.isDirectory() || (lock && (!lock.isFile() || lock.nlink !== 1))) {
    throw new SkillProposalError(403, 'unsafe-store', 'Invalid proposal store path.');
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    return work();
  } finally {
    db.close(); // Releases the transaction even if the callback threw.
  }
}

// Lazy conversion keeps reads side-effect free. The first mutation persists v2.
export function migrateProposal(p) {
  if (p?.version === 2) return p;
  if (p?.version !== 1 || !['pending', 'approved', 'rejected', 'superseded'].includes(p.status)) return null;
  const structural = p.kind === 'structural';
  const bundled = p.targetScope === 'bundled-source';
  const state = p.status === 'pending' ? 'drafted' : p.status === 'superseded' ? 'auto_dismissed' : p.status;
  const evidence = Array.isArray(p.evidence) ? p.evidence : [];
  const evidenceRefs = [...new Set(evidence.map(e => e?.sessionId).filter(Boolean))];
  return {
    version: 2, revision: 1, state, id: p.id, kind: p.kind, operation: p.action,
    skillName: p.skillName, title: p.title, fingerprint: p.fingerprint, createdAt: p.createdAt,
    evidence, model: p.model, legacyStatus: p.status,
    origin: { environment: 'legacy', store: p.store, runIds: p.runId ? [p.runId] : [], evidenceRefs },
    target: {
      type: structural ? 'workspace' : bundled ? 'bundled-skill' : 'user-skill',
      owner: bundled ? 'author' : 'user', stableId: p.skillName,
      baseRevision: p.baseHash ?? null, relevantHashes: {}, checkSpec: '',
    },
    brief: { locale: p.language, problem: p.summary, effect: p.behaviorChange, action: p.title, scope: p.skillName },
    details: { draft: p.draftContent, change: p.behaviorChange, guarantees: p.preservedGuarantees, evidenceRefs },
    review: {}, publication: {}, action: {},
    decision: state === 'drafted' ? {} : {
      kind: structural && state === 'approved' ? 'acknowledged' : p.status,
      at: p.decidedAt, reason: p.rejectReason, appliedPath: p.appliedPath,
    },
  };
}

function readRow(root, id) {
  const file = proposalPath(root, id);
  if (!stat(file)?.isFile()) return null;
  let p;
  try { p = migrateProposal(JSON.parse(readFileSync(file, 'utf8'))); } catch { return null; }
  return p?.id === id && Number.isSafeInteger(p.revision) && p.revision >= 0 && p.origin && p.target && p.brief && p.details ? p : null;
}

export function readProposals(root) {
  const dir = skillProposalsDir(root);
  if (!stat(dir)?.isDirectory()) return [];
  const rows = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file === 'rejected-fingerprints.json') continue;
    try {
      const p = readRow(root, file.slice(0, -5));
      if (p) rows.push(p);
    } catch { /* A corrupt file must not hide unrelated proposals. */ }
  }
  return rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function readRejectedFingerprints(root) {
  const file = rejectedFingerprintsPath(root);
  if (!stat(skillProposalsDir(root))?.isDirectory() || !stat(file)?.isFile()) return [];
  const rows = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(rows)) throw new SkillProposalError(500, 'invalid-suppression', 'Invalid rejection history.');
  return rows.filter(e => typeof e?.fingerprint === 'string');
}

function recordRejection(root, entry) {
  const rows = readRejectedFingerprints(root).filter(e => e.fingerprint !== entry.fingerprint);
  save(rejectedFingerprintsPath(root), [entry, ...rows]);
}

export async function recordRejectedFingerprint(root, entry) {
  return locked(root, () => recordRejection(root, entry));
}

export async function writeProposal(root, proposal) {
  const file = proposalPath(root, proposal.id);
  if (proposal.version !== 2 || proposal.state !== 'drafted' || !proposal.fingerprint ||
      !proposal.target || !proposal.origin || !proposal.details || !proposal.brief) {
    throw new SkillProposalError(400, 'invalid-draft', 'Expected a private v2 draft.');
  }
  return locked(root, () => {
    const duplicate = p => p.fingerprint === proposal.fingerprint;
    if (stat(file) || readProposals(root).some(p => duplicate(p) && (isPendingProposal(p) || p.state === 'rejected'))
      || readRejectedFingerprints(root).some(duplicate)) return undefined;
    save(file, { ...proposal, revision: 1 });
    return file;
  });
}

export async function mutateProposal(root, id, callback) {
  const file = proposalPath(root, id);
  return locked(root, () => {
    const current = readRow(root, id);
    if (!current) throw new SkillProposalError(404, 'not-found', 'Proposal not found.');
    const revision = current.revision;
    const next = callback(structuredClone(current));
    if (next === undefined) return current;
    if (next?.version !== 2 || next.id !== id || typeof next.then === 'function') {
      throw new TypeError('Proposal mutations must synchronously return the same v2 record.');
    }
    const saved = { ...next, revision: revision + 1 };
    save(file, saved);
    if (saved.state === 'rejected' && saved.fingerprint) {
      recordRejection(root, { fingerprint: saved.fingerprint, skillName: saved.skillName, rejectedAt: saved.decision?.at, proposalId: id });
    }
    return saved;
  });
}

export function detectAuthorEnvironment({ repoRoot, env = process.env, allowBundledProposals } = {}) {
  if (!repoRoot || allowBundledProposals === false || /^(0|false)$/i.test(env.RUBATO_SKILL_AUTHOR_MODE ?? '')) return { isAuthor: false };
  if (!existsSync(path.join(repoRoot, '.git'))) return { isAuthor: false };
  const real = realpathSync(repoRoot);
  if (/\/(?:contents\/resources|resources\/rubato|\.rubato\/synced)(?:\/|$)/i.test(real.replaceAll('\\', '/'))) return { isAuthor: false };
  const bundledSourceDir = path.join(real, 'harness', 'skills');
  if (!stat(path.dirname(bundledSourceDir))?.isDirectory() || !stat(bundledSourceDir)?.isDirectory()) return { isAuthor: false };
  return { isAuthor: true, bundledSourceDir };
}

function canonical(file) {
  const absolute = path.resolve(file);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = path.dirname(absolute);
  return parent === absolute ? absolute : path.join(canonical(parent), path.basename(absolute));
}

function internalPath(file, repoRoot) {
  const value = canonical(file);
  if (repoRoot) {
    const root = canonical(repoRoot);
    const rel = path.relative(root, value);
    if (!rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))) return true;
  }
  // Also recognize another Rubato checkout, including a workspace below its root.
  for (let dir = value; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'harness', 'skills')) &&
      (existsSync(path.join(dir, 'packages', 'rubato-runtime')) || existsSync(path.join(dir, 'harness', 'pi-server')))) return true;
  }
  return false;
}

export function isAuthorOnly(p, { repoRoot } = {}) {
  const { target, origin } = p;
  if (target?.owner === 'author' || ['bundled-skill', 'rubato-internal'].includes(target?.type) || p.targetScope === 'bundled-source') return true;
  if (typeof target?.stableId === 'string' && /^(?:rubato-internal|bundled-skill)(?:[:/]|$)/i.test(target.stableId)) return true;
  if (p.kind === 'skill') {
    return Boolean(repoRoot && SAFE_SKILL_NAME.test(p.skillName) && existsSync(path.join(repoRoot, 'harness', 'skills', p.skillName, 'SKILL.md')));
  }
  const workspace = origin?.workspacePath;
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) return false;
  return internalPath(workspace, repoRoot) || Object.keys(target?.relevantHashes ?? {}).some(file => internalPath(path.resolve(workspace, file), repoRoot));
}

const SAFETY_RULE_RE = /\b(never|must not|do not|don't|forbidden|prohibit|approval|confirm before|read[- ]only|without permission|no auto)\b|(절대|금지|승인\s*없이|무단|덮어쓰기\s*금지|삭제\s*금지|허락\s*없이|확인\s*후)/i;

export function draftProblems({ kind, skillName, draftContent, existingContent }) {
  const reasons = [];
  const draft = normalizeContent(draftContent).trim();
  if (!draft) reasons.push('draftContent is empty');
  else if (draft.length > MAX_SKILL_DRAFT_CHARS) reasons.push(`draftContent exceeds ${MAX_SKILL_DRAFT_CHARS} char cap`);
  if (kind !== 'skill') return reasons;
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(draft)?.[1] ?? '';
  const fields = key => [...front.matchAll(new RegExp(`^${key}:[ \\t]*(.*)$`, 'gm'))].map(m => m[1].trim().replace(/^["']|["']$/g, '').trim());
  const names = fields('name');
  if (names.length !== 1 || !fields('description')[0]) reasons.push('skill draft must include YAML frontmatter with name and description');
  else if (names[0] !== skillName) reasons.push(`frontmatter name '${names[0]}' does not match skillName '${skillName}'`);
  if (existingContent) {
    const before = normalizeContent(existingContent).trim();
    if (before === draft) reasons.push('draftContent is identical to existing SKILL.md');
    const after = new Set(draft.split('\n').map(line => line.trim()));
    const missing = before.split('\n').map(line => line.trim()).find(line => SAFETY_RULE_RE.test(line) && !after.has(line));
    if (missing) reasons.push(`existing permission/safety rule appears removed: "${missing.slice(0, 100)}"`);
    if (before.length >= 400 && draft.length < before.length * 0.5) reasons.push('update shrinks existing SKILL.md by more than 50%; refusing drastic unverified truncation');
  }
  return reasons;
}

export function inspectSkillTarget(p, options) {
  const { agentsSkillsDir } = options;
  const author = detectAuthorEnvironment(options);
  const bundled = p.target.type === 'bundled-skill';
  if (p.kind !== 'skill' || typeof p.skillName !== 'string' || !SAFE_SKILL_NAME.test(p.skillName)) {
    throw new SkillProposalError(400, 'invalid-skill-name', 'Invalid skill name.');
  }
  if (bundled ? !author.bundledSourceDir || p.target.owner !== 'author'
    : p.target.type !== 'user-skill' || p.target.owner !== 'user' || isAuthorOnly(p, options)) {
    throw new SkillProposalError(403, 'bundled-forbidden', 'Bundled skills require a Rubato author checkout and explicit bundled scope.');
  }
  const root = bundled ? author.bundledSourceDir : agentsSkillsDir;
  const dir = path.join(root, p.skillName);
  const targetPath = path.join(dir, 'SKILL.md');
  for (const file of [path.dirname(root), root, dir, targetPath]) {
    const info = stat(file);
    if (info && !(file === targetPath ? info.isFile() && info.nlink === 1 : info.isDirectory())) {
      throw new SkillProposalError(403, 'bundled-protected', 'Unsafe or linked skill path.');
    }
  }
  if (stat(path.join(dir, MANAGED_SKILL_MARKER))) throw new SkillProposalError(403, 'bundled-protected', 'Managed skill directory.');
  const beforeContent = stat(targetPath) ? readFileSync(targetPath, 'utf8') : null;
  const currentHash = beforeContent === null ? null : hashContent(beforeContent);
  const conflict = p.operation === 'create' ? currentHash !== null || p.target.baseRevision != null
    : p.operation !== 'update' || currentHash === null || currentHash !== p.target.baseRevision;
  return { targetPath, beforeContent: beforeContent ?? '', currentHash, conflict, bundled };
}

export function applySkill(p, options) {
  if (p.state !== 'ready_for_user') throw new SkillProposalError(409, 'not-actionable', 'Skill is not awaiting approval.');
  const target = inspectSkillTarget(p, options);
  if (!['create', 'update'].includes(p.operation)) throw new SkillProposalError(403, 'forbidden-action', 'Unsupported skill operation.');
  if (target.conflict) throw new SkillProposalError(409, 'conflict', 'The target skill changed after drafting.', target);
  const reasons = draftProblems({ ...p, draftContent: p.details.draft, existingContent: target.beforeContent });
  if (reasons.length) throw new SkillProposalError(409, 'unsafe-draft', reasons.join('; '));
  mkdirSync(path.dirname(target.targetPath), { recursive: true });
  try {
    atomicWrite(target.targetPath, `${normalizeContent(p.details.draft).trim()}\n`, p.operation === 'create');
  } catch (error) {
    if (error.code === 'EEXIST') throw new SkillProposalError(409, 'conflict', 'Skill already exists.');
    throw error;
  }
  return target.targetPath;
}
