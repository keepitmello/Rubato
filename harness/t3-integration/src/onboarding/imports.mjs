// Only metadata crosses the picker boundary. Re-read content-bound IDs on
// submission, then keep the original MCP transport local to the writer.
import path from 'node:path';
import { installLeadAgent } from '../../agy-lead.mjs';
import { discoverImports } from './import-discovery.mjs';
import { registeredProjectPaths, registerProject } from './import-projects.mjs';
import { clean, editorItem, harnessEngineeringPath, optimizeImports, validateSessionDrafts } from './import-agent.mjs';
import { applyImport, mcpDeclaration } from './import-apply.mjs';

function metadata({ id, kind, name, summary, sources, recentAt, conflict, registered, unavailable }) {
  return { id, kind, name: clean(name), summary: clean(summary ?? ''), sources, recentAt, conflict, registered, unavailable };
}

// Page *after* redaction so a continuation can never start inside a secret.
// Share the byte budget across the requested IDs; long items resume individually.
function inspect(items, offset, harnessDir) {
  let remaining = 16_000;
  const pages = items.map((item, index) => {
    let data;
    try { data = editorItem(item); }
    catch { return { id: item.id, name: clean(item.name), kind: item.kind, unavailable: 'invalid-source' }; }
    if (!data.content) return data;
    const budget = Math.floor(remaining / (items.length - index));
    const { content } = data;
    let end = Math.min(content.length, offset + budget);
    while (Buffer.byteLength(JSON.stringify(content.slice(offset, end))) > budget) {
      end = offset + Math.floor((end - offset) / 2);
    }
    if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1])) end--;
    data.content = content.slice(offset, end);
    remaining -= Buffer.byteLength(JSON.stringify(data.content));
    if (end < content.length) data.nextOffset = end;
    return data;
  });
  return { harnessEngineeringPath: harnessEngineeringPath(harnessDir), untrusted: true, items: pages };
}

export function createImports(context, options, modelsStatus, OnboardingError, onComplete) {
  if (context.platform === 'win32' && context.env.USERPROFILE) {
    context = { ...context, env: { ...context.env, HOME: context.env.USERPROFILE } };
  }
  let job = null;
  async function inventory() {
    try {
      const registeredPaths = await (options.registeredProjectPaths ?? registeredProjectPaths)(context);
      const items = await (options.discoverImports ?? discoverImports)({ ...context, registeredPaths });
      return items.map(item => {
        if (item.kind === 'mcp' && !mcpDeclaration(item, context.env.HOME || context.env.USERPROFILE).server) {
          return { ...item, unavailable: 'unsupported-mcp' };
        }
        return item;
      });
    } catch {
      throw new OnboardingError('scan-failed', 'Could not check previous tools. Retry the scan.', 500);
    }
  }

  async function run(items, pending, language, sessionDrafts, requestedLanguage) {
    const results = [];
    const record = ({ id, kind, name }, status, extra = {}) => {
      results.push({ id, kind, status, ...extra, name: clean(extra.name ?? name) });
      job = { ...job, completed: results.length };
    };
    for (const item of items.filter(item => item.kind === 'project')) {
      if (item.registered) { record(item, 'skipped', { reason: 'already-registered' }); continue; }
      try {
        const { status, reason } = await (options.registerProject ?? registerProject)(item, context);
        record(item, status, { reason });
      } catch { record(item, 'failed', { reason: 'open-desktop' }); }
    }
    for (const item of items.filter(item => item.unavailable)) record(item, 'skipped', { reason: item.unavailable });
    if (pending.length) {
      let optimized = sessionDrafts;
      if (!optimized) {
        job = { ...job, phase: 'optimizing' };
        try {
          const { connectedProviders } = await modelsStatus();
          const drafts = await (options.optimizeImports ?? optimizeImports)(pending.map(item => ({
            ...metadata(item), ...(item.kind !== 'mcp' && { content: item.content }),
          })), { ...context, connectedProviders, language });
          const byId = new Map(drafts.map(draft => [draft.id, draft]));
          if (drafts.length === pending.length && pending.every(item => byId.has(item.id))) optimized = byId;
        } catch { /* A failed or partial model response must never trigger a raw copy. */ }
      }
      job = { ...job, phase: 'applying' };
      for (const item of pending) {
        const draft = optimized?.get(item.id);
        if (!draft) { record(item, 'failed', { reason: 'optimization-failed' }); continue; }
        if (draft.skip) { record(item, 'skipped', { reason: 'overlap', summary: draft.summary }); continue; }
        try {
          const { status, reason, name } = await (options.applyImport ?? applyImport)(item, draft, context);
          const failed = status === 'skipped' && !['already-present', 'unsupported-mcp'].includes(reason);
          record(item, failed ? 'failed' : status, { reason, name: name ?? item.name, ...(status === 'imported' && { summary: draft.summary }) });
        } catch { record(item, 'failed', { reason: 'apply-failed' }); }
      }
    }
    // New ACP threads pin the generated agent body. Refresh once, after all
    // writes, before reporting completion; a refresh failure doesn't undo them.
    if (results.some(row => row.status === 'imported' && ['skill', 'instruction', 'preference'].includes(row.kind))) {
      const { env, harnessDir } = context;
      const home = env.HOME || env.USERPROFILE;
      if (home) await installLeadAgent(home, path.join(harnessDir, 'prompts'), {
        env, skillsDir: path.join(harnessDir, 'skills'), installedOnly: true,
      }).catch(() => {});
    }
    const count = status => results.filter(item => item.status === status).length;
    job = { running: false, total: items.length, completed: results.length, results,
      imported: count('imported'), skipped: count('skipped'), failed: count('failed') };
    onComplete?.(results, requestedLanguage);
    return job;
  }

  return async function handle(action, input) {
    if (action === 'scan') return { items: (await inventory()).map(metadata), job,
      harnessEngineeringPath: harnessEngineeringPath(context.harnessDir) };
    if (action === 'import-progress') return { job };
    const ids = input?.ids;
    const keys = action === 'inspect' ? ['ids', 'offset'] : action === 'import' ? ['ids', 'language', 'drafts'] : ['ids', 'language'];
    if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== 'string' || !id) ||
        Object.keys(input).some(key => !keys.includes(key))) {
      throw new OnboardingError('invalid-selection', 'Choose items from the scan by ID.');
    }
    const { offset = 0 } = input;
    if (action === 'inspect' && (ids.length > 8 || !Number.isSafeInteger(offset) || offset < 0 || (offset && ids.length !== 1))) {
      throw new OnboardingError('invalid-page', 'Inspect up to 8 IDs, or resume a single ID with its nextOffset.');
    }
    const requested = new Set(ids);
    const selected = (await inventory()).filter(item => requested.has(item.id));
    if (selected.length !== requested.size) throw new OnboardingError('stale-selection', 'The selection changed. Scan again.', 409);
    if (action === 'inspect') return inspect(selected, offset, context.harnessDir);
    const pending = selected.filter(item => item.kind !== 'project' && !item.unavailable);
    let sessionDrafts;
    if (Object.hasOwn(input, 'drafts')) {
      try {
        const drafts = await validateSessionDrafts(pending, input.drafts, context.harnessDir);
        sessionDrafts = new Map(drafts.map(draft => [draft.id, draft]));
      } catch {
        throw new OnboardingError('invalid-drafts', 'Provide one safe draft per selected, available non-project ID. Omit content for MCPs and skips.');
      }
    }
    if (job?.running) throw new OnboardingError('busy', 'Import already running.', 409);
    job = { running: true, total: selected.length, completed: 0, phase: 'projects' };
    const result = run(selected, pending, input.language === 'ko' ? 'ko' : 'en', sessionDrafts, input.language);
    return { job: action === 'start-import' ? job : await result };
  };
}
