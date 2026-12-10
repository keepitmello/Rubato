import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { installLeadSkills } from '../../agy-lead.mjs';

export const SKILL_PROPOSAL_VERSION = 1;
export const MANAGED_SKILL_MARKER = '.rubato-managed.json';
const PROPOSAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/;
const SAFE_SKILL_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;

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

function inside(parent, child, platform = process.platform) {
  const a = path.normalize(path.resolve(parent)).replace(/[\\/]+$/, '');
  const b = path.normalize(path.resolve(child)).replace(/[\\/]+$/, '');
  if (platform === 'win32' || platform === 'darwin') {
    const la = a.toLowerCase();
    const lb = b.toLowerCase();
    return lb === la || lb.startsWith(`${la}\\`) || lb.startsWith(`${la}/`);
  }
  return b === a || b.startsWith(`${a}/`) || b.startsWith(`${a}\\`);
}

export function detectAuthorEnvironment({ repoRoot, env = process.env, allowBundledProposals } = {}) {
  if (allowBundledProposals === false) return { isAuthor: false, bundledSourceDir: null };
  const bundledSourceDir = repoRoot ? path.join(repoRoot, 'harness', 'skills') : null;
  if (allowBundledProposals === true) {
    return { isAuthor: true, bundledSourceDir: bundledSourceDir && existsSync(bundledSourceDir) ? bundledSourceDir : null };
  }
  if (env.RUBATO_SKILL_AUTHOR_MODE === '0' || env.RUBATO_SKILL_AUTHOR_MODE === 'false') {
    return { isAuthor: false, bundledSourceDir: null };
  }
  if (!repoRoot || !bundledSourceDir || !existsSync(bundledSourceDir)) {
    return { isAuthor: false, bundledSourceDir: null };
  }
  const normalizedRoot = path.normalize(path.resolve(repoRoot)).replaceAll('\\', '/');
  if (
    normalizedRoot.includes('/Contents/Resources/')
    || normalizedRoot.includes('/resources/rubato')
    || normalizedRoot.includes('/.rubato/synced')
  ) {
    return { isAuthor: false, bundledSourceDir: null };
  }
  if (!existsSync(path.join(repoRoot, '.git'))) {
    return { isAuthor: false, bundledSourceDir: null };
  }
  return { isAuthor: true, bundledSourceDir };
}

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

async function atomicWrite(target, content) {
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, content, 'utf8');
  try {
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function readTextSafe(filePath) {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function inspectSkillEntry(entryPath, bundledSourceDir, platform = process.platform) {
  let st = null;
  try {
    st = await lstat(entryPath);
  } catch {
    return { exists: false, ownership: 'none', isSymlink: false, hasMarker: false, resolvedTarget: null };
  }
  if (st.isSymbolicLink()) {
    let resolvedTarget = null;
    try {
      const raw = await readlink(entryPath);
      const abs = path.resolve(path.dirname(entryPath), raw);
      resolvedTarget = await realpath(abs).catch(() => abs);
    } catch { /* broken symlink */ }
    const bundledReal = bundledSourceDir && existsSync(bundledSourceDir)
      ? await realpath(bundledSourceDir).catch(() => path.resolve(bundledSourceDir))
      : null;
    const isBundledSource = Boolean(resolvedTarget && bundledReal && inside(bundledReal, resolvedTarget, platform));
    const norm = (resolvedTarget ?? '').replaceAll('\\', '/');
    const isBundledManaged = !isBundledSource && (norm.includes('/harness/skills/') || norm.includes('/synced/skills/'));
    return {
      exists: true,
      ownership: isBundledSource ? 'bundled-source' : isBundledManaged ? 'bundled-managed' : 'user-symlink',
      isSymlink: true,
      hasMarker: false,
      resolvedTarget,
    };
  }
  const hasMarker = existsSync(path.join(entryPath, MANAGED_SKILL_MARKER));
  return {
    exists: true,
    ownership: hasMarker ? 'bundled-managed' : 'user',
    isSymlink: false,
    hasMarker,
    resolvedTarget: null,
  };
}

export function createSkillProposalsService({
  memoryRoot,
  home,
  repoRoot,
  env = process.env,
  platform = process.platform,
  agentsSkillsDir = path.join(home, '.agents', 'skills'),
  allowBundledProposals,
  syncAgySkills,
} = {}) {
  const proposalsDir = path.join(memoryRoot, 'skill-proposals');
  const rejectedFile = path.join(proposalsDir, 'rejected-fingerprints.json');
  const author = detectAuthorEnvironment({ repoRoot, env, allowBundledProposals });
  const bundledSkillsDir = repoRoot ? path.join(repoRoot, 'harness', 'skills') : null;

  async function knownBundledNames() {
    const names = new Set();
    if (bundledSkillsDir && existsSync(bundledSkillsDir)) {
      try {
        for (const entry of await readdir(bundledSkillsDir, { withFileTypes: true })) {
          if (!entry.name.startsWith('.') && existsSync(path.join(bundledSkillsDir, entry.name, 'SKILL.md'))) {
            names.add(entry.name.toLowerCase());
          }
        }
      } catch { /* unreadable */ }
    }
    return names;
  }

  async function isBundledSkill(proposal, bundledSet) {
    if (proposal.kind !== 'skill') return false;
    if (proposal.targetScope === 'bundled-source') return true;
    const lower = String(proposal.skillName ?? '').toLowerCase();
    if (bundledSet.has(lower)) return true;
    const entry = await inspectSkillEntry(path.join(agentsSkillsDir, proposal.skillName), author.bundledSourceDir, platform);
    return entry.ownership === 'bundled-managed' || entry.ownership === 'bundled-source';
  }

  function resolveTargetFile(proposal) {
    if (proposal.kind !== 'skill') return null;
    if (!SAFE_SKILL_NAME.test(proposal.skillName)) {
      throw new SkillProposalError(400, 'invalid-skill-name', `Invalid skill name: ${proposal.skillName}`);
    }
    if (proposal.targetScope === 'bundled-source') {
      if (!author.isAuthor || !author.bundledSourceDir) {
        throw new SkillProposalError(403, 'bundled-forbidden', 'Bundled skill proposals are restricted to Rubato author checkouts.');
      }
      return path.join(author.bundledSourceDir, proposal.skillName, 'SKILL.md');
    }
    return path.join(agentsSkillsDir, proposal.skillName, 'SKILL.md');
  }

  async function loadAllRaw() {
    if (!existsSync(proposalsDir)) return [];
    let files = [];
    try {
      files = (await readdir(proposalsDir)).filter((f) => f.endsWith('.json') && f !== 'rejected-fingerprints.json');
    } catch {
      return [];
    }
    const rows = [];
    for (const file of files) {
      const text = await readTextSafe(path.join(proposalsDir, file));
      if (!text) continue;
      try {
        const parsed = JSON.parse(text);
        if (parsed && parsed.version === SKILL_PROPOSAL_VERSION && typeof parsed.id === 'string') rows.push(parsed);
      } catch { /* skip corrupt */ }
    }
    return rows.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  }

  async function loadOne(id) {
    if (typeof id !== 'string' || !PROPOSAL_ID.test(id)) {
      throw new SkillProposalError(400, 'bad-id', 'Invalid skill proposal id.');
    }
    const filePath = path.join(proposalsDir, `${id}.json`);
    const text = await readTextSafe(filePath);
    if (!text) throw new SkillProposalError(404, 'not-found', `Skill proposal ${id} was not found.`);
    try {
      const parsed = JSON.parse(text);
      if (!parsed || parsed.version !== SKILL_PROPOSAL_VERSION) {
        throw new SkillProposalError(400, 'invalid-proposal', 'Unsupported skill proposal format.');
      }
      return { proposal: parsed, filePath };
    } catch (err) {
      if (err instanceof SkillProposalError) throw err;
      throw new SkillProposalError(500, 'corrupt-proposal', 'Could not parse skill proposal file.');
    }
  }

  async function enrich(proposal, bundledSet) {
    const bundled = await isBundledSkill(proposal, bundledSet);
    if (bundled && !author.isAuthor) return null;
    if (proposal.kind !== 'skill') {
      return {
        ...proposal,
        bundled: false,
        targetPath: null,
        beforeContent: '',
        currentHash: null,
        conflict: false,
        diffLines: [],
      };
    }
    const targetPath = resolveTargetFile(proposal);
    const beforeContent = (await readTextSafe(targetPath)) ?? '';
    const existsNow = beforeContent !== '' || existsSync(targetPath);
    const currentHash = existsNow ? hashContent(beforeContent) : null;
    const conflict = proposal.status === 'pending' && (
      (proposal.action === 'update' && proposal.baseHash !== null && currentHash !== null && currentHash !== proposal.baseHash)
      || (proposal.action === 'create' && existsNow)
    );
    return {
      ...proposal,
      bundled,
      targetPath,
      beforeContent,
      currentHash,
      conflict,
      diffLines: buildLineDiff(beforeContent, proposal.draftContent),
    };
  }

  async function list({ status = 'all' } = {}) {
    const [raw, bundledSet] = await Promise.all([loadAllRaw(), knownBundledNames()]);
    const items = [];
    for (const proposal of raw) {
      if (status !== 'all' && proposal.status !== status) continue;
      const view = await enrich(proposal, bundledSet);
      if (view) items.push(view);
    }
    const pendingCount = items.filter((item) => item.status === 'pending').length;
    return { isAuthor: author.isAuthor, pendingCount, proposals: items };
  }

  async function summary() {
    const [raw, bundledSet] = await Promise.all([loadAllRaw(), knownBundledNames()]);
    const pending = [];
    for (const proposal of raw) {
      if (proposal.status !== 'pending') continue;
      if (await isBundledSkill(proposal, bundledSet) && !author.isAuthor) continue;
      pending.push({
        id: proposal.id,
        kind: proposal.kind,
        action: proposal.action,
        skillName: proposal.skillName,
        title: proposal.title,
        summary: proposal.summary,
        store: proposal.store,
        createdAt: proposal.createdAt,
        targetScope: proposal.targetScope,
      });
    }
    return {
      isAuthor: author.isAuthor,
      pendingCount: pending.length,
      newest: pending[0] ?? null,
      pendingIds: pending.map((p) => p.id),
    };
  }

  async function diff({ id } = {}) {
    const [{ proposal }, bundledSet] = await Promise.all([loadOne(id), knownBundledNames()]);
    const view = await enrich(proposal, bundledSet);
    if (!view) {
      throw new SkillProposalError(403, 'bundled-forbidden', 'Bundled skill proposals are restricted to Rubato author checkouts.');
    }
    return view;
  }

  async function approve({ id, forceOverwriteOnConflict = false } = {}) {
    const [{ proposal, filePath }, bundledSet] = await Promise.all([loadOne(id), knownBundledNames()]);
    if (proposal.status !== 'pending') {
      throw new SkillProposalError(409, 'already-decided', `Proposal ${id} is already ${proposal.status}.`);
    }
    const bundled = await isBundledSkill(proposal, bundledSet);
    if (bundled && !author.isAuthor) {
      throw new SkillProposalError(403, 'bundled-forbidden', 'Bundled skill proposals are restricted to Rubato author checkouts.');
    }

    const decidedAt = new Date().toISOString();

    // Structural improvement notes never touch skill files; approving marks them acknowledged.
    if (proposal.kind === 'structural') {
      const updated = { ...proposal, status: 'approved', decidedAt };
      await atomicWrite(filePath, `${JSON.stringify(updated, null, 2)}\n`);
      return { proposal: updated, appliedPath: null, syncedAgy: false };
    }

    if (proposal.action !== 'create' && proposal.action !== 'update') {
      throw new SkillProposalError(403, 'forbidden-action', `Action '${proposal.action}' is not allowed.`);
    }

    const targetPath = resolveTargetFile(proposal);

    // Protect user scope from ever writing through a symlink or into a Rubato-managed bundled copy.
    if (proposal.targetScope === 'user') {
      const entryInfo = await inspectSkillEntry(path.join(agentsSkillsDir, proposal.skillName), author.bundledSourceDir, platform);
      if (entryInfo.ownership === 'bundled-managed' || entryInfo.ownership === 'bundled-source' || entryInfo.isSymlink) {
        throw new SkillProposalError(
          403,
          'bundled-protected',
          `Refusing to overwrite managed or symlinked skill directory '${proposal.skillName}'.`,
        );
      }
    }

    const existingContent = await readTextSafe(targetPath);
    const existsNow = existingContent !== null || existsSync(targetPath);
    const currentHash = existsNow ? hashContent(existingContent ?? '') : null;

    const hasConflict = (
      (proposal.action === 'update' && proposal.baseHash !== null && currentHash !== null && currentHash !== proposal.baseHash)
      || (proposal.action === 'create' && existsNow)
    );
    if (hasConflict && !forceOverwriteOnConflict) {
      throw new SkillProposalError(
        409,
        'conflict',
        'The target SKILL.md changed after this proposal was drafted. Review the latest diff before applying.',
        {
          currentHash,
          beforeContent: existingContent ?? '',
          diffLines: buildLineDiff(existingContent ?? '', proposal.draftContent),
        },
      );
    }

    const normalizedDraft = `${normalizeContent(proposal.draftContent).trimEnd()}\n`;
    await atomicWrite(targetPath, normalizedDraft);

    let syncedAgy = false;
    try {
      if (typeof syncAgySkills === 'function') {
        await syncAgySkills({ home, skillName: proposal.skillName, targetPath });
        syncedAgy = true;
      } else if (home) {
        await installLeadSkills(home, { ...(bundledSkillsDir ? { skillsDir: bundledSkillsDir } : {}), platform });
        syncedAgy = true;
      }
    } catch {
      syncedAgy = false;
    }

    const updated = {
      ...proposal,
      status: 'approved',
      decidedAt,
      appliedPath: targetPath,
    };
    await atomicWrite(filePath, `${JSON.stringify(updated, null, 2)}\n`);
    return { proposal: updated, appliedPath: targetPath, syncedAgy };
  }

  async function reject({ id, reason } = {}) {
    const [{ proposal, filePath }, bundledSet] = await Promise.all([loadOne(id), knownBundledNames()]);
    if (proposal.status !== 'pending') {
      throw new SkillProposalError(409, 'already-decided', `Proposal ${id} is already ${proposal.status}.`);
    }
    if (await isBundledSkill(proposal, bundledSet) && !author.isAuthor) {
      throw new SkillProposalError(403, 'bundled-forbidden', 'Bundled skill proposals are restricted to Rubato author checkouts.');
    }
    const decidedAt = new Date().toISOString();
    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : undefined;
    const updated = {
      ...proposal,
      status: 'rejected',
      decidedAt,
      ...(cleanReason ? { rejectReason: cleanReason } : {}),
    };
    await atomicWrite(filePath, `${JSON.stringify(updated, null, 2)}\n`);

    // Persist rejected fingerprint so future dreams suppress identical proposals.
    if (typeof proposal.fingerprint === 'string' && proposal.fingerprint) {
      let listExisting = [];
      const rawText = await readTextSafe(rejectedFile);
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (Array.isArray(parsed)) listExisting = parsed;
        } catch { /* reset corrupt */ }
      }
      const next = [
        {
          fingerprint: proposal.fingerprint,
          skillName: proposal.skillName,
          rejectedAt: decidedAt,
          proposalId: proposal.id,
        },
        ...listExisting.filter((entry) => entry?.fingerprint !== proposal.fingerprint),
      ].slice(0, 500);
      await atomicWrite(rejectedFile, `${JSON.stringify(next, null, 2)}\n`);
    }
    return { proposal: updated };
  }

  return { isAuthor: author.isAuthor, list, summary, diff, approve, reject };
}
