// The settings "기억" tab's server half. The T3 server loads this module from the
// Rubato checkout (next to bridge.mjs) and forwards one action per request; the
// page never names a path or a command, only a store, a run and the fields below.
//
// What it stands on is the dream contract, not the runner's internals:
//   rubato dream --json                  every store's switch and clock
//   rubato dream <store> --json          run now (minutes to tens of minutes: detached)
//   <memory>/agents/<store>/runtime/dream/runs/<runId>/{run.json,out/report.md,out/user-candidates.md}
//   <memory>/agents/<store>/repo                          the store's git repository
//   ~/.rubato/rubato.jsonc  memory.dream.{models,stores.<name>.enabled}, titles.models
//                           (titles.models is not memory: it is the session-title ladder, which the
//                           Stats card shares. It lives here because this module owns the config writer.)
//   <memory>/self/repo/soul.md                           the explicit personality setting; every save is a commit
//
// What Rubato remembers about the user is the shared user store (agents/user.shared), read and changed
// through its own contract, not by path:
//   rubato memory view --json            topics, lines, evidence, requests, dream state
//   rubato memory ask <id> --json        a model handles agents/user.shared/runtime/asks/<id>/request.json
//                                        (minutes at most: detached; result.json is read back by view)
//   rubato memory reforget <id> --json   records a landed forget whose ledger write failed
import { execFile, spawn } from 'node:child_process';
import { existsSync, openSync, closeSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { languageName, resolveDefaultTitleModels, titleLadder } from '../../../pi-runtime/features/session-title/session-title.mjs';
import { createCompanionMemory, CompanionMemoryError } from './companion.mjs';
import { createMeActions } from './me.mjs';
import { createInsights } from './insights.mjs';
import { dictationTermsPath } from '../voice/vocabulary.mjs';
import { workMemoryActions } from './work-memory.mjs';
import { readSharing, requestSharedMemory } from '../../../msearch/src/authority.mjs';
import { readStoreRecord, resolveStore } from '../../../msearch/src/scope.mjs';
import { isAgyModelId } from '../../../../packages/model-core/src/agy-acp-run.mjs';
import { resolveAgentDir, withStandardToolEnv } from '../../../rubato-pi/src/runtime-paths.mjs';
import { createSkillProposalsService, SkillProposalError } from './skill-proposals.mjs';
import { createProposalActions } from './proposal-actions.mjs';
import { syncProposalDecision } from '../../../companion/proposal-delivery.mjs';
import { resolveMsearchExec } from '../../../msearch/msearch.mjs';
import { apiRoute as msearchApiRoute, readCodexCredential, readEnvFile as readMsearchEnvFile } from '../../../msearch/src/ai.mjs';
import { loadConfig as loadMsearchConfig, VALID_SEARCH_ROUTES } from '../../../msearch/src/config.mjs';
import { rerankEnabled as msearchRerankEnabled } from '../../../msearch/src/rerank.mjs';
import { DEFAULTS_VERSION } from '../../../pi-runtime/features/session-link/agent-allocation.mjs';
import { DREAM_MODELS_VERSION_KEY, dreamModelsPath, readUserDreamConfig, selfImprovementSetting, userDreamLayers } from './dream-config.mjs';
import { createDreamCenter } from './dream-center.mjs';
import { matchesLegacyDreamDefaults } from '../../../../packages/model-core/src/dream-defaults.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..', '..');
// The config writer's own dependency: comment-preserving `modify`. Resolved from
// the package that owns it so a hoisting change does not strand this module.
const jsonc = createRequire(path.join(repoRoot, 'packages', 'rubato-config-core', 'package.json'))('jsonc-parser');

const STORE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// The id after the provider may itself hold slashes (opengateway/deepseek/deepseek-v4.1-flash-ultrafast).
const MODEL_ID = /^[a-z0-9][a-z0-9-]{0,63}(?:\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}){1,3}$/;
const REASONING = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const LADDER_MAX = 8;
const SHA = /^[0-9a-f]{7,64}$/;
const BRANCH = /^dream\/[A-Za-z0-9._-]+$/;
const SELF_FILES = new Set(['soul.md']);
// The shared user store (memory-core USER_STORE_ID). No folder resolves to it; it is not a project.
export const USER_STORE = 'user.shared';
const ASK_TEXT_MAX = 4000;
const RECORD_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*\.md$/;
const ACTIVITY_PAGE = 20;
const ACTIVITY_MAX = 200;
const SEARCH_MAX = 20;
// The memory-core adopt commit (GitMemoryRepo.adoptStrayEdits) and the trailer this page signs its own commits with.
export const ADOPT_SUBJECT = 'memory: adopt edits written outside memory tools';
const SETTINGS_TRAILER = 'Rubato-Writer: settings';
const DIFF_LIMIT = 512 * 1024;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export class MemoryRequestError extends Error {
  constructor(status, code, message, extra = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    if (extra !== undefined) this.extra = extra;
  }
}
const bad = (message) => new MemoryRequestError(400, 'bad-request', message);

function buildMemoryChildEnv(env, { home, platform = process.platform, runAsNode = false } = {}) {
  return withStandardToolEnv(env, { home, platform, runAsNode });
}

/**
 * @param {{ env?: NodeJS.ProcessEnv, rubato?: readonly string[], msearch?: string }} [options]
 *   `rubato` is the argv prefix that runs the CLI; default: this checkout's launcher.
 *   `msearch` is the search entry point; default: this checkout's harness/msearch/msearch.
 *   `complete` answers one print-mode prompt ({systemPrompt, prompt} → {text, model}); default: the
 *   stock engine on the dream's model ladder (stats/stories.mjs runPrint).
 *   `loadCompanions` stands in for harness/companion's registry, `stories` for stats/stories.mjs (tests).
 */
export function createMemoryService(options = {}) {
  const env = options.env ?? process.env;
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const memoryRoot = env.RUBATO_MEMORY_HOME?.trim() ? path.resolve(home, env.RUBATO_MEMORY_HOME) : path.join(home, '.rubato', 'memory');
  const usesDefaultRubato = !options.rubato;
  const rubato = options.rubato ?? [process.execPath, path.join(repoRoot, 'harness', 'scripts', 'rubato-memory-cli.mjs')];
  const msearchBin = options.msearch ?? path.join(repoRoot, 'harness', 'msearch', 'msearch.mjs');
  // The app is often launched from the Dock with a PATH of /usr/bin:/bin, and
  // `rubato dream` execs bun from PATH. Put the usual install places first.
  const childEnv = buildMemoryChildEnv(env, { home, runAsNode: usesDefaultRubato && Boolean(process.versions.electron) });
  const running = new Map();
  // One page load asks for the same slow read from several places at once, and each ask is its own
  // process. Reads that overlap share one run. A write starts a new generation, so nobody joins a
  // read that began before it.
  const inflight = new Map();
  let writes = 0;
  const shared = (key, work) => {
    const id = `${key}#${writes}`;
    let promise = inflight.get(id);
    if (!promise) {
      promise = work().finally(() => inflight.delete(id));
      inflight.set(id, promise);
    }
    return promise;
  };
  // What the page keeps for itself: never memory, only views of it (insights, sent marks).
  const cacheDir = path.join(home, '.rubato', 'cache', 'memory-page');

  const storePaths = (store) => {
    const base = store.startsWith('shared.') && client()?.projects.some(p => `shared.${p.store}` === store)
      ? path.join(memoryRoot, 'shared-dream') : memoryRoot;
    const root = path.join(base, 'agents', store);
    const dream = path.join(root, 'runtime', 'dream');
    return { root, repo: path.join(root, 'repo'), dream, runs: path.join(dream, 'runs'), gui: path.join(dream, 'gui') };
  };
  const selfRepo = path.join(memoryRoot, 'self', 'repo');
  const configPath = () => {
    const jsoncPath = path.join(home, '.rubato', 'rubato.jsonc');
    const jsonPath = path.join(home, '.rubato', 'rubato.json');
    return !existsSync(jsoncPath) && existsSync(jsonPath) ? jsonPath : jsoncPath;
  };

  function run(argv, { cwd, env: overrideEnv, shell = false, timeoutMs = 120_000, maxBuffer = 16 * 1024 * 1024, stdin } = {}) {
    return new Promise((resolve) => {
      const child = execFile(argv[0], argv.slice(1), {
        cwd,
        env: overrideEnv ?? childEnv,
        timeout: timeoutMs,
        maxBuffer,
        windowsHide: true,
        ...(shell ? { shell: true } : {}),
      }, (error, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), error });
      });
      if (stdin !== undefined) {
        child.stdin?.on('error', () => {});
        child.stdin?.end(stdin);
      }
    });
  }
  const git = (cwd, args, options) => run(['git', '-C', cwd, ...args], options);
  async function cli(args, timeoutMs, command = 'dream') {
    const result = await run([...rubato, command, ...args], { timeoutMs });
    if (result.code !== 0) {
      // The CLI prints the stack of what failed; the page shows the sentence.
      const detail = (result.stderr || result.stdout).trim().split('\n')
        .filter((line) => !/^\s+at /.test(line))
        .map((line) => line.replace(/^rubato (dream|memory): (Error: )?/, ''))
        .slice(-6).join('\n');
      throw new MemoryRequestError(502, `${command}-cli-failed`, detail || `rubato ${command} exited with code ${result.code}.`);
    }
    try { return JSON.parse(result.stdout); }
    catch { throw new MemoryRequestError(502, `${command}-cli-output`, `rubato ${command} --json did not print JSON.`); }
  }

  // A store is what the CLI would list: a directory under agents/ holding a git repo.
  function assertStore(store) {
    if (typeof store !== 'string' || !STORE_NAME.test(store)) throw bad('Store name is not valid.');
    if (store.startsWith('shared.') && client()?.projects.some(p => `shared.${p.store}` === store)) return store;
    if (!existsSync(path.join(storePaths(store).repo, '.git'))) throw new MemoryRequestError(404, 'no-store', `No memory store named ${store}.`);
    return store;
  }
  function assertRunId(runId) {
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw bad('Run id is not valid.');
    return runId;
  }

  async function readJson(file) {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return undefined; throw error; }
  }
  async function readText(file) {
    try { return await readFile(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  }

  async function readConfigText() {
    const file = configPath();
    return { file, text: (await readText(file)) ?? '' };
  }
  function parseConfig(text) {
    const errors = [];
    const value = jsonc.parse(text, errors, { allowTrailingComma: true });
    return value && typeof value === 'object' ? value : {};
  }
  // The dream CLI resolves the ladder (the default included); rungs are {model, thinking?}.
  function ladderOf(cliStatus) {
    return (Array.isArray(cliStatus.models) ? cliStatus.models : [])
      .filter((rung) => typeof rung?.model === 'string')
      .map((rung) => ({ model: rung.model, reasoning: REASONING.has(rung.thinking) ? rung.thinking : null }));
  }
  function optionalLadderOf(rungs) {
    if (!Array.isArray(rungs) || rungs.length === 0) return null;
    const list = rungs
      .filter((rung) => typeof rung?.model === 'string')
      .map((rung) => ({ model: rung.model, reasoning: REASONING.has(rung.thinking) ? rung.thinking : null }));
    return list.length > 0 ? list : null;
  }

  function alive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; }
    catch (error) { return error.code === 'EPERM'; }
  }
  // A dream started here is tracked by its marker; one started elsewhere (the
  // daily --due run) holds the store's dream lock.
  async function runningState(store) {
    const paths = storePaths(store);
    const marker = await readJson(path.join(paths.gui, 'running.json'));
    if (marker && alive(marker.pid)) return { startedAt: marker.startedAt, source: 'gui' };
    const lock = await readJson(path.join(paths.root, 'runtime', 'locks', 'dream.lock'));
    if (lock && alive(lock.pid)) return { startedAt: lock.created_at, source: 'other' };
    return null;
  }
  async function guiState(gui) {
    const marker = await readJson(path.join(gui, 'running.json'));
    if (!marker) return {};
    const { kind, startedAt } = marker;
    if (alive(marker.pid)) return { kind, running: true };
    const output = await readJson(path.join(gui, 'last.out.json'));
    const record = Array.isArray(output?.runs) ? output.runs[0] : undefined;
    if (record) return { kind, last: { startedAt, status: record.status, runId: record.runId || undefined, reason: record.reason } };
    const log = (await readText(path.join(gui, 'last.log'))) ?? '';
    return { kind, last: { startedAt, status: 'failed', reason: log.trim().split('\n').slice(-4).join('\n') || 'The run ended without output.' } };
  }

  async function lastGuiRun(store) {
    return (await guiState(storePaths(store).gui)).last ?? null;
  }

  async function status() {
    const [cliStatus, { text }] = await Promise.all([shared('dream-status', () => cli(['--json'], 120_000)), readConfigText()]);
    const config = parseConfig(text);
    const layers = userDreamLayers(config, env);
    const dream = layers.findLast(({ value }) => value?.memory?.dream?.models !== undefined)?.value.memory.dream;
    const stores = await Promise.all((cliStatus.stores ?? []).map(async (entry) => ({
      ...entry,
      running: STORE_NAME.test(entry.store) ? await runningState(entry.store) : null,
      lastGuiRun: STORE_NAME.test(entry.store) ? await lastGuiRun(entry.store) : null,
    })));
    const isLegacySnapshot =
      dream?.[DREAM_MODELS_VERSION_KEY] === undefined
      && matchesLegacyDreamDefaults(dream?.models);
    return {
      models: ladderOf(cliStatus),
      customModels: Boolean(Array.isArray(dream?.models) && dream.models.length > 0 && !isLegacySnapshot),
      skillTriageModels: optionalLadderOf(cliStatus.skillTriageModels),
      skillDraftModels: optionalLadderOf(cliStatus.skillDraftModels),
      stores,
    };
  }

  function summarize(runId, record) {
    return {
      runId,
      status: record.status,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      model: record.model,
      reason: record.reason,
      review: record.review,
      reviewedAt: record.reviewedAt,
      sessions: Array.isArray(record.sessions) ? record.sessions.length : 0,
      commits: Array.isArray(record.commits) ? record.commits.length : 0,
      attempts: Array.isArray(record.attempts) ? record.attempts : [],
      landed: landed(record),
    };
  }

  // In the store now: merged at the end of the run (or approved, before dreams landed on their own)
  // and not reverted since.
  function landed(record) {
    if (record.review === 'reverted' || record.review === 'rejected') return false;
    return record.status === 'merged' || record.review === 'merged';
  }

  async function runRecords(paths) {
    let names = [];
    try { names = await readdir(paths.runs); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const records = [];
    for (const name of names) {
      if (!RUN_ID.test(name)) continue;
      const record = await readJson(path.join(paths.runs, name, 'run.json'));
      if (record) records.push([name, record]);
    }
    return records;
  }

  async function runs({ store }) {
    const paths = storePaths(assertStore(store));
    const items = (await runRecords(paths)).map(([name, record]) => summarize(name, record));
    items.sort((a, b) => String(b.startedAt ?? b.runId).localeCompare(String(a.startedAt ?? a.runId)));
    return { store, runs: items };
  }

  // Diagnostics expose outcomes, never reports, memory text, provider errors or
  // a model's attempted changes. A successful fallback is still a successful run.
  async function recentDreams({ store }) {
    const grant = client();
    if (grant && store === USER_STORE) return { userHistory: 'on-memory-host', stores: [] };
    const visible = [
      ...(grant ? grant.projects.map(p => `shared.${p.store}`) : [USER_STORE]),
      ...await listStores(),
    ];
    if (store !== undefined && !visible.includes(store)) throw bad('Choose a visible memory store.');
    const stores = [];
    for (const name of store === undefined ? visible : [store]) {
      const paths = storePaths(name);
      const records = (await runRecords(paths))
        .map(([, record]) => record)
        .filter(record => !record.kind && (!record.store || record.store === name))
        .sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0));
      const recent = [];
      for (const record of records.slice(0, 3)) {
        const attempts = Array.isArray(record.attempts) ? record.attempts : [];
        const published = landed(record);
        const run = {
          startedAt: timeOf(record.startedAt), finishedAt: timeOf(record.finishedAt),
          status: ['merged', 'noop', 'failed', 'busy', 'trial', 'queued'].includes(record.status) ? record.status : 'unknown',
          landed: published, attempts: attempts.length, failedAttempts: attempts.filter(a => a?.ok === false).length,
          ...reasonCode(record.reason),
        };
        if (name === USER_STORE) {
          run.dictationVocabularyChanged = null;
          // Only compare the actual run's committed revisions. No repository
          // history, no Git, or no published range is different from no change.
          const last = Array.isArray(record.commits) ? record.commits.at(-1) : null;
          if (published && typeof record.baseRevision === 'string' && SHA.test(record.baseRevision)
              && typeof last === 'string' && SHA.test(last)) {
            const file = dictationTermsPath({ RUBATO_MEMORY_HOME: memoryRoot });
            const result = await git(paths.repo, [...DIFF, '--quiet', record.baseRevision, last,
              '--', path.relative(paths.repo, file)], { timeoutMs: 3000 });
            if (result.code === 0 || result.error?.code === 1) run.dictationVocabularyChanged = result.code === 1;
          }
        }
        recent.push(run);
      }
      stores.push({ store: name, running: Boolean(await runningState(name)), runs: recent });
    }
    return { userHistory: grant ? 'on-memory-host' : 'local', stores };
  }

  function timeOf(value) {
    return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  }

  function reasonCode(reason) {
    if (typeof reason !== 'string') return {};
    if (reason === 'no new sessions' || reason === 'nothing new about the user') return { reason: 'no-new-input' };
    if (reason === 'no model configured in memory.dream.models') return { reason: 'no-model' };
    if (reason.startsWith('every model in the ladder failed')) return { reason: 'models-failed' };
    if (reason.includes('wrote no report')) return { reason: 'missing-report' };
    if (reason.includes('landing gate')) return { reason: 'publication-check' };
    return {};
  }

  function rangeOf(record) {
    const commits = (Array.isArray(record.commits) ? record.commits : []).filter((sha) => SHA.test(sha));
    if (record.status === 'trial' && BRANCH.test(record.branch ?? '') && SHA.test(record.baseRevision ?? ''))
      return [record.baseRevision, record.branch];
    if (commits.length === 0) return null;
    const last = commits[commits.length - 1];
    if (SHA.test(record.baseRevision ?? '')) return [record.baseRevision, last];
    return [`${commits[0]}^`, last];
  }

  // Paths stay as written (no octal quoting) so they match the name list and the report.
  const DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '-M'];

  async function diffOf(paths, range) {
    if (range === null) return { range: null, diff: '', diffNote: null };
    let from = range[0];
    let result = await git(paths.repo, [...DIFF, from, range[1], '--'], { maxBuffer: 64 * 1024 * 1024 });
    // The first commit of a store has no parent: diff it against the empty tree.
    if (result.code !== 0 && from.endsWith('^')) {
      from = EMPTY_TREE;
      result = await git(paths.repo, [...DIFF, from, range[1], '--'], { maxBuffer: 64 * 1024 * 1024 });
    }
    if (result.code !== 0) return { range: null, diff: '', diffNote: (result.stderr.trim() || 'git diff failed').split('\n')[0] };
    const truncated = result.stdout.length > DIFF_LIMIT;
    return { range: [from, range[1]], diff: truncated ? result.stdout.slice(0, DIFF_LIMIT) : result.stdout, diffNote: truncated ? 'truncated' : null };
  }

  // One card per file the run changed: what it is (its description), what the dream said about it
  // (the report lines naming it), and its own slice of the diff.
  async function changesOf(paths, range, diff, outline) {
    if (range === null) return [];
    const listed = await git(paths.repo, [...DIFF, '--name-status', range[0], range[1], '--']);
    if (listed.code !== 0) return [];
    const slices = splitDiff(diff);
    const changes = [];
    for (const line of listed.stdout.split('\n')) {
      const [status = '', first, second] = line.split('\t');
      if (!first) continue;
      const change = status.startsWith('A') ? 'added' : status.startsWith('D') ? 'deleted' : status.startsWith('R') ? 'renamed' : 'modified';
      const file = change === 'renamed' && second ? second : first;
      let description = null;
      if (file.endsWith('.md') && changes.length < 200) {
        const shown = await git(paths.repo, ['show', `${change === 'deleted' ? range[0] : range[1]}:${file}`]);
        if (shown.code === 0) description = descriptionOf(shown.stdout);
      }
      const slice = slices.get(file) ?? '';
      changes.push({
        path: file,
        change,
        ...(change === 'renamed' ? { from: first } : {}),
        description,
        added: slice.split('\n').filter((row) => row.startsWith('+') && !row.startsWith('+++')).length,
        removed: slice.split('\n').filter((row) => row.startsWith('-') && !row.startsWith('---')).length,
        notes: notesFor(outline, change === 'renamed' ? [file, first] : [file]),
        diff: slice,
      });
    }
    return changes;
  }

  async function runDetail({ store, runId }) {
    const paths = storePaths(assertStore(store));
    assertRunId(runId);
    const dir = path.join(paths.runs, runId);
    const record = await readJson(path.join(dir, 'run.json'));
    if (!record) throw new MemoryRequestError(404, 'no-run', `No dream run ${runId} in ${store}.`);
    const reportPath = path.join(dir, 'out', 'report.md');
    const [report, { range, diff, diffNote }] = await Promise.all([
      readText(reportPath),
      diffOf(paths, rangeOf(record)),
    ]);
    const outline = reportOutline(report);
    return {
      store,
      ...summarize(runId, record),
      report: report ?? null,
      summary: outline.summary,
      changes: await changesOf(paths, range, diff, outline),
      diffNote,
      // Where an agent asked about this run reads it.
      sources: {
        report: report === undefined ? null : reportPath,
        range: range && { base: range[0], head: range[1] },
      },
    };
  }

  const busy = () => new MemoryRequestError(409, 'running', 'A dream is already running for this target.');
  async function launch(gui, kind, [command, ...args]) {
    // Reserve before the first await: two simultaneous clicks must not truncate each other's logs.
    if (running.has(gui)) throw busy();
    running.set(gui, kind);
    try {
      await mkdir(gui, { recursive: true });
      if (alive((await readJson(path.join(gui, 'running.json')))?.pid)) throw busy();
      const out = openSync(path.join(gui, 'last.out.json'), 'w', 0o600);
      let err, child;
      try {
        err = openSync(path.join(gui, 'last.log'), 'w', 0o600);
        // Detached into its own group: closing the app must not end a dream mid-edit.
        child = spawn(command, args, { cwd: home, env: childEnv, detached: true, stdio: ['ignore', out, err], windowsHide: true });
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      } finally {
        closeSync(out);
        if (err !== undefined) closeSync(err);
      }
      child.unref();
      const startedAt = new Date().toISOString();
      await atomicWrite(path.join(gui, 'running.json'), `${JSON.stringify({ pid: child.pid, startedAt, kind }, null, 2)}\n`);
      return startedAt;
    } finally { running.delete(gui); }
  }

  async function startDream({ store }) {
    const paths = storePaths(assertStore(store));
    if (await runningState(store)) throw busy();
    const startedAt = await launch(paths.gui, 'project', [...rubato, 'dream', store, '--json']);
    return { store, startedAt };
  }

  async function atomicWrite(file, content) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  function ladderInput(models, subject = 'The dream') {
    if (!Array.isArray(models) || models.length === 0 || models.length > LADDER_MAX) throw bad(`${subject} needs 1 to ${LADDER_MAX} models.`);
    const seen = new Set();
    return models.map((entry) => {
      const model = entry?.model;
      if (typeof model !== 'string' || !MODEL_ID.test(model)) throw bad('A model id is not valid.');
      if (seen.has(model)) throw bad(`${model} is listed twice.`);
      seen.add(model);
      if (entry.reasoning === undefined || entry.reasoning === null) return { model };
      if (!REASONING.has(entry.reasoning)) throw bad(`Reasoning for ${model} is not valid.`);
      return { model, reasoning: entry.reasoning };
    });
  }

  // A config file owns these keys. Each edit goes through jsonc `modify`, so
  // comments, other keys and their order stay as the user wrote them. An
  // undefined value removes the key.
  async function editJsonc(file, edits) {
    try { if ((await lstat(file)).isSymbolicLink()) throw new MemoryRequestError(409, 'config-symlink', `${file} is a symlink; edit it directly.`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const text = (await readText(file)) ?? '';
    const errors = [];
    if (text.trim() !== '') jsonc.parse(text, errors, { allowTrailingComma: true });
    if (errors.length > 0) throw new MemoryRequestError(409, 'config-parse', `${file} does not parse. Fix it before saving here.`);
    let next = text.trim() === '' ? '{\n}\n' : text;
    for (const [keyPath, value] of edits) {
      next = jsonc.applyEdits(next, jsonc.modify(next, keyPath, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' } }));
    }
    await mkdir(path.dirname(file), { recursive: true });
    await atomicWrite(file, next);
  }

  async function setConfig(input) {
    const edits = [];
    let savedApiKey;
    if (input.models !== undefined || input.selfImprovementEnabled !== undefined) {
      // Read the selected user layer rather than hiding an edit behind a profile override.
      let document;
      try { document = readUserDreamConfig(env); }
      catch { throw new MemoryRequestError(409, 'config-parse', 'Rubato configuration is invalid or unreadable. Fix it before saving here.'); }
      if (input.models !== undefined) {
        const keys = dreamModelsPath(document.layers);
        edits.push([keys, ladderInput(input.models)], [[...keys.slice(0, -1), DREAM_MODELS_VERSION_KEY], DEFAULTS_VERSION]);
      }
      if (input.selfImprovementEnabled !== undefined) {
        if (typeof input.selfImprovementEnabled !== 'boolean') throw bad('selfImprovementEnabled must be true or false.');
        edits.push([selfImprovementSetting(document.layers, env).path, input.selfImprovementEnabled]);
      }
    }
    if (input.skillTriageModels === null) edits.push([['memory', 'dream', 'skill_triage_models'], undefined]);
    else if (input.skillTriageModels !== undefined) edits.push([['memory', 'dream', 'skill_triage_models'], ladderInput(input.skillTriageModels, 'Skill finder')]);
    if (input.skillDraftModels === null) edits.push([['memory', 'dream', 'skill_draft_models'], undefined]);
    else if (input.skillDraftModels !== undefined) edits.push([['memory', 'dream', 'skill_draft_models'], ladderInput(input.skillDraftModels, 'Skill draft writer')]);
    // null puts titles back on the built-in ladder.
    if (input.titleModels === null) edits.push([['titles', 'models'], undefined]);
    else if (input.titleModels !== undefined) edits.push([['titles', 'models'], ladderInput(input.titleModels, 'Titles and summaries')]);
    // null puts the small models back on the language of what they write about.
    if (input.language === null) edits.push([['language'], undefined]);
    else if (input.language !== undefined) {
      if (languageName(input.language) === undefined) throw bad('Language must be a code like ko or a name like Korean.');
      edits.push([['language'], input.language.trim()]);
    }
    if (input.store !== undefined || input.enabled !== undefined) {
      assertStore(input.store);
      if (typeof input.enabled !== 'boolean') throw bad('Enabled must be true or false.');
      edits.push([['memory', 'dream', 'stores', input.store, 'enabled'], input.enabled]);
    }
    if (input.searchRoute !== undefined) {
      const route = typeof input.searchRoute === 'string' ? input.searchRoute.trim().toLowerCase() : '';
      if (!VALID_SEARCH_ROUTES.includes(route)) throw bad('Search route must be gateway, codex, or openai.');
      edits.push([['memory', 'search', 'route'], route]);
    }
    if (input.searchRerank !== undefined) {
      if (typeof input.searchRerank !== 'boolean') throw bad('searchRerank must be true or false.');
      edits.push([['memory', 'search', 'rerank'], input.searchRerank]);
    }
    if (input.searchOpenaiApiKey !== undefined) {
      if (input.searchOpenaiApiKey !== null && typeof input.searchOpenaiApiKey !== 'string') {
        throw bad('OpenAI API key must be a string or null.');
      }
      const raw = input.searchOpenaiApiKey === null ? '' : input.searchOpenaiApiKey.trim();
      if (/[\r\n\0]/.test(raw) || raw.length > 512) throw bad('OpenAI API key is not valid.');
      await writeSearchOpenaiKey(raw || null);
      savedApiKey = raw ? '[redacted]' : null;
    }
    if (edits.length === 0 && savedApiKey === undefined) throw bad('Nothing to change.');
    if (edits.length > 0) await editJsonc(configPath(), edits);
    const saved = edits.map(([keyPath, value]) => ({ key: keyPath.join('.'), value }));
    if (savedApiKey !== undefined) saved.push({ key: 'memory.search.openaiApiKey', value: savedApiKey });
    return { saved };
  }

  function msearchEnvForService() {
    const stateDir = path.join(memoryRoot, 'msearch-state');
    const out = {
      ...childEnv,
      HOME: home,
      MSEARCH_ROOT: path.join(memoryRoot, 'agents'),
      MSEARCH_STATE_DIR: stateDir,
    };
    // Do not let an inherited process OPENAI_API_KEY mask what the user saved in rubato.jsonc / state/.env.
    delete out.OPENAI_API_KEY;
    return out;
  }

  function maskApiKey(key) {
    if (!key) return null;
    if (key.length <= 10) return '****';
    return `${key.slice(0, 5)}…${key.slice(-4)}`;
  }

  /** Update or remove only OPENAI_API_KEY inside <memoryRoot>/msearch-state/.env, preserving all other lines. */
  async function writeSearchOpenaiKey(nextKey) {
    const stateDir = path.join(memoryRoot, 'msearch-state');
    const envFile = path.join(stateDir, '.env');
    await mkdir(stateDir, { recursive: true });
    const existing = (await readText(envFile)) ?? '';
    const lines = existing ? existing.split(/\r?\n/) : [];
    const keyRe = /^\s*(?:export\s+)?OPENAI_API_KEY\s*=/;
    const kept = lines.filter((line) => !keyRe.test(line));
    while (kept.length > 0 && kept.at(-1) === '') kept.pop();
    if (nextKey) {
      const escaped = nextKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      kept.push(`OPENAI_API_KEY="${escaped}"`);
    }
    const body = kept.length > 0 ? `${kept.join('\n')}\n` : '';
    const temp = `${envFile}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temp, body, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, envFile);
  }

  async function searchConfig() {
    const mEnv = msearchEnvForService();
    const mCfg = loadMsearchConfig(mEnv);
    const envFileValues = readMsearchEnvFile(path.join(mCfg.stateDir, '.env'));
    const fileKey = String(envFileValues.OPENAI_API_KEY ?? '').trim();
    const resolved = msearchApiRoute(mCfg);
    const configuredRoute = mCfg.searchRoute ?? (fileKey ? 'openai' : 'gateway');
    const hasCodexLogin = Boolean(readCodexCredential(mCfg));
    return {
      route: configuredRoute,
      effectiveRoute: resolved.mode,
      rerank: msearchRerankEnabled(mEnv, mCfg),
      hasCodexLogin,
      hasOpenaiKey: Boolean(fileKey),
      openaiKeyHint: maskApiKey(fileKey),
      gatewayUrl: mCfg.gatewayUrl,
    };
  }

  // The session-title ladder in effect: the user's titles.models, else the built-in one, and the
  // language the small models write in (the config's `language` as written, null when unset).
  async function titleModels() {
    const config = parseConfig((await readConfigText()).text);
    const configured = titleLadder(config?.titles?.models);
    const language = languageName(config?.language) === undefined ? null : String(config.language).trim();
    const disabledProviders = Array.isArray(config?.providers?.disabled) ? config.providers.disabled : undefined;
    const ladder = configured.length > 0
      ? configured
      : resolveDefaultTitleModels({ home, env, disabledProviders });
    return {
      models: ladder.map((rung) => ({ model: `${rung.provider}/${rung.id}`, reasoning: rung.reasoning ?? null })),
      custom: configured.length > 0,
      language,
    };
  }

  async function ensureSelfRepo() {
    await mkdir(selfRepo, { recursive: true });
    if (existsSync(path.join(selfRepo, '.git'))) return;
    const init = await git(selfRepo, ['init', '-q']);
    if (init.code !== 0) throw new MemoryRequestError(500, 'git-init', init.stderr.trim() || 'git init failed.');
  }
  async function commitSelf(file, message) {
    const add = await git(selfRepo, ['add', '--', file]);
    if (add.code !== 0) throw new MemoryRequestError(500, 'git-add', add.stderr.trim() || 'git add failed.');
    const staged = await git(selfRepo, ['diff', '--cached', '--quiet', '--', file]);
    if (staged.code === 0) return null;
    // Commit as the user's git identity when there is one; a fresh machine may have none.
    const identity = (await git(selfRepo, ['config', 'user.email'])).stdout.trim() === ''
      ? ['-c', 'user.name=Rubato', '-c', 'user.email=rubato@localhost'] : [];
    const commit = await run(['git', '-C', selfRepo, ...identity, 'commit', '-q', '-m', message, '--', file]);
    if (commit.code !== 0) throw new MemoryRequestError(500, 'git-commit', commit.stderr.trim() || 'git commit failed.');
    return (await git(selfRepo, ['rev-parse', 'HEAD'])).stdout.trim();
  }
  function lineDelta(before, after) {
    const count = (text) => { const map = new Map(); for (const line of text.split('\n')) map.set(line, (map.get(line) ?? 0) + 1); return map; };
    const a = count(before);
    const b = count(after);
    let added = 0;
    let removed = 0;
    for (const [line, n] of b) added += Math.max(0, n - (a.get(line) ?? 0));
    for (const [line, n] of a) removed += Math.max(0, n - (b.get(line) ?? 0));
    return `+${added} -${removed}`;
  }

  async function readSelf() {
    const soul = await readText(path.join(selfRepo, 'soul.md'));
    return { soul: soul ?? '', repo: existsSync(path.join(selfRepo, '.git')) };
  }

  // Facts about the user are not edited as a file any more: they are asked for in the user memory.
  async function saveSelf({ file = 'soul.md', content, summary }) {
    if (!SELF_FILES.has(file)) throw bad('Only soul.md is edited here. Tell Rubato what to remember about you instead.');
    if (typeof content !== 'string' || content.length > 1024 * 1024) throw bad('Content must be text under 1 MB.');
    if (summary !== undefined && typeof summary !== 'string') throw bad('Summary must be text.');
    await ensureSelfRepo();
    const target = path.join(selfRepo, file);
    const before = (await readText(target)) ?? '';
    const text = content === '' || content.endsWith('\n') ? content : `${content}\n`;
    await atomicWrite(target, text);
    const note = summary?.trim().split('\n')[0].slice(0, 120) || `edit in settings (${lineDelta(before, text)})`;
    return { file, commit: await commitSelf(file, `${file}: ${note}`) };
  }

  // --- The shared memory about the user.

  const userRuntime = path.join(memoryRoot, 'agents', USER_STORE, 'runtime');
  const client = () => {
    const state = readSharing(memoryRoot);
    return state?.mode === 'client' ? state.grants[0] : undefined;
  };
  const remote = (operation, cwd = home) => requestSharedMemory(memoryRoot, cwd, operation);

  async function userView() {
    const grant = client();
    if (grant) return shared(`user-view:${grant.id}`, () => remote({ op: 'user-view' }));
    return shared('user-view', () => cli(['view', '--json'], 60_000, 'memory'));
  }

  async function userRule({ path: record, blob, load }) {
    if (typeof record !== 'string' || !/^(constraints|preferences|working-style)\//.test(record) ||
        !record.endsWith('.md') || /[\x00-\x1f]/.test(record) || record.split('/').some(p => !p || p === '..' || p === '.') ||
        typeof blob !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(blob) || typeof load !== 'boolean')
      throw bad('That rule is not valid.');
    return cli(['rule', load ? 'load' : 'remove', record, blob], 60_000, 'memory');
  }

  async function askRunning() {
    let names = [];
    try { names = await readdir(path.join(userRuntime, 'asks')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const name of names) {
      if (!RUN_ID.test(name)) continue;
      const dir = path.join(userRuntime, 'asks', name);
      if (existsSync(path.join(dir, 'result.json'))) continue;
      const marker = await readJson(path.join(dir, 'running.json'));
      if (marker && alive(marker.pid)) return name;
    }
    return null;
  }

  // A forget that landed without its ledger entry: record it from that request's own run.
  async function userReforget({ id }) {
    if (typeof id !== 'string' || !RUN_ID.test(id)) throw bad('Request id is not valid.');
    return cli(['reforget', id, '--json'], 60_000, 'memory');
  }

  // A request about the user memory: written where the CLI reads it, then handed to a detached
  // `rubato memory ask`. The page follows it through `user-view` until result.json appears.
  async function userAsk({ text, focus }, source) {
    if (typeof text !== 'string' || text.trim() === '') throw bad('Write what you want to ask or change.');
    if (text.length > ASK_TEXT_MAX) throw bad(`Keep it under ${ASK_TEXT_MAX} characters.`);
    let target = null;
    if (focus !== undefined && focus !== null) {
      if (typeof focus !== 'object' || typeof focus.path !== 'string' || !RECORD_PATH.test(focus.path) || focus.path.split('/').some((part) => part === '..'))
        throw bad('That memory is not valid.');
      if (focus.text !== undefined && (typeof focus.text !== 'string' || focus.text.length > 1000)) throw bad('That memory is not valid.');
      target = { path: focus.path, ...(focus.text === undefined ? {} : { text: focus.text }) };
    }
    const busy = await askRunning();
    if (busy) throw new MemoryRequestError(409, 'asking', 'Rubato is still working on your last request.');
    const createdAt = new Date().toISOString();
    const id = `ask-${createdAt.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}`;
    const dir = path.join(userRuntime, 'asks', id);
    await mkdir(dir, { recursive: true });
    await atomicWrite(path.join(dir, 'request.json'), `${JSON.stringify({ id, text: text.trim(), focus: target, createdAt, source }, null, 2)}\n`);
    const out = openSync(path.join(dir, 'stdout.json'), 'w');
    const err = openSync(path.join(dir, 'log.txt'), 'w');
    let child;
    try {
      // Detached: closing the app must not cut a change in half.
      child = spawn(rubato[0], [...rubato.slice(1), 'memory', 'ask', id, '--json'], { cwd: home, env: childEnv, detached: true, stdio: ['ignore', out, err], windowsHide: true });
    } finally {
      closeSync(out);
      closeSync(err);
    }
    await atomicWrite(path.join(dir, 'running.json'), `${JSON.stringify({ pid: child.pid, startedAt: createdAt }, null, 2)}\n`);
    child.once('error', () => undefined);
    child.unref();
    return { id, createdAt };
  }

  // --- Stores as the user sees them: which project each belongs to, what is in it.

  // Keep a former local checkout's stores out of the editor even after its
  // .git or .rubato directory disappears. A stale tab can't write them either.
  function hiddenStores(grant, names) {
    const hidden = new Set();
    if (!grant?.projects.length) return hidden;
    const agents = path.join(memoryRoot, 'agents');
    for (const project of grant.projects) {
      const store = project.localStore ?? resolveStore(project.cwd, agents, home);
      if (store) hidden.add(store);
    }
    for (const name of names) {
      if (!STORE_NAME.test(name)) continue;
      const roots = readStoreRecord(path.join(agents, name))?.roots;
      if (roots?.length && roots.every(cwd => grant.projects.some(p => p.cwd === cwd))) hidden.add(name);
    }
    return hidden;
  }

  async function listStores() {
    let names = [];
    try { names = await readdir(path.join(memoryRoot, 'agents')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const hidden = hiddenStores(client(), names);
    return names.filter((name) => name !== USER_STORE && !hidden.has(name) && STORE_NAME.test(name) && existsSync(path.join(storePaths(name).repo, '.git'))).sort();
  }

  // Everything in the store's working tree but git's own directory. Symlinks are
  // not followed: a store holds files the agent wrote, not links out of it.
  async function walk(repo, limit = 5000) {
    const found = [];
    const visit = async (relative) => {
      let entries;
      try { entries = await readdir(path.join(repo, relative), { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (found.length >= limit) return;
        if (relative === '' && entry.name === '.git') continue;
        const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
        if (entry.isDirectory()) await visit(child);
        else if (entry.isFile()) found.push(child);
      }
    };
    await visit('');
    return found.sort();
  }

  async function storeSummary(store, config) {
    const paths = storePaths(store);
    const meta = await readJson(path.join(paths.root, 'store.json'));
    const roots = Array.isArray(meta?.roots) ? meta.roots.filter((root) => typeof root === 'string') : null;
    const [files, last, records, running] = await Promise.all([
      walk(paths.repo),
      git(paths.repo, ['log', '-1', '--format=%cI']),
      runRecords(paths),
      runningState(store),
    ]);
    const finished = records
      .filter(([, record]) => record.status !== 'busy' && record.status !== 'trial')
      .sort(([a, x], [b, y]) => String(y.startedAt ?? b).localeCompare(String(x.startedAt ?? a)))[0];
    return {
      store,
      // Where an agent asked about this memory reads and edits it.
      repo: paths.repo,
      roots,
      home: meta ? meta.home === true : null,
      files: files.length,
      // A store an agent opened but never wrote to is not memory; the page does not list it as one.
      empty: files.length === 0,
      lastChangeAt: last.code === 0 && last.stdout.trim() !== '' ? last.stdout.trim() : null,
      lastRun: finished ? { ...lastRunOf(summarize(...finished)), changed: await changedCount(paths, finished[1]) } : null,
      enabled: config.memory?.dream?.stores?.[store]?.enabled !== false,
      running,
    };
  }

  function lastRunOf({ runId, status, startedAt, finishedAt, reason, attempts, landed: inStore, sessions, model }) {
    return { runId, status, startedAt, finishedAt, reason, attempts, landed: inStore, sessions, model };
  }

  // How many files a run changed in the store (0 when it changed nothing or did not land).
  async function changedCount(paths, record) {
    if (!landed(record)) return 0;
    const range = rangeOf(record);
    if (range === null) return 0;
    let listed = await git(paths.repo, [...DIFF, '--name-only', range[0], range[1], '--']);
    if (listed.code !== 0 && range[0].endsWith('^')) listed = await git(paths.repo, [...DIFF, '--name-only', EMPTY_TREE, range[1], '--']);
    return listed.code === 0 ? listed.stdout.split('\n').filter(Boolean).length : 0;
  }

  // --- The overview: what changed lately across every store, and search over all of them.

  // One entry per commit on each store's main line, newest first. Who wrote it comes from the commit:
  // a dream's merge, a memory tool's trailer, this page's trailer, or the commit that adopted edits a
  // session left uncommitted (which carries no reason).
  async function activity({ limit } = {}) {
    const count = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), ACTIVITY_MAX) : ACTIVITY_PAGE;
    const items = [];
    for (const store of await listStores()) {
      const paths = storePaths(store);
      const log = await git(paths.repo, [
        '-c', 'core.quotePath=false', 'log', '--first-parent', '--diff-merges=first-parent', '--name-status',
        `-n${count}`, '--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1f',
      ]);
      if (log.code !== 0) continue;
      for (const chunk of log.stdout.split('\x1e').slice(1)) {
        const [sha, at, subject, body, rest = ''] = chunk.split('\x1f');
        const files = rest.split('\n').filter(Boolean).map((line) => {
          const [status = '', first, second] = line.split('\t');
          const change = status.startsWith('A') ? 'added' : status.startsWith('D') ? 'deleted' : status.startsWith('R') ? 'renamed' : 'modified';
          return { path: change === 'renamed' && second ? second : first, change };
        });
        if (files.length === 0) continue;
        items.push({ store, sha, at, files, ...(await describeCommit(paths, subject, body)) });
      }
    }
    items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { items: items.slice(0, count) };
  }

  async function describeCommit(paths, subject, body) {
    if (subject.startsWith('merge(dream): ')) {
      const runId = subject.slice('merge(dream): '.length).trim();
      const report = RUN_ID.test(runId) ? await readText(path.join(paths.runs, runId, 'out', 'report.md')) : undefined;
      return { kind: 'dream', runId, text: reportOutline(report).summary };
    }
    if (subject === ADOPT_SUBJECT) return { kind: 'session', text: null };
    if (body.includes(SETTINGS_TRAILER)) return { kind: 'you', text: subject };
    return { kind: 'session', text: subject };
  }

  // msearch is what agents search memory with; the page asks it too so both see the same answers.
  // Without it (not installed, index down) the page falls back to matching names, descriptions and text.
  async function search({ query }) {
    if (typeof query !== 'string' || query.trim() === '' || query.length > 200) throw bad('Type something to search for.');
    const grant = client();
    if (grant) {
      const hits = await Promise.all([undefined, ...grant.projects].map(async p => {
        const results = await remote({ op: 'page-search', query }, p?.cwd);
        return results.map(hit => ({ ...hit, store: p ? `shared.${p.store}` : USER_STORE }));
      }));
      return { engine: 'plain', results: uniqueHits([...hits.flat(), ...await plainSearch(query.trim().toLowerCase(), await listStores())]) };
    }
    const execSpec = resolveMsearchExec(msearchBin, ['-a', '--json', '-k', String(SEARCH_MAX), query.trim()], { env: childEnv });
    const msearch = await run([execSpec.command, ...execSpec.args], { cwd: home, env: execSpec.env, shell: execSpec.shell, timeoutMs: 30_000 });
    if (msearch.code === 0) {
      try {
        const results = JSON.parse(msearch.stdout).flatMap((hit) => {
          const match = /^([^/]+)\/repo\/(.+)$/.exec(String(hit.rel_path ?? ''));
          if (!match || !STORE_NAME.test(match[1])) return [];
          const content = String(hit.content ?? '');
          return [{ store: match[1], path: match[2], description: descriptionOf(content), preview: previewOf(content) }];
        });
        return { engine: 'msearch', results: uniqueHits(results) };
      } catch {}
    }
    return { engine: 'plain', results: await plainSearch(query.trim().toLowerCase()) };
  }

  async function plainSearch(needle, scope) {
    const results = [];
    const userRepo = existsSync(path.join(storePaths(USER_STORE).repo, '.git')) ? [USER_STORE] : [];
    for (const store of scope ?? [...await listStores(), ...userRepo]) {
      const paths = storePaths(store);
      for (const file of await walk(paths.repo)) {
        if (!file.endsWith('.md') || (scope && !RECORD_PATH.test(file))) continue;
        const text = (await readText(path.join(paths.repo, file))) ?? '';
        if (!`${file}\n${text}`.toLowerCase().includes(needle)) continue;
        results.push({ store, path: file, description: descriptionOf(text), preview: previewOf(text) });
        if (results.length >= SEARCH_MAX) return results;
      }
    }
    return results;
  }

  /** Fast listing from the store directories; `status` adds what only the CLI knows. */
  async function stores() {
    const config = parseConfig((await readConfigText()).text);
    const list = await Promise.all((await listStores()).map((store) => storeSummary(store, config)));
    const grant = client();
    if (grant) {
      const projects = [...new Map(grant.projects.map(project => [project.store, project])).values()];
      const summaries = await Promise.all(projects.map(async project => {
        const summary = await remote({ op: 'page-store' }, project.cwd);
        const store = `shared.${project.store}`;
        const roots = grant.projects.filter(p => p.store === project.store).map(p => p.cwd);
        return { ...summary, store, repo: '', roots, home: false, shared: true,
          enabled: config.memory?.dream?.stores?.[store]?.enabled !== false, running: await runningState(store) };
      }));
      list.push(...summaries);
    }
    list.sort((a, b) => String(b.lastChangeAt ?? '').localeCompare(String(a.lastChangeAt ?? '')) || a.store.localeCompare(b.store));
    return { memoryRoot, stores: list };
  }

  function descriptionOf(text) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!match) return null;
    const line = match[1].split(/\r?\n/).find((entry) => /^description\s*:/.test(entry));
    if (!line) return null;
    const value = line.replace(/^description\s*:\s*/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
    return value === '' || value === '>' || value === '|' ? null : value;
  }

  async function files({ store }) {
    const paths = storePaths(assertStore(store));
    // Capture the revision before reading titles. An edit during the list
    // operation may invalidate a delete, never authorize deleting unseen work.
    const revision = readSharing(memoryRoot)?.grants.some(g => g.projects.some(p => p.store === store))
      ? (await git(paths.repo, ['rev-parse', 'HEAD'])).stdout.trim() : undefined;
    const list = await walk(paths.repo);
    const touched = await lastTouched(paths);
    const entries = await Promise.all(list.map(async (file) => {
      let description = null;
      let title = null;
      if (file.endsWith('.md')) {
        const head = await readHead(path.join(paths.repo, file), 4096);
        description = descriptionOf(head);
        title = titleOf(head);
      }
      const last = touched.get(file);
      return { path: file, description, title, kind: kindOf(file), changedAt: last?.at ?? null, writer: last?.writer ?? null };
    }));
    return { store, files: revision ? entries.map(entry => ({ ...entry, revision })) : entries, truncated: list.length >= 5000 };
  }

  // The newest commit that touched each file, from one walk over the recent history.
  async function lastTouched(paths) {
    const touched = new Map();
    const log = await git(paths.repo, ['-c', 'core.quotePath=false', 'log', '-n600', '--name-only', '--format=%x1e%cI%x1f%s%x1f%b%x1f']);
    if (log.code !== 0) return touched;
    for (const chunk of log.stdout.split('\x1e').slice(1)) {
      const [at, subject, body, rest = ''] = chunk.split('\x1f');
      const writer = writerOf(subject, body);
      for (const name of rest.split('\n').map((line) => line.trim()).filter(Boolean)) {
        if (!touched.has(name)) touched.set(name, { at, writer });
      }
    }
    return touched;
  }

  // How the page names who wrote a commit: a dream, the person from this page, or a session.
  function writerOf(subject, body) {
    if (subject.startsWith('merge(dream): ') || subject.startsWith('dream:') || subject.startsWith('dream(')) return 'dream';
    if (body.includes(SETTINGS_TRAILER)) return 'you';
    return 'session';
  }

  // --- One question's history: every commit that changed the file, and what each changed.

  async function fileHistory({ store, path: relative }) {
    const paths = storePaths(assertStore(store));
    const file = await storeFileOrGone(store, relative);
    const runsByCommit = new Map();
    for (const [runId, record] of await runRecords(paths)) {
      for (const sha of Array.isArray(record.commits) ? record.commits : []) if (SHA.test(sha)) runsByCommit.set(sha, runId);
    }
    const log = await git(paths.repo, ['-c', 'core.quotePath=false', 'log', '-n40', '--follow', '--name-status', '--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1f', '--', file]);
    if (log.code !== 0) return { store, path: file, commits: [] };
    const commits = [];
    for (const chunk of log.stdout.split('\x1e').slice(1)) {
      const [sha, at, subject, body, rest = ''] = chunk.split('\x1f');
      const status = rest.trim().split('\n')[0]?.split('\t') ?? [];
      const change = (status[0] ?? '').startsWith('A') ? 'added' : (status[0] ?? '').startsWith('D') ? 'deleted' : (status[0] ?? '').startsWith('R') ? 'renamed' : 'modified';
      const writer = writerOf(subject, body);
      const runId = runsByCommit.get(sha);
      commits.push({
        sha, at, writer, change,
        // The path the file had at that commit (a rename follows it back).
        path: change === 'renamed' && status[2] ? status[2] : (status[1] ?? file),
        ...(change === 'renamed' && status[1] ? { from: status[1] } : {}),
        text: subject === ADOPT_SUBJECT ? null : subject.replace(/^dream:\s*/, ''),
        adopted: subject === ADOPT_SUBJECT,
        ...(runId ? { runId } : {}),
      });
    }
    return { store, path: file, commits };
  }

  // A file the page names, which may already be deleted (its history is still there).
  async function storeFileOrGone(store, relative) {
    try { return (await storeFile(store, relative)).relative; }
    catch (error) {
      if (!(error instanceof MemoryRequestError) || error.code !== 'no-file') throw error;
      return relative;
    }
  }

  async function fileDiff({ store, path: relative, sha }) {
    const paths = storePaths(assertStore(store));
    if (typeof sha !== 'string' || !SHA.test(sha)) throw bad('Commit is not valid.');
    const file = await storeFileOrGone(store, relative);
    if (typeof file !== 'string' || !RECORD_PATH.test(file) || file.split('/').includes('..')) throw bad('File path is not valid.');
    const shown = await git(paths.repo, ['-c', 'core.quotePath=false', 'show', '--no-color', '--no-ext-diff', '-M', '--format=', sha, '--', file]);
    if (shown.code !== 0) throw new MemoryRequestError(404, 'no-commit', shown.stderr.trim().split('\n')[0] || 'That change is not in the history.');
    const truncated = shown.stdout.length > DIFF_LIMIT;
    return { store, path: file, sha, diff: truncated ? shown.stdout.slice(0, DIFF_LIMIT) : shown.stdout, truncated };
  }

  // --- This week per project: what changed, who changed it, and why (for the one-line summary).

  async function projectChanges({ days } = {}) {
    const span = Number.isInteger(days) ? Math.min(Math.max(days, 1), 60) : 7;
    const since = new Date(Date.now() - span * 86_400_000).toISOString();
    const projects = [];
    for (const store of await listStores()) {
      const paths = storePaths(store);
      const log = await git(paths.repo, [
        '-c', 'core.quotePath=false', 'log', '--first-parent', '--diff-merges=first-parent', '--name-status',
        `--since=${since}`, '-n200', '--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1f',
      ]);
      if (log.code !== 0) continue;
      const writers = { dream: 0, session: 0, you: 0 };
      const files = new Map();
      const reasons = [];
      let head = null;
      let latest = null;
      for (const chunk of log.stdout.split('\x1e').slice(1)) {
        const [sha, at, subject, body, rest = ''] = chunk.split('\x1f');
        const touched = rest.split('\n').filter(Boolean);
        if (touched.length === 0) continue;
        head ??= sha;
        latest ??= at;
        writers[writerOf(subject, body)] += 1;
        const described = await describeCommit(paths, subject, body);
        if (described.text && reasons.length < 6) reasons.push(described.text);
        // Oldest last: a file added earlier in the week and edited since still counts as new.
        for (const line of touched) {
          const [status = '', first, second] = line.split('\t');
          const change = status.startsWith('A') ? 'added' : status.startsWith('D') ? 'deleted' : status.startsWith('R') ? 'renamed' : 'modified';
          const name = change === 'renamed' && second ? second : first;
          const seen = files.get(name);
          if (!seen) files.set(name, { path: name, change });
          else if (change === 'added' && seen.change !== 'deleted') seen.change = 'added';
        }
      }
      if (head === null) continue;
      const list = [];
      for (const entry of files.values()) {
        let title = null;
        if (entry.path.endsWith('.md') && entry.change !== 'deleted') {
          const content = await readText(path.join(paths.repo, entry.path)).catch(() => undefined);
          if (content !== undefined) title = titleOf(content) ?? descriptionOf(content);
        }
        list.push({ ...entry, kind: kindOf(entry.path), title });
      }
      projects.push({ store, key: head, at: latest, writers, files: list, reasons });
    }
    projects.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { since, days: span, projects };
  }

  // --- The page's own model calls (insights.mjs): one cheap call, cached until its input changes.

  // The dream's ladder, as the user set it (memory.dream.models), else what the CLI resolves.
  async function memoryLadder() {
    const layers = userDreamLayers(parseConfig((await readConfigText()).text), env);
    const configured = layers.findLast(({ value }) => value?.memory?.dream?.models !== undefined)?.value.memory.dream.models;
    const rungs = (Array.isArray(configured) ? configured : []).map((entry) => (typeof entry === 'string' ? { model: entry } : entry))
      .filter((entry) => typeof entry?.model === 'string' && MODEL_ID.test(entry.model))
      .map((entry) => ({ model: entry.model, reasoning: REASONING.has(entry.reasoning) ? entry.reasoning : null }));
    if (rungs.length > 0) return rungs;
    return ladderOf(await cli(['--json'], 120_000));
  }

  // Ensure this profile's agent directory is populated even when the host server omitted it.
  const agentDir = resolveAgentDir(env);
  const printEnv = { ...childEnv, PI_CODING_AGENT_DIR: agentDir, RUBATO_PI_CODING_AGENT_DIR: agentDir };
  const complete = options.complete ?? (async ({ systemPrompt, prompt }) => {
    const { stockEngineLaunch, runPrint } = options.stories ?? await import('../stats/stories.mjs');
    let launchPromise;
    const getLaunch = () => (launchPromise ??= stockEngineLaunch(repoRoot, printEnv));
    const failures = [];
    for (const rung of await memoryLadder()) {
      // OpenGateway is never used for the page's calls, whatever the ladder says (user constraint no-opengateway).
      if (rung.model.startsWith('opengateway/')) continue;
      try {
        const launch = isAgyModelId(rung.model) ? undefined : await getLaunch();
        const text = await runPrint({ launch, env: printEnv, model: rung.model, reasoning: rung.reasoning ?? 'low', systemPrompt, prompt });
        return { text, model: rung.model };
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    throw new Error(failures.join('; ') || 'No model to ask.');
  });
  const insightStore = createInsights({ cacheDir, complete });
  const companionMemory = createCompanionMemory({
    env, cacheDir, run: (argv) => run(argv, { timeoutMs: 30_000 }),
    ...(options.loadCompanions ? { loadCompanions: options.loadCompanions } : {}),
  });
  const LANGUAGE = /^[A-Za-z][A-Za-z ()-]{1,40}$/;

  /**
   * Overlaps between the shared user memory and each companion's lines about the person, and one
   * line per project for this week. `start: false` only reads what is cached.
   */
  async function insights({ language, start = true, days } = {}) {
    const tongue = typeof language === 'string' && LANGUAGE.test(language) ? language : languageName(parseConfig((await readConfigText()).text)?.language) ?? 'English';
    const [view, changes, registered] = await Promise.all([
      userView().catch(() => null),
      projectChanges({ days }),
      companionMemory.companions().catch(() => ({ companions: [] })),
    ]);
    const shared = (view?.topics ?? []).flatMap((topic) => topic.items.map((item) => ({
      id: item.path, text: (item.conclusion?.length ? item.conclusion.join(' ') : item.text).slice(0, 600),
    })));
    const overlaps = {};
    for (const entry of registered.companions) {
      if (!entry.hasMemory) continue;
      const lines = (await companionMemory.about(await companionMemory.profile(entry.id)).catch(() => []))
        .filter((line) => line.kind === 'user').map((line) => ({ id: line.id, text: line.text.slice(0, 600) }));
      if (lines.length === 0) continue;
      overlaps[entry.id] = await insightStore.overlaps({ language: tongue, shared, companion: { id: entry.id, title: entry.title, lines } }, { start });
    }
    const projects = await insightStore.projects({
      language: tongue,
      projects: changes.projects.map((project) => ({ store: project.store, key: project.key, files: project.files, reasons: project.reasons })),
    }, { start });
    return { language: tongue, overlaps, projects, changes };
  }

  // A companion route's error, in this module's shape.
  const viaCompanion = (work) => async (input) => {
    try { return await work(input); }
    catch (error) {
      if (error instanceof CompanionMemoryError) throw new MemoryRequestError(error.status, error.code, error.message);
      throw error;
    }
  };
  const proposalOptions = {
    memoryRoot,
    home,
    repoRoot: options.skillProposals?.repoRoot ?? repoRoot,
    env,
    allowBundledProposals: options.skillProposals?.allowBundledProposals,
  };
  const skillProposals = createSkillProposalsService({
    ...proposalOptions,
    platform: options.skillProposals?.platform ?? process.platform,
    agentsSkillsDir: options.skillProposals?.agentsSkillsDir,
    syncAgySkills: options.skillProposals?.syncAgySkills,
  });
  const proposalActions = createProposalActions({ ...proposalOptions, lead: options.skillProposals?.lead });
  const viaSkills = (work) => async (input) => {
    try {
      const result = await work(input);
      if (result.proposal?.publication?.chatDeliveryId) {
        // A committed decision is authoritative. The durable delivery pass
        // reconciles the card if its room was temporarily unavailable.
        try { syncProposalDecision(result.proposal, env); } catch { /* retry on the next tick */ }
      }
      return result;
    }
    catch (error) {
      if (error instanceof SkillProposalError) throw new MemoryRequestError(error.status, error.code, error.message, error.extra);
      throw error;
    }
  };

  async function readHead(file, bytes) {
    const { open } = await import('node:fs/promises');
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(bytes);
      const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
      return buffer.subarray(0, bytesRead).toString('utf8');
    } finally { await handle.close(); }
  }

  // A path the page names inside a store: relative, inside the working tree,
  // not git's directory, a regular file (not a link), and still inside after
  // resolving any linked parent directory.
  async function storeFile(store, relative) {
    const paths = storePaths(assertStore(store));
    if (typeof relative !== 'string' || relative === '' || relative.includes('\0') || relative.includes('\\')) throw bad('File path is not valid.');
    const normal = path.posix.normalize(relative);
    if (normal !== relative || path.posix.isAbsolute(normal) || normal.startsWith('../') || normal === '..' || normal === '.git' || normal.startsWith('.git/'))
      throw bad('File path is not valid.');
    const full = path.join(paths.repo, ...normal.split('/'));
    let stat;
    try { stat = await lstat(full); } catch { throw new MemoryRequestError(404, 'no-file', `No file ${normal} in ${store}.`); }
    if (!stat.isFile()) throw bad('File path is not valid.');
    const { realpath } = await import('node:fs/promises');
    const [realRepo, realFull] = await Promise.all([realpath(paths.repo), realpath(full)]);
    if (!realFull.startsWith(realRepo + path.sep)) throw bad('File path is not valid.');
    return { paths, relative: normal, full, size: stat.size };
  }

  async function readStoreFile({ store, path: relative }) {
    const file = await storeFile(store, relative);
    const limit = 1024 * 1024;
    const text = file.size > limit ? await readHead(file.full, limit) : await readFile(file.full, 'utf8');
    return { store, path: file.relative, content: text, truncated: file.size > limit, revision: createHash('sha256').update(text).digest('hex') };
  }

  async function identityArgs(repo) {
    return (await git(repo, ['config', 'user.email'])).stdout.trim() === ''
      ? ['-c', 'user.name=Rubato', '-c', 'user.email=rubato@localhost'] : [];
  }

  async function deleteStoreFile({ store, path: relative }) {
    const file = await storeFile(store, relative);
    const repo = file.paths.repo;
    const tracked = (await git(repo, ['ls-files', '--error-unmatch', '--', file.relative])).code === 0;
    if (!tracked) {
      await unlink(file.full);
      return { store, path: file.relative, commit: null };
    }
    const removed = await git(repo, ['rm', '-q', '--', file.relative]);
    if (removed.code !== 0) throw new MemoryRequestError(500, 'git-rm', removed.stderr.trim() || 'git rm failed.');
    // Only this path: whatever else an agent has staged stays out of this commit.
    const commit = await run(['git', '-C', repo, ...(await identityArgs(repo)), 'commit', '-q', '-m', `Delete ${file.relative} (Settings > Memory)`, '-m', SETTINGS_TRAILER, '--', file.relative]);
    if (commit.code !== 0) throw new MemoryRequestError(500, 'git-commit', commit.stderr.trim() || 'git commit failed.');
    return { store, path: file.relative, commit: (await git(repo, ['rev-parse', 'HEAD'])).stdout.trim() };
  }

  // An edit from the page commits that path alone, under the message the user typed.
  async function saveStoreFile({ store, path: relative, content, message }) {
    if (typeof content !== 'string' || content.length > 1024 * 1024) throw bad('Content must be text under 1 MB.');
    if (message !== undefined && typeof message !== 'string') throw bad('Message must be text.');
    const file = await storeFile(store, relative);
    const repo = file.paths.repo;
    await atomicWrite(file.full, content);
    const added = await git(repo, ['add', '--', file.relative]);
    if (added.code !== 0) throw new MemoryRequestError(500, 'git-add', added.stderr.trim() || 'git add failed.');
    if ((await git(repo, ['diff', '--cached', '--quiet', '--', file.relative])).code === 0) return { store, path: file.relative, content, commit: null };
    const subject = message?.trim().split('\n')[0].slice(0, 120) || `Edit ${file.relative} (Settings > Memory)`;
    // --no-verify: the person editing owns the file, frontmatter included; the agent-facing hook is not theirs.
    const commit = await run(['git', '-C', repo, ...(await identityArgs(repo)), 'commit', '-q', '--no-verify', '-m', subject, '-m', SETTINGS_TRAILER, '--', file.relative]);
    if (commit.code !== 0) throw new MemoryRequestError(500, 'git-commit', commit.stderr.trim() || 'git commit failed.');
    return { store, path: file.relative, content, commit: (await git(repo, ['rev-parse', 'HEAD'])).stdout.trim() };
  }

  // A whole store is archived, not erased: the archive is the undo.
  async function deleteStore({ store, confirm }) {
    const paths = storePaths(assertStore(store));
    if (confirm !== store) throw bad('Type the store name to confirm.');
    if (running.has(paths.gui) || (await runningState(store))) throw new MemoryRequestError(409, 'running', `A dream is running for ${store}. Try again when it ends.`);
    const backups = path.join(home, '.rubato', 'backups');
    await mkdir(backups, { recursive: true });
    const archive = path.join(backups, `${store}-${new Date().toISOString().replace(/[:.]/g, '-')}.tgz`);
    const agents = path.join(memoryRoot, 'agents');
    const packed = await run(['tar', '-czf', archive, '-C', agents, store], { timeoutMs: 300_000 });
    if (packed.code !== 0) {
      await unlink(archive).catch(() => undefined);
      throw new MemoryRequestError(500, 'archive', packed.stderr.trim() || 'Could not archive the store.');
    }
    const listed = await run(['tar', '-tzf', archive], { timeoutMs: 300_000, maxBuffer: 256 * 1024 * 1024 });
    if (listed.code !== 0 || !listed.stdout.split('\n').some((line) => line.replace(/\/$/, '') === `${store}/repo/.git`))
      throw new MemoryRequestError(500, 'archive', 'The archive could not be verified, so the store was kept.');
    const { rm } = await import('node:fs/promises');
    await rm(paths.root, { recursive: true, force: true });
    return { store, archive };
  }

  async function authorityCli(store, operation) {
    const result = await run([...rubato, 'memory', 'authority'], {
      cwd: home, stdin: JSON.stringify({ store, operation }),
    });
    if (result.code !== 0) throw new MemoryRequestError(502, 'authority-failed', 'The memory host could not complete this operation.');
    return JSON.parse(result.stdout);
  }

  // Do not forward general service requests: those can read companion files,
  // configure providers, view logs and delete whole repos. Pin all data access
  // to the authenticated grant, never a store supplied in operation.input.
  const pageReads = { files, file: readStoreFile, 'file-history': fileHistory, 'file-diff': fileDiff };
  const pageEdit = (input, remove) => ({
    op: 'page-edit', path: input.path, content: input.content, message: input.message, revision: input.revision, remove,
  });
  const me = createMeActions({ companionMemory, client, remote, run, rubato, home });
  const dreams = createDreamCenter({ env, cacheDir, userPaths: storePaths(USER_STORE), readJson, alive, launch, guiState,
    userRunning: () => runningState(USER_STORE), remote, client, bad, busy, rubato });
  const workMemory = workMemoryActions({
    root: memoryRoot, home, env,
    async dispatch(store, operation, grant) {
      const { op, input = {} } = operation;
      const ownAsk = async id => typeof id === 'string' && RUN_ID.test(id)
        && (await readJson(path.join(userRuntime, 'asks', id, 'request.json')))?.source === grant.id;
      if (op === 'user-dream-status') {
        const { enabled, running, lastAt, lastStatus, error } = await dreams.localUser();
        return { enabled, running, lastAt, lastStatus, error: error ? 'Check this dream on the memory host.' : null };
      }
      if (op === 'user-view') {
        const view = await userView();
        const asks = [];
        for (const ask of view.asks) {
          if (!await ownAsk(ask.id)) continue;
          // A failed local provider may have printed host paths or credentials
          // into its log. Only the outcome, not diagnostics, belongs on a peer.
          const result = ask.result;
          asks.push({ ...ask, result: result && {
            ...result, attempts: [], reason: result.reason ? 'Check this request on the memory host.' : undefined,
          } });
        }
        return { ...view, legacyProfile: 'none', asks, topics: view.topics.map(topic => ({
          ...topic, items: topic.items.map(item => ({ ...item, rule: null })),
        })) };
      }
      if (op === 'user-promote') return me.promote(operation, true);
      if (op === 'user-ask') return userAsk(input, grant.id);
      if (op === 'user-reforget' && await ownAsk(input.id)) return userReforget(input);
      if (op === 'page-search' && typeof operation.query === 'string' && operation.query.trim() && operation.query.length <= 200)
        return plainSearch(operation.query.trim().toLowerCase(), [store ?? USER_STORE]);
      if (store && op === 'page-store') {
        const summary = await storeSummary(store, parseConfig((await readConfigText()).text));
        return { files: summary.files, empty: summary.empty, lastChangeAt: summary.lastChangeAt,
          enabled: summary.enabled, lastRun: null, running: summary.running };
      }
      if (store && op === 'page-read' && Object.hasOwn(pageReads, operation.action)) {
        if (operation.action !== 'files' && (typeof input.path !== 'string' || !RECORD_PATH.test(input.path))) throw bad('Invalid shared file.');
        const result = await pageReads[operation.action]({ store, path: input.path, sha: input.sha });
        if (result.files) result.files = result.files.filter(file => RECORD_PATH.test(file.path));
        return result;
      }
      if (store && op === 'page-edit') return authorityCli(store, operation);
      if (typeof op === 'string' && (['memory', 'patch', 'read', 'search'].includes(op) || op.startsWith('dream-')))
        return authorityCli(store, operation);
      throw bad('Not a shared memory operation.');
    },
  });

  async function sharedAction(action, input, handler) {
    const state = readSharing(memoryRoot);
    const grant = state?.mode === 'client' ? state.grants[0] : undefined;
    const isEdit = action === 'save-file' || action === 'delete-file';
    const checked = result => {
      if (result?.conflict) throw new MemoryRequestError(409, 'memory-conflict', 'This memory changed on another device. Reopen it before editing.');
      return result;
    };
    if (grant && (action === 'user-ask' || action === 'user-reforget')) return remote({ op: action, input });
    if (grant && input.store === USER_STORE && action !== 'recent') throw bad('Manage shared user memory through the Me page.');
    if (isEdit && state?.mode === 'host' && state.grants.some(g => g.projects.some(p => p.store === input.store)))
      return checked(await authorityCli(input.store, pageEdit(input, action === 'delete-file')));
    if (grant && typeof input.store === 'string') {
      const project = grant.projects.find(p => `shared.${p.store}` === input.store);
      if (project) {
        if (['dream', 'config', 'runs', 'recent', 'run'].includes(action)) return handler(input);
        if (Object.hasOwn(pageReads, action) || isEdit) {
          const operation = isEdit ? pageEdit(input, action === 'delete-file') : { op: 'page-read', action, input };
          const result = checked(await remote(operation, project.cwd));
          return { ...result, store: input.store };
        }
        throw bad('Manage this project on the memory host.');
      }
      if ((isEdit || action === 'delete-store' || Object.hasOwn(pageReads, action))
          && hiddenStores(grant, [input.store]).has(input.store))
        throw bad('This project now uses shared memory. Reopen it before editing.');
    }
    if (action === 'delete-store' && state?.grants.some(g => g.projects.some(p => p.store === input.store)))
      throw bad('Unlink this work location before deleting its project memory.');
    return handler(input);
  }

  const WRITE_ACTIONS = new Set([
    'save-file', 'delete-file', 'delete-store', 'dream', 'dream-now', 'config', 'self-save',
    'me-edit', 'me-share',
    'user-rule', 'user-ask', 'user-reforget', 'companion-sent',
    'skill-proposal-approve', 'skill-proposal-reject', 'skill-proposal-dispatch', 'skill-proposal-mark-fixed',
  ]);
  const actions = {
    ...workMemory,
    status: () => status(),
    stores: () => stores(),
    files: (input) => files(input),
    file: (input) => readStoreFile(input),
    'save-file': (input) => saveStoreFile(input),
    'delete-file': (input) => deleteStoreFile(input),
    'delete-store': (input) => deleteStore(input),
    runs: (input) => runs(input),
    recent: (input) => recentDreams(input),
    run: (input) => runDetail(input),
    dream: (input) => startDream(input),
    'dream-center': dreams.center,
    'dream-now': dreams.now,
    config: (input) => setConfig(input),
    'search-config': () => searchConfig(),
    'title-models': () => titleModels(),
    self: () => readSelf(),
    'self-save': (input) => saveSelf(input),
    'me-pages': viaCompanion(me.pages),
    'me-edit': viaCompanion(me.edit),
    'me-share': viaCompanion(me.share),
    'user-view': () => userView(),
    'user-rule': (input) => userRule(input),
    'user-ask': (input) => userAsk(input),
    'user-reforget': (input) => userReforget(input),
    activity: (input) => activity(input),
    search: (input) => search(input),
    'file-history': (input) => fileHistory(input),
    'file-diff': (input) => fileDiff(input),
    'project-changes': (input) => projectChanges(input),
    insights: (input) => insights(input),
    // A companion's own records (companion.mjs), read-only; `companionId` defaults to Segno.
    companions: viaCompanion(() => companionMemory.companions()),
    'companion-memory': viaCompanion((input) => companionMemory.memory(input)),
    'companion-file': viaCompanion((input) => companionMemory.file(input)),
    'companion-search': viaCompanion((input) => companionMemory.search(input)),
    'companion-changes': viaCompanion((input) => companionMemory.changes(input)),
    'companion-history': viaCompanion((input) => companionMemory.history(input)),
    'companion-diff': viaCompanion((input) => companionMemory.diff(input)),
    'companion-sent': viaCompanion((input) => companionMemory.markSent(input)),
    'skill-proposals': viaSkills((input) => skillProposals.list(input)),
    'skill-proposals-summary': viaSkills(() => skillProposals.summary()),
    'skill-proposal-diff': viaSkills((input) => skillProposals.diff(input)),
    'skill-proposal-show': viaSkills((input) => skillProposals.diff(input)),
    'skill-proposal-approve': viaSkills((input) => skillProposals.approve(input)),
    'skill-proposal-reject': viaSkills((input) => skillProposals.reject(input)),
    'skill-proposal-dispatch': viaSkills((input) => proposalActions.dispatch(input)),
    'skill-proposal-mark-fixed': viaSkills((input) => proposalActions.markFixed(input)),
  };
  return {
    actions: Object.keys(actions),
    async handle(action, input) {
      const handler = Object.hasOwn(actions, action) ? actions[action] : undefined;
      if (!handler) throw new MemoryRequestError(404, 'no-action', `Unknown memory action ${action}.`);
      const body = input && typeof input === 'object' ? input : {};
      if (Object.hasOwn(workMemory, action)) {
        try { return await handler(body); }
        catch { throw new MemoryRequestError(403, 'work-memory-unavailable', 'Memory is unavailable for this work location.'); }
      }
      if (!WRITE_ACTIONS.has(action)) return sharedAction(action, body, handler);
      writes += 1;
      try { return await sharedAction(action, body, handler); }
      finally { writes += 1; }
    },
  };
}

// --- The dream's report, read for the review cards. The headings are the ones dream-persona.md
// asks for; a report that does not follow them still shows in full, it just adds nothing to a card.
// Reports written before memory moved to English use the Korean headings, so both are read.

const NOTE_SECTIONS = [
  [['Changed', '바꾼 것'], 'why'],
  [['Fixed against the code', '코드와 어긋나 고친 것'], 'code'],
  [['Resolved contradictions', '푼 모순'], 'conflict'],
];
const SUMMARY_SECTIONS = ['Summary', '요약'];

function reportOutline(report) {
  const sections = new Map();
  let current = null;
  for (const line of (report ?? '').split('\n')) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = heading[1];
      sections.set(current, []);
    } else if (current !== null) sections.get(current).push(line);
  }
  const lines = (names) => names.flatMap((name) => sections.get(name) ?? []);
  const bullets = (names) => lines(names)
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, '').replaceAll('**', '').trim())
    .filter(Boolean);
  const summary = lines(SUMMARY_SECTIONS).map((line) => line.trim()).filter(Boolean).join(' ');
  return { summary: summary || null, bullets };
}

// A memory file's question: its first `# ` heading after the front matter.
function titleOf(text) {
  const body = String(text ?? '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const match = /^#\s+(.+?)\s*$/m.exec(body);
  return match ? match[1] : null;
}

// What kind of answer a file holds, from the folder the store keeps it in.
function kindOf(file) {
  if (file.startsWith('decisions/')) return 'decision';
  if (file.startsWith('reference/')) return 'reference';
  if (file.startsWith('skills/')) return 'skill';
  return 'other';
}

// The text of a memory file without its front matter, cut to a line or two for a result list.
function previewOf(text) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/^#+\s.*$/gm, '').replace(/\s+/g, ' ').trim();
  return body.length > 160 ? `${body.slice(0, 160)}…` : body;
}

// msearch returns a file once per matching section; the page lists files.
function uniqueHits(results) {
  const seen = new Set();
  return results.filter((hit) => {
    const key = `${hit.store}/${hit.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function notesFor(outline, files) {
  const mentions = (line, file) => {
    if (line.includes(file)) return true;
    const base = file.slice(file.lastIndexOf('/') + 1);
    return base !== file && new RegExp(`(^|[\\s\`(])${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(line);
  };
  const notes = [];
  for (const [section, kind] of NOTE_SECTIONS) {
    for (const line of outline.bullets(section)) {
      if (files.some((file) => mentions(line, file))) notes.push({ kind, text: noteText(line, kind) });
    }
  }
  return notes;
}

// "`decisions/x.md`: rewritten — why" → "why". The card already shows the file and how it changed.
function noteText(line, kind) {
  const colon = line.indexOf(': ');
  let text = colon > 0 && /[/.]/.test(line.slice(0, colon)) ? line.slice(colon + 2) : line;
  const dash = text.indexOf(' — ');
  if (kind === 'why' && dash > 0 && text.slice(0, dash).trim().split(/\s+/).length <= 4) text = text.slice(dash + 3);
  return text.trim();
}

function splitDiff(diff) {
  const slices = new Map();
  let file = null;
  let rows = [];
  const flush = () => { if (file !== null) slices.set(file, rows.join('\n')); };
  for (const row of diff.split('\n')) {
    if (row.startsWith('diff --git ')) {
      flush();
      file = row.slice(row.lastIndexOf(' b/') + 3);
      rows = [row];
    } else if (file !== null) rows.push(row);
  }
  flush();
  return slices;
}

/** One HTTP exchange: `/rubato/memory/<action>`, JSON in (POST) and JSON out. */
export async function handleMemoryRequest(service, request) {
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input = {};
  if (action.startsWith('work-') && (request.method !== 'POST' || !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '')))
    return Response.json({ error: { code: 'bad-request', message: 'Use a JSON POST.' } }, { status: 400 });
  if (request.method === 'POST') {
    try { input = await request.json(); } catch { return Response.json({ error: { code: 'bad-request', message: 'Request body must be JSON.' } }, { status: 400 }); }
  } else if (request.method !== 'GET') {
    return Response.json({ error: { code: 'method', message: 'Use GET or POST.' } }, { status: 405 });
  }
  try {
    return Response.json(await service.handle(action, input));
  } catch (error) {
    const status = error instanceof MemoryRequestError ? error.status : 500;
    const code = error instanceof MemoryRequestError ? error.code : 'failed';
    const extra = error instanceof MemoryRequestError && error.extra && typeof error.extra === 'object' ? error.extra : {};
    return Response.json({ error: { code, message: error instanceof Error ? error.message : String(error), ...extra } }, { status });
  }
}

let shared;
/** The instance the T3 server uses. */
export function memoryService() {
  shared ??= createMemoryService();
  return shared;
}
