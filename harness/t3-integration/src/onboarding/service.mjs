// A single diagnosis and execution path for Welcome, Settings, rubato_control and the CLI.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuthService } from '../auth/service.mjs';
import { createBrowserAgentService } from '../browser-agent/service.mjs';
import { createCompanionService } from '../companion/service.mjs';
import { companionEnv, DEFAULT_COMPANION_ID } from '../../../companion/registry.mjs';
import { defaultBackendForPlatform } from '../../../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs';
import { readDisabledProviders } from '../../../pi-runtime/features/session-link/agent-allocation.mjs';
import { resolveAgyTarget } from '../../../pi-runtime/features/media-tools/src/model-core/agy-acp-run.mjs';
import { applyBrowserSoul, installAside, installFfmpeg, probeAside, probeBrowserSoul, probeComputerUse, probeFfmpeg, setupComputerUse } from './installers.mjs';
import { auxiliaryStatus, configureAuxiliary, smokeAuxiliary } from './auxiliary.mjs';
import { createImports } from './imports.mjs';
import { phoneStatus, setupPhone } from './phone.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_DIR = path.resolve(HERE, '../../..');

export const EGO_INSTALLER_URLS = Object.freeze({
  darwin: 'https://cdn.ego.app/setup/macos/arm64/egolite-Y7MbxKIuhzFB.dmg',
  win32: 'https://cdn.ego.app/setup/windows/x64/egoliteSetup-Y7MbxKIuhzFB.exe',
});

export class OnboardingError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function launchEgoInstaller({ platform = process.platform, downloadOnly = false } = {}) {
  const url = platform === 'win32' ? EGO_INSTALLER_URLS.win32 : EGO_INSTALLER_URLS.darwin;
  const filename = platform === 'win32' ? 'egoliteSetup.exe' : 'egolite.dmg';
  const dest = path.join(tmpdir(), `rubato-${Date.now()}-${filename}`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new OnboardingError('download-failed', `Failed to download ego (lite) installer (HTTP ${res.status}).`, 502);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(dest, buf);
  if (downloadOnly) {
    return { launched: false, path: dest, url };
  }
  if (platform === 'win32') {
    const child = spawn('cmd', ['/c', 'start', '', dest], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } else {
    const child = spawn('open', [dest], { detached: true, stdio: 'ignore' });
    child.unref();
  }
  return { launched: true, path: dest, url };
}

const phoneChoices = new Set(['skip', 'android', 'ios']);
const failed = error => ({ done: false, error: error instanceof Error ? error.message : String(error) });
const probe = fn => Promise.resolve().then(fn).catch(failed);

// T3 signs in to ACP separately from Rubato auth. A configured (but signed-out)
// instance alone is not enough. Only test for presence; never read the OAuth file.
function agySignedIn({ env, platform }) {
  try {
    const { binaryPath, isolated, profileArgs } = resolveAgyTarget('agy/main/check', env, platform);
    if (!existsSync(binaryPath)) return false;
    const home = env.HOME || env.USERPROFILE || homedir();
    const profile = isolated ? path.join(profileArgs[1], 'antigravity-acp') : path.join(home, '.gemini', 'antigravity-cli');
    if (existsSync(path.join(profile, 'antigravity-oauth-token'))) return true;
    if (isolated) return false;
    // Some local CLI installations store sign-in in the OS keychain.
    const recent = JSON.parse(readFileSync(path.join(home, '.rubato', 'agy-usage.json'), 'utf8'));
    return !recent.unavailable && Array.isArray(recent.windows) && Date.now() - Date.parse(recent.checkedAt) < 300_000;
  } catch { return false; }
}

export function createOnboardingService(options = {}) {
  const { platform = process.platform, env = process.env, harnessDir = HARNESS_DIR } = options;
  const defaultBrowserBackend = defaultBackendForPlatform(platform);
  const context = { platform, env, harnessDir };
  const auth = options.authService ?? createAuthService({ env });
  const browser = options.browserService ?? createBrowserAgentService({ platform, env });
  let companion;
  const segno = () => companion ??= createCompanionService({ env: companionEnv(DEFAULT_COMPANION_ID, env) });
  const readAuth = options.getAuthStatus ?? (() => auth.handle('status'));
  const readBrowser = options.getBrowserStatus ?? (() => browser.handle('status'));
  const readCompanion = options.getCompanionStatus ?? (() => segno().handle('status'));
  const turnOnCompanion = options.enableCompanion ?? (() => segno().handle('save-settings', { patch: { enabled: true } }));
  const checkCua = options.checkComputerUse ?? probeComputerUse;
  const readAuxiliary = options.auxiliaryStatus ?? auxiliaryStatus;
  const readPhone = options.phoneStatus ?? phoneStatus;
  const runInstallEgo = options.installEgo ?? launchEgoInstaller;
  const home = env.RUBATO_HOME || path.join(env.HOME || env.USERPROFILE || homedir(), '.rubato');
  const decision = path.join(home, 'onboarding.json');
  const imports = createImports(context, options, modelsStatus, OnboardingError);
  let job = null;
  let running = null;

  function history() {
    try { return JSON.parse(readFileSync(decision, 'utf8')) ?? {}; }
    catch { return {}; }
  }

  function phoneChoice() {
    const { phone } = history();
    return phoneChoices.has(phone) ? phone : undefined;
  }

  function remember(patch) {
    mkdirSync(home, { recursive: true });
    const temp = decision + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify({ ...history(), ...patch }) + '\n', { mode: 0o600 });
    renameSync(temp, decision);
  }

  // A stored configuration isn't a test result. Bind successful checks to the
  // exact ladders, worker choices and connected providers that were exercised.
  const fingerprint = config => createHash('sha256').update(JSON.stringify(config)).digest('hex');
  async function auxiliaryStep(ctx) {
    const config = await readAuxiliary(ctx);
    const { verified } = history();
    const tested = Boolean(config.done && verified?.key === fingerprint(config));
    return { ...config, configured: config.done, done: tested, ...(tested && { verifiedAt: verified.at }) };
  }

  async function smoke(ctx) {
    const before = await readAuxiliary(ctx);
    if (!before.done) return before;
    const result = await probe(() => (options.smokeAuxiliary ?? smokeAuxiliary)(ctx));
    const ok = result.dream?.done === true && result.title?.done === true;
    remember({ verified: ok ? { key: fingerprint(before), at: new Date().toISOString() } : null });
    const error = result.error ?? (result.dream?.done === true ? 'title-failed' : 'dream-failed');
    return { ...result, done: ok, ...(!ok && { error }) };
  }

  async function modelsStatus() {
    const state = await probe(readAuth);
    const disabled = readDisabledProviders(env);
    const ids = new Set((state.providers ?? []).filter(p => p?.state === 'connected' && !p.disabled)
      .map(p => p.id ?? p.name).filter(id => id && !disabled.has(id)));
    if (!disabled.has('agy') && (options.agySignedIn ?? agySignedIn)(context)) ids.add('agy');
    return { done: ids.size > 0, connectedCount: ids.size, connectedProviders: [...ids], ...(state.error && { authError: state.error }) };
  }

  async function browserStatus() {
    const state = await readBrowser();
    const backend = state.effectiveBackend ?? defaultBrowserBackend;
    const aside = backend === 'aside' ? await (options.probeAside ?? probeAside)(context) : null;
    const installed = { aside: aside?.done ?? Boolean(state.installed?.aside), ego: Boolean(state.installed?.ego) };
    const soul = probeBrowserSoul(context);
    return { backend, installed, soul, asideSupported: state.asideSupported ?? true, egoModel: state.egoModel,
      done: Boolean(installed[backend] && (backend === 'ego' || soul.ready)),
      ...(state.configError && { error: 'Check the existing browser settings before installing.' }) };
  }

  async function companionStatus(models) {
    const state = await readCompanion();
    const enabled = state.settings?.enabled === true;
    // A deliberate off is a valid existing setup. Absence means a new installation.
    const preserved = !enabled && Boolean(state.sessionId || (state.home && existsSync(path.join(state.home, 'settings.json'))));
    // Enabling only asks the engine to open the room. Until it has a session and a
    // provider, setup must not report a working companion.
    return { done: preserved || (enabled && models.done && Boolean(state.sessionId)), enabled, preserved };
  }

  async function buildStatus(phone = phoneChoice()) {
    const auth = modelsStatus();
    const [models, browser, computerUse, segno, auxiliary, mobile] = await Promise.all([
      auth, probe(browserStatus), probe(() => checkCua(context)), probe(async () => companionStatus(await auth)),
      probe(async () => auxiliaryStep({ ...context, connectedProviders: (await auth).connectedProviders })),
      phone && phone !== 'skip' ? probe(() => readPhone({ ...context, phone })) : phoneStatus({ phone }),
    ]);
    const steps = { models, browser: { backend: defaultBrowserBackend, installed: { aside: false, ego: false }, ...browser },
      computerUse, segno, auxiliary, phone: { phone, ...mobile } };
    const totalCount = Object.keys(steps).length;
    const completedCount = Object.values(steps).filter(s => s.done).length;
    return { platform, completedCount, totalCount, allDone: completedCount === totalCount, steps, job };
  }

  async function configureBrowser(asideOnly = false) {
    const current = await browserStatus();
    if (asideOnly && current.backend !== 'aside') throw new OnboardingError('backend', 'The selected browser is ego.');
    if (current.done || current.error) return current;
    if (current.backend === 'ego') return runInstallEgo({ platform });
    if (!current.installed.aside) {
      const result = await (options.installAside ?? installAside)(context);
      if (!result.done) return result;
    }
    applyBrowserSoul({ ...context, target: 'aside', preserveExisting: true });
    return browserStatus();
  }

  async function execute(phone) {
    const { steps } = await buildStatus(phone);
    if (!steps.models.done) throw new OnboardingError('missing-provider', 'Connect a model provider first.');
    if (phoneChoice() !== phone) remember({ phone });
    const ctx = { ...context, connectedProviders: steps.models.connectedProviders };
    const work = {
      computerUse: () => (options.setupComputerUse ?? setupComputerUse)(context),
      browser: configureBrowser,
      segno: async () => {
        const current = await companionStatus(steps.models);
        if (!current.enabled && !current.preserved) await turnOnCompanion();
        return companionStatus(steps.models);
      },
      auxiliary: async () => {
        const configured = await (options.configureAuxiliary ?? configureAuxiliary)(ctx);
        return configured.done ? smoke(ctx) : configured;
      },
      phone: () => (options.setupPhone ?? setupPhone)({ ...context, phone }),
    };
    const order = Object.keys(work).filter(key => !steps[key].done && (key === 'auxiliary' || !steps[key].error) && !(key === 'phone' && phone === 'skip'));
    job = { ...job, planner: null, order };
    for (const key of order) {
      job = { ...job, active: key };
      const result = await probe(work[key]);
      job = { ...job, results: { ...job.results, [key]: result } };
    }
    if (options.installFfmpeg || !process.env.NODE_TEST_CONTEXT) {
      const ffmpegStatus = (options.probeFfmpeg ?? probeFfmpeg)(context);
      if (!ffmpegStatus.done) {
        job = { ...job, active: 'ffmpeg' };
        const result = await probe(() => (options.installFfmpeg ?? installFfmpeg)(context));
        job = { ...job, results: { ...job.results, ffmpeg: result } };
      }
    }
  }

  function start(input) {
    if (running) throw new OnboardingError('busy', 'Setup is already running.', 409);
    const phone = input.phone === undefined ? phoneChoice() : input.phone;
    if (!phoneChoices.has(phone)) throw new OnboardingError('phone-choice', 'Choose android, ios or skip before setup.');
    job = { running: true, active: 'diagnosis', results: {} };
    running = execute(phone).catch(error => { job = { ...job, ...failed(error) }; }).finally(() => {
      job = { ...job, running: false, active: null };
      running = null;
    });
    return running;
  }

  return {
    async handle(action, input = {}) {
      if (['scan', 'inspect', 'import', 'start-import', 'import-progress'].includes(action)) return imports(action, input);
      if (action === 'status') return buildStatus();
      if (action === 'progress') return { job };
      if (action === 'start') { start(input); return { job }; }
      if (action === 'setup') { await start(input); return buildStatus(); }
      if (action === 'install-aside') return configureBrowser(true);
      if (action === 'probe-ffmpeg') return (options.probeFfmpeg ?? probeFfmpeg)(context);
      if (action === 'install-ffmpeg') return (options.installFfmpeg ?? installFfmpeg)(context);
      if (action === 'setup-computer-use') return (options.setupComputerUse ?? setupComputerUse)(context);
      if (action === 'configure-models' || action === 'smoke') {
        const { connectedProviders } = await modelsStatus();
        const run = action === 'smoke' ? smoke : options.configureAuxiliary ?? configureAuxiliary;
        return run({ ...context, connectedProviders });
      }
      if (action === 'install-ego') {
        const result = await runInstallEgo({ platform, downloadOnly: Boolean(input.downloadOnly) });
        return { ...result, status: await buildStatus() };
      }
      if (action === 'apply-browser-soul') {
        let result;
        try {
          const target = input.target == null || input.target === 'auto'
            ? (await browserStatus()).backend
            : input.target;
          result = applyBrowserSoul({ ...context, target });
        }
        catch (error) { throw new OnboardingError('browser-soul-failed', error.message, 500); }
        return { ...result, status: await buildStatus() };
      }
      if (action === 'enable-segno') {
        if (!(await modelsStatus()).done) throw new OnboardingError('missing-provider', 'Connect a model provider first.');
        await turnOnCompanion();
        return buildStatus();
      }
      throw new OnboardingError('unknown-action', 'Unknown onboarding action: ' + action, 404);
    },
  };
}

export async function handleOnboardingRequest(service, request) {
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input = {};
  if (request.method === 'POST') {
    try { input = await request.json(); } catch {
      return Response.json({ error: { code: 'bad-request', message: 'Request body must be JSON.' } }, { status: 400 });
    }
  } else if (request.method === 'GET' && ['status', 'progress', 'scan', 'import-progress'].includes(action)) {
    input = Object.fromEntries(new URL(request.url).searchParams);
  } else {
    return Response.json({ error: { code: 'method', message: 'Use POST for changes.' } }, { status: 405 });
  }
  try {
    return Response.json(await service.handle(action, input));
  } catch (error) {
    const known = error instanceof OnboardingError;
    return Response.json(
      { error: { code: known ? error.code : 'failed', message: error instanceof Error ? error.message : String(error) } },
      { status: known ? error.status : 500 },
    );
  }
}

let shared;
export function onboardingService() {
  shared ??= createOnboardingService();
  return shared;
}
