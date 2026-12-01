import path from 'node:path';
import { RemoteServiceError } from '@earendil-works/chord';
import { realpath } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildStockPiArgs, stockPiSupportEnv } from '../../rubato-pi/src/launch.mjs';
import { createSessionLink } from './session-link.mjs';
import { COMPANION_ROLE, applyGeminiRhythmDefaults } from '../../companion/companion.mjs';
import { clearCompanionEnv, companionEnv, companionModelSelection, validModelSelection } from '../../companion/registry.mjs';
import { COMPANION_AGY_PROVIDER, COMPANION_MODEL_ENTRY, createCompanionAgyProvider, resolveCompanionAgy } from './companion-agy.mjs';
import { SCHEDULED_AGY_ENTRY, SCHEDULED_ACCOUNT_ERROR, scheduledAgy } from './scheduled-agy.mjs';

const AGY_ROUTE = Symbol('rubato.hosted.agy-route');
const AGY_DISPOSE = Symbol('rubato.hosted.agy-dispose');
const AGY_STEER_SUB = Symbol('rubato.hosted.agy-steer-sub');
const AGY_USER_STEER = Symbol('rubato.hosted.agy-user-steer');

/**
 * Routes a person's mid-turn `steer` (from T3 web/mobile or CLI) straight into an active
 * Antigravity ACP turn instead of leaving it in Pi's steering queue until `streamSimple` ends.
 * Persists the user entry immediately so the UI shows it and records its entry id on the route
 * so the next turn does not replay it to AGY.
 */
export function installAgyLiveUserSteer(runtime, getRoute = () => runtime?.[AGY_ROUTE]) {
  const session = runtime?.session;
  if (!session || typeof session._queueSteer !== 'function' || session[AGY_USER_STEER]) return () => {};
  const originalQueueSteer = session._queueSteer.bind(session);
  let pendingRefresh = false;
  const unsubscribe = typeof session.subscribe === 'function'
    ? session.subscribe((event) => {
        if (!pendingRefresh) return;
        if (event?.type === 'turn_end' || event?.type === 'agent_end') {
          pendingRefresh = false;
          session._refreshFinalizedContext?.();
        }
      })
    : () => {};
  session._queueSteer = async function agyLiveQueueSteer(text, images, inputId) {
    const route = getRoute();
    if (route && typeof route.steer === 'function' && route.steer({ text, images })) {
      const content = [];
      if (typeof text === 'string' && text.length > 0) content.push({ type: 'text', text });
      if (Array.isArray(images)) content.push(...images);
      const message = {
        role: 'user',
        content,
        timestamp: Date.now(),
      };
      session._inputLifecycle?.bindMessage?.(inputId, message, {
        delivery: 'steer',
        text,
        images,
        pending: false,
      });
      const entryId = session.sessionManager?.appendMessage?.(message);
      if (entryId) {
        session._entryIdsByMessage?.set?.(message, entryId);
        route.markSteered?.(entryId);
      }
      pendingRefresh = true;
      session._emit?.({ type: 'message_start', message });
      session._emit?.({ type: 'message_end', message });
      return;
    }
    return originalQueueSteer(text, images, inputId);
  };
  session[AGY_USER_STEER] = true;
  return () => {
    unsubscribe?.();
    session._queueSteer = originalQueueSteer;
    session[AGY_USER_STEER] = undefined;
  };
}

// One engine process is a profile boundary. Do not let a second caller repin
// process-level configuration while an existing profile has live runtimes.
let identity;
// Every runtime in this engine gets the same link; the profile server binds it to
// the host and socket once they exist. Extensions see only the six methods.
let sessionLink;

const UNLOAD_DISPOSE = Symbol('rubato.hosted.unload-dispose');

/**
 * A hosted worker is disposed when the host reclaims it (idle unload after the last
 * presentation detached, or server stop), never because the user quit: the session file
 * survives and the next attach resumes it. Stock `dispose()` announces
 * `session_shutdown reason:"quit"`, which the task lifecycle reads as "dispose every child",
 * so a lead's team members were destroyed 60s after its tab detached. The rpc controller
 * calls `dispose()` with no arguments, so bind the reason here: the original cleanup runs
 * unchanged (the session-ui patch lets it take a reason) and only announces `unload`.
 * A runtime that already carries a lifecycle (the CLI cursor) keeps its own dispose.
 */
export function announceUnloadOnDispose(runtime) {
  if (!runtime || runtime.lifecycle || runtime.dispose?.[UNLOAD_DISPOSE]) return runtime;
  const original = runtime.dispose;
  const dispose = () => original.call(runtime, 'unload');
  dispose[UNLOAD_DISPOSE] = true;
  runtime.dispose = dispose;
  return runtime;
}

/**
 * One runtime's own environment: what the CLI that created it carried, or the engine's. The
 * companion's conversation (harness/companion) runs under its own role, whoever opens it.
 */
export function workerEnv(metadata, creation, base = process.env) {
  const inherited = creation?.env ?? base;
  return metadata?.companion
    ? { ...companionEnv(metadata.companionId, inherited), RUBATO_PI_ROLE: COMPANION_ROLE }
    : clearCompanionEnv(inherited);
}

export async function loadHostedRuntime({ runtimeRoot, agentDir }) {
  if (!path.isAbsolute(runtimeRoot ?? '') || !path.isAbsolute(agentDir ?? '')) throw new TypeError('Hosted runtime requires absolute runtimeRoot and agentDir');
  const root = await realpath(runtimeRoot);
  agentDir = await realpath(agentDir);
  const key = JSON.stringify([root, agentDir]);
  if (identity && identity !== key) throw new Error('One engine process cannot host different runtime builds or profiles');
  identity = key;
  sessionLink ??= createSessionLink();
  const load = file => import(pathToFileURL(path.join(root, file)).href);
  const { prepareRubatoCandidate } = await load('rubato-features/rubato-components/candidate-main.mjs');
  if (typeof prepareRubatoCandidate !== 'function') throw new Error('Build does not support hosted runtimes; rebuild the candidate');
  Object.assign(process.env, stockPiSupportEnv());
  const { createRubatoExtensionFactories } = await prepareRubatoCandidate(agentDir);
  const base = 'node_modules/@earendil-works/pi-coding-agent/dist/';
  const { createCliRuntimeFactory, main } = await load(base + 'main.js');
  const { parseArgs } = await load(base + 'cli/args.js');
  const { createAgentSessionRuntime, AgentSessionRuntime } = await load(base + 'core/agent-session-runtime.js');
  const { SettingsManager } = await load(base + 'core/settings-manager.js');
  const { SessionManager } = await load(base + 'core/session-manager.js');
  const { assertSessionCwdExists } = await load(base + 'core/session-cwd.js');
  const { runRpcMode } = await load(base + 'modes/rpc/rpc-mode.js');
  const { runMigrations } = await load(base + 'migrations.js');
  const ai = 'node_modules/@earendil-works/pi-ai/dist/';
  async function configureSessionModel(runtime, metadata, selection, env, scheduled) {
    if (!selection) return;
    const modelRuntime = runtime.services.modelRuntime;
    const account = await resolveCompanionAgy(selection, env).catch(error => {
      if (!scheduled) throw error;
      // Plain startup exceptions cross the socket as "Internal server error".
      // Only account lookup failures warrant telling the scheduler to blame the selection.
      throw new RemoteServiceError('service_invalid_value', `${SCHEDULED_ACCOUNT_ERROR} ${selection.instanceId}: ${error.message}`);
    });
    let provider, modelId, nextRoute;
    if (account) {
      const selectionKey = JSON.stringify([account, scheduled]);
      const current = runtime.session.model;
      if (runtime[AGY_ROUTE]?.selectionKey === selectionKey && current?.provider === runtime[AGY_ROUTE].provider &&
          current?.id === (scheduled ? `${scheduled.instanceId}/${selection.model}` : selection.model)) {
        return { provider: current.provider, id: current.id, contextWindow: current.contextWindow, selection };
      }
      const [{ createAssistantMessageEventStream }, { getCurrentSystemPrompt }, { kCursorExecResolved }] = await Promise.all([
        load(ai + 'index.js'), load(ai + 'utils/transcript.js'), load(ai + 'utils/block-symbols.js'),
      ]);
      const route = createCompanionAgyProvider({ companionId: metadata.companionId ?? 'segno',
        account, scheduled, resolveAccount: scheduled && (() => resolveCompanionAgy(selection, env)), createAssistantMessageEventStream, getCurrentSystemPrompt,
        sessionManager: runtime.session.sessionManager,
        markResolved(block) { block[kCursorExecResolved] = true; },
      });
      route.selectionKey = selectionKey;
      nextRoute = route;
      provider = route.provider;
      modelId = scheduled ? `${scheduled.instanceId}/${selection.model}` : selection.model;
      modelRuntime.registerProvider(provider, route.config);
    } else {
      const split = selection.model.indexOf('/');
      if (split < 1) throw new Error('Select a valid companion model');
      provider = selection.model.slice(0, split);
      modelId = selection.model.slice(split + 1);
      if (provider.startsWith(COMPANION_AGY_PROVIDER)) throw new Error('Select the Antigravity account, not its internal route');
    }
    const model = modelRuntime.getModel(provider, modelId);
    try {
      if (!model) throw new Error(`Companion model is unavailable: ${selection.model}`);
      if (runtime.session.model?.provider !== provider || runtime.session.model?.id !== modelId) {
        await runtime.session.setModel(model);
      }
    } catch (error) {
      nextRoute?.close();
      throw error;
    }
    runtime[AGY_ROUTE]?.close();
    runtime[AGY_ROUTE] = nextRoute;
    if (nextRoute && !runtime[AGY_STEER_SUB]) {
      runtime[AGY_STEER_SUB] = runtime.session.resourceLoader?.eventBus?.on?.('rubato.acp.steer', (req) => {
        if (req && runtime[AGY_ROUTE]?.steer?.(req)) req.accepted = true;
      }) ?? true;
    }
    if (nextRoute && !runtime[AGY_USER_STEER]) {
      runtime[AGY_USER_STEER] = installAgyLiveUserSteer(runtime);
    }
    if (nextRoute && !runtime[AGY_DISPOSE]) {
      const dispose = runtime.dispose;
      runtime.dispose = (...args) => {
        if (typeof runtime[AGY_STEER_SUB] === 'function') runtime[AGY_STEER_SUB]();
        runtime[AGY_STEER_SUB] = undefined;
        if (typeof runtime[AGY_USER_STEER] === 'function') runtime[AGY_USER_STEER]();
        runtime[AGY_USER_STEER] = undefined;
        runtime[AGY_ROUTE]?.close();
        runtime[AGY_ROUTE] = undefined;
        return dispose.apply(runtime, args);
      };
      runtime[AGY_DISPOSE] = true;
    }
    return { provider, id: modelId, contextWindow: model.contextWindow, selection };
  }
  if (typeof createCliRuntimeFactory !== 'function') throw new Error('Build does not expose the canonical CLI runtime factory');
  let sessionHost;
  const getSessionWriter = (file, id) => {
    if (!file) return;
    const worker = sessionHost?.getSessionWorker(id);
    const manager = worker?.runtime?.session.sessionManager;
    if (!manager) return;
    if (manager.getSessionFile() === file) return manager;
    try { if (realpathSync(file) === worker.metadata.file) return manager; } catch {}
  };
  const hosted = {
    bindHost(host) { sessionHost = host; },
    sessionLink,
    runRpcMode,
    /** The process gate every agent loop of this build waits at during a restart; none in an older build. */
    async loadDrainGate() {
      try { return (await load('node_modules/@earendil-works/pi-agent-core/dist/rubato-features/drain-gate/gate.mjs')).rubatoDrainGate; }
      catch (error) { if (error?.code === 'ERR_MODULE_NOT_FOUND') return undefined; throw error; }
    },
    async loadTerminalApi() {
      const context = await load('rubato-features/session-ui/context.mjs');
      const theme = await load(base + 'modes/interactive/theme/theme.js');
      const { validateThemeJson } = await load(base + 'modes/interactive/theme/theme-json.js');
      theme.setThemeJsonValidator(validateThemeJson);
      const http = await load(base + 'core/http-dispatcher.js');
      return { ...context, ...theme, main, parseArgs, AgentSessionRuntime, createAgentSessionRuntime,
        createUiScope(options) { const scope = context.createUiScope(options); scope.getSessionWriter = getSessionWriter; return scope; },
        configureHttp(settingsManager) {
          http.applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
          http.configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());
        },
        releaseHttp: http.releaseScopedHttpDispatcher,
        createExtensionFactories: ctx => createRubatoExtensionFactories({ ...ctx, env: context.uiProcess.env, hosted: true,
          sessionLink: sessionLink.api }).extensionFactories };
    },
    async createRuntime(metadata) {
      runMigrations(metadata.cwd);
      const parsed = parseArgs(buildStockPiArgs(['--mode', 'rpc']));
      const sessionManager = SessionManager.open(metadata.file, path.dirname(metadata.file));
      if (sessionManager.getSessionId() !== metadata.id) throw new Error('Persisted session identity changed before open');
      assertSessionCwdExists(sessionManager, metadata.cwd);
      // Use the persisted cwd; never process.chdir in a shared host.
      const cwd = sessionManager.getCwd();
      const api = await hosted.loadTerminalApi();
      const createRuntime = createCliRuntimeFactory({ cwd, agentDir, parsed, appMode: 'rpc',
        startupSettingsManager: SettingsManager.create(cwd, agentDir),
        options: { createExtensionFactories: api.createExtensionFactories },
      });
      const runtime = await createAgentSessionRuntime(createRuntime, { cwd, agentDir, sessionManager });
      const errors = runtime.diagnostics.filter(item => item.type === 'error');
      if (errors.length) {
        await runtime.dispose();
        throw new Error(errors.map(item => item.message).join('\n'));
      }
      return runtime;
    },
  };
  // Actor context outlives any terminal and keeps its cwd/network pool independent
  // of the presentation that originally opened it. A GUI request re-enters this
  // context; native TUI subscribers still carry their own rendering context.
  hosted.createWorkerOptions = async () => {
    const api = await hosted.loadTerminalApi();
    return (metadata, creation) => {
      const scope = api.createUiScope({ process: { cwd: () => metadata.cwd }, env: workerEnv(metadata, creation) });
      const fromCli = Boolean(creation?.createRuntime);
      let runtime;
      let scheduled;
      let refresh, refreshController, refreshTimeout;
      return { ...creation,
        createRuntime: () => scope.run(async () => {
          try { runtime = await (creation?.createRuntime ? creation.createRuntime() : hosted.createRuntime(metadata)); }
          finally { creation = undefined; } // Startup's UI/trust callback must not pin a detached terminal.
          announceUnloadOnDispose(runtime);
          const entries = runtime.session.sessionManager.getEntries();
          const routeEntry = entries.findLast(entry => entry.type === 'custom' && entry.customType === SCHEDULED_AGY_ENTRY);
          if (metadata.companion || routeEntry) {
            try {
              if (routeEntry) {
                scheduled = scheduledAgy(routeEntry.data.model, routeEntry.data.thinking);
                if (!scheduled) throw new Error('Invalid scheduled Antigravity selection');
                await configureSessionModel(runtime, metadata, scheduled, scope.env, scheduled);
              } else {
                const saved = entries.findLast(entry => entry.type === 'custom' && entry.customType === COMPANION_MODEL_ENTRY);
                const selection = saved ? validModelSelection(saved.data)
                  : companionModelSelection(metadata.companionId, scope.env);
                await configureSessionModel(runtime, metadata, selection, scope.env);
              }
            } catch (error) {
              await runtime.dispose();
              throw error;
            }
          }
          api.configureHttp(runtime.services.settingsManager);
          // GUI actors need the same native theme/catalog bootstrap even when
          // there is no terminal main. No watcher belongs to an invisible actor.
          api.initTheme(runtime.services.settingsManager.getTheme(), false);
          if (!fromCli && !scope.env.PI_OFFLINE) {
            refreshController = new AbortController();
            refreshTimeout = setTimeout(() => refreshController.abort(), 15000);
            refresh = runtime.services.modelRuntime.refresh({ signal: refreshController.signal })
              .catch(() => {}).finally(() => clearTimeout(refreshTimeout));
          }
          return runtime;
        }),
        runRpcMode: (runtime, transport) => scope.run(async () => {
          const controller = await runRpcMode(runtime, transport);
          const bound = api.bindUiContext(controller);
          return { ...controller,
            dispatch: async command => {
              if (command.type === 'set_model' && (scheduled || (metadata.companion &&
                  runtime.session.model?.provider.startsWith(COMPANION_AGY_PROVIDER)))) {
                const current = runtime.session.model;
                if (scheduled && (command.provider !== current?.provider || command.modelId !== current?.id)) {
                  return transport.output({ id: command.id, type: 'response', command: command.type, success: false,
                    error: `This scheduled thread uses ${scheduled.instanceId}/${scheduled.model}. Start a new thread to use another model.` });
                }
                // The room has a native T3 carrier. The adapter can replay its
                // last Pi choice during reconnect; only the companion model
                // command can change an active ACP route.
                return transport.output({ id: command.id, type: 'response', command: command.type,
                  success: true, data: runtime.session.model });
              }
              if (command.type !== 'set_companion_model') return bound.dispatch(command);
              try {
                if (!metadata.companion) throw new Error('Only a companion room can set its own companion model');
                if (runtime.session.isStreaming) throw new Error('Wait for the companion to finish before changing its model');
                const selection = validModelSelection(command.modelSelection);
                const freshContext = command.freshContext === true;
                const previous = runtime.session.sessionManager.getBranch().findLast(entry =>
                  entry.type === 'custom' && entry.customType === COMPANION_MODEL_ENTRY);
                const previousSelection = previous ? validModelSelection(previous.data)
                  : companionModelSelection(metadata.companionId, scope.env);
                const result = await configureSessionModel(runtime, metadata, selection, scope.env);
                if (JSON.stringify(selection) !== JSON.stringify(previousSelection) || freshContext)
                  runtime.session.sessionManager.appendCustomEntry(COMPANION_MODEL_ENTRY, selection);
                if (freshContext) {
                  appendFreshCompanionWindow(runtime.session);
                }
                applyGeminiRhythmDefaults(previousSelection, selection, scope.env);
                return transport.output({ id: command.id, type: 'response', command: command.type, success: true, data: result });
              } catch (error) {
                return transport.output({ id: command.id, type: 'response', command: command.type, success: false, error: error.message });
              }
            },
            close: bound.close,
            activatePresentation: () => scope.run(async () => {
              api.configureHttp(runtime.services.settingsManager);
              await controller.activatePresentation();
            }),
          };
        }),
        disposeContext: () => scope.run(async () => {
          scope.close(); refreshController?.abort(); clearTimeout(refreshTimeout);
          await refresh; await api.releaseHttp?.();
        }),
      };
    };
  };
  return hosted;
}
export function appendFreshCompanionWindow(session) {
  const branch = session.sessionManager.getBranch();
  const lastWindow = branch.findLast(entry =>
    entry.type === 'compaction' && entry.details?.source === 'new-window');
  const nextWindow = (Number(lastWindow?.details?.window) || 0) + 1;
  const firstKeptEntryId = session.sessionManager.getLeafId();
  if (!firstKeptEntryId) return null;
  const id = session.sessionManager.appendCompaction(
    '',
    firstKeptEntryId,
    0,
    { source: 'new-window', window: nextWindow },
    true,
  );
  if (typeof session._refreshFinalizedContext === 'function') {
    session._refreshFinalizedContext();
  } else if (typeof session.agent?.replaceMessages === 'function') {
    session.agent.replaceMessages(session.sessionManager.buildSessionContext().messages);
  }
  return { id, window: nextWindow, firstKeptEntryId };
}

