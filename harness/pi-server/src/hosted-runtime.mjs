import path from 'node:path';
import { RemoteServiceError } from '@earendil-works/chord';
import { realpath } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildStockPiArgs, stockPiSupportEnv } from '../../rubato-pi/src/launch.mjs';
import { INPUT_COMMANDS } from './contracts.mjs';
import { createSessionLink, DELIVER_REQUEST } from './session-link.mjs';
import { COMPANION_ROLE } from '../../companion/companion.mjs';
import { initialCompanionModel } from '../../companion/providers.mjs';
import { clearCompanionEnv, companionEnv, companionModelSelection, validModelSelection } from '../../companion/registry.mjs';
import {
  COMPANION_AGY_PROVIDER,
  COMPANION_MODEL_ENTRY,
  FRESH_COMPANION_WINDOW_SOURCE,
  createCompanionAgyProvider,
  listConfiguredAgyModels,
  resolveCompanionAgy,
} from './companion-agy.mjs';
import { VOICE_FRONT_OPEN_EVENT, openCompanionVoiceFront } from './companion-voice-front.mjs';
import { SCHEDULED_AGY_ENTRY, SCHEDULED_ACCOUNT_ERROR, scheduledAgy } from './scheduled-agy.mjs';
import { installNativeLiveProgress } from './native-live-progress.mjs';
import { archiveSessionFile, DEFAULT_KEEP_WINDOWS, DEFAULT_TRIGGER_WINDOWS } from './session-archive.mjs';

const AGY_ROUTE = Symbol('rubato.hosted.agy-route');
const AGY_INSTANCE_ID_SYMBOL = Symbol.for('rubato.contextNotes.agyInstanceId');
const ROLLOVER_FOR_MODEL_SWITCH = Symbol.for('rubato.contextNotes.rolloverForModelSwitch');
const AGY_DISPOSE = Symbol('rubato.hosted.agy-dispose');
const AGY_STEER_SUB = Symbol('rubato.hosted.agy-steer-sub');
const AGY_USER_STEER = Symbol('rubato.hosted.agy-user-steer');
const VOICE_FRONT_SUB = Symbol('rubato.hosted.voice-front-sub');
const NATIVE_LIVE_PROGRESS = Symbol('rubato.hosted.native-live-progress');
export const AGY_RESTORE_ERROR = Symbol('rubato.hosted.agy-restore-error');
/**
 * The model and thinking level the branch held before the runtime opened. Opening resolves the
 * model before Rubato registers the `agy` provider, so an AGY selection falls back to the default:
 * an empty thread even records that fallback as its latest model_change, which would hide the AGY
 * choice from the restore below.
 */
const SAVED_SELECTION = Symbol('rubato.hosted.saved-selection');

/** Model restoration always wins over discovery. A fresh Pi session can lack
 * a model entirely when only the separate Antigravity sign-in is connected. */
export function openingCompanionSelection(saved, companionId, current, env, hasNativeModel) {
  if (saved) return validModelSelection(saved.data);
  return companionModelSelection(companionId, env) ?? initialCompanionModel(current, env, hasNativeModel);
}

/**
 * Parses an ordinary unified Pi-AGY model selection (`provider: 'agy'`, `modelId: 'main/gemini-4-neon'`
 * or `'sub/gemini-4-neon'` or `'gemini-4-neon'`). Returns null for non-AGY Pi models.
 */
export function parseOrdinaryAgyModel(provider, modelId) {
  if (typeof provider !== 'string' || typeof modelId !== 'string' || !modelId) return null;
  if (provider !== 'agy' && provider !== 'rubato-agy-cli' && provider !== 'rubato-agy-profile') return null;
  let selection;
  try {
    selection = scheduledAgy(`${provider}/${modelId}`, null);
  } catch {
    return null;
  }
  if (!selection) return null;
  return { provider, modelId, selection };
}

/**
 * Normalizes a companion model selection so unified picker slugs (`agy/main/gemini-4-neon`,
 * `agy/sub/gemini-4-neon-medium`) resolve onto the companion's official AGY ACP route.
 */
export function normalizeCompanionAgySelection(selection) {
  if (!selection || typeof selection.model !== 'string' || !selection.model.includes('/')) return selection;
  const split = selection.model.indexOf('/');
  const parsed = parseOrdinaryAgyModel(selection.model.slice(0, split), selection.model.slice(split + 1));
  return parsed ? parsed.selection : selection;
}

/**
 * Merges Pi's reported available models with enriched unified AGY catalog rows,
 * preferring the enriched AGY metadata (`name`, `agyAccount`, `startThinkingLevel`)
 * over Pi's bare registered active model entry.
 */
export function mergeAvailableAgyModels(baseModels, agyModels) {
  if (!Array.isArray(agyModels) || agyModels.length === 0) return baseModels;
  const agyByKey = new Map(agyModels.map(m => [`${m.provider}/${m.id}`, m]));
  const seen = new Set();
  const merged = [];
  for (const model of baseModels) {
    const key = `${model.provider}/${model.id}`;
    seen.add(key);
    const enriched = agyByKey.get(key);
    merged.push(enriched ? { ...model, ...enriched } : model);
  }
  for (const model of agyModels) {
    const key = `${model.provider}/${model.id}`;
    if (!seen.has(key)) merged.push(model);
  }
  return merged;
}

// Stock RPC dispatch resolves even on a rejected set_model. Only its response
// proves that the person selected the fallback model intentionally.
export function acceptNativeModelResponse(runtime, frame) {
  if (frame?.type !== 'response' || frame.command !== 'set_model' || !frame.success) return;
  runtime[AGY_RESTORE_ERROR] = undefined;
  if (runtime[AGY_ROUTE]) {
    runtime[AGY_ROUTE].close();
    runtime[AGY_ROUTE] = undefined;
  }
}

/**
 * Wires ordinary mid-thread AGY model switching, `get_available_models` AGY catalog enrichment,
 * and clean route teardown on switch-back to standard Pi models (Claude/Codex/etc.).
 */
export function createOrdinaryAgyDispatcher({
  runtime,
  metadata,
  scheduled,
  env,
  bound,
  transport,
  pendingAgyModels,
  configureOrdinaryAgy,
  listAgyModels = listConfiguredAgyModels,
}) {
  return async (command) => {
    if (runtime[AGY_RESTORE_ERROR] && (INPUT_COMMANDS.has(command.type) || command.type === 'continue' ||
        (command.type === 'extension_request' && command.name === DELIVER_REQUEST))) {
      return transport.output({ id: command.id, type: 'response', command: command.type,
        success: false, error: runtime[AGY_RESTORE_ERROR] });
    }
    if (!metadata?.companion && !scheduled) {
      if (command.type === 'get_available_models') {
        const agyModels = await listAgyModels(env).catch(() => []);
        if (command.id !== undefined) pendingAgyModels.set(command.id, agyModels);
        try {
          return await bound.dispatch(command);
        } finally {
          if (command.id !== undefined) pendingAgyModels.delete(command.id);
        }
      }
      if (command.type === 'set_model') {
        const parsed = parseOrdinaryAgyModel(command.provider, command.modelId);
        if (parsed) {
          try {
            if (runtime.session.isStreaming) {
              // The model already running this turn is no change, so nothing waits for the turn.
              const current = runtime.session.model;
              const unchanged = !runtime[AGY_RESTORE_ERROR]
                && current?.provider === parsed.provider && current?.id === parsed.modelId;
              if (!unchanged) throw new Error('Wait for the current turn to finish before changing models');
            } else {
              await configureOrdinaryAgy(runtime, metadata, parsed, env);
            }
            runtime[AGY_RESTORE_ERROR] = undefined;
            return transport.output({
              id: command.id,
              type: 'response',
              command: command.type,
              success: true,
              data: runtime.session.model,
            });
          } catch (error) {
            return transport.output({
              id: command.id,
              type: 'response',
              command: command.type,
              success: false,
              error: error.message,
            });
          }
        }
      }
    }
    return bound.dispatch(command);
  };
}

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
    const live = { text };
    if (route) session.resourceLoader?.eventBus?.emit?.('rubato.acp.user-steer', live);
    const prompt = live.notes?.length ? [...live.notes.map(note => note.text), text].join('\n\n') : text;
    if (route && typeof route.steer === 'function' && route.steer({ text: prompt, images })) {
      // Pi's _emit below reaches session listeners, not extension message_start hooks.
      // The old ACP prompt may still be executing tools until this steer is absorbed.
      live.accepted?.(route.steerAbsorbed());
      for (const note of live.notes ?? []) route.markSteered?.(note.messageId);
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
      // Already delivered live into the active AGY turn (and message_start already emitted).
      // Signal "started" so prompt()/steer() do not report "queued", which would leave this
      // message stuck in T3's unreadSteers queue and teleport it below the next steer.
      return 'started';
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

/**
 * Routes another conversation's mid-turn `steer` (session-link `rubato.acp.steer`) straight into
 * an active Antigravity ACP turn and persists/emits its custom message immediately instead of
 * deferring it in Pi's pending custom-message list until the entire ACP turn finishes.
 */
export function installAgyLiveSessionSteer(runtime, getRoute = () => runtime?.[AGY_ROUTE]) {
  const session = runtime?.session;
  const bus = session?.resourceLoader?.eventBus;
  if (!session || typeof bus?.on !== 'function') return () => {};
  let pendingRefresh = false;
  const unsubscribeSession = typeof session.subscribe === 'function'
    ? session.subscribe((event) => {
        if (!pendingRefresh) return;
        if (event?.type === 'turn_end' || event?.type === 'agent_end') {
          pendingRefresh = false;
          session._refreshFinalizedContext?.();
        }
      })
    : () => {};
  const unsubscribeBus = bus.on('rubato.acp.steer', (req) => {
    if (!req || !getRoute()?.steer?.(req)) return;
    req.accepted = true;
    const custom = req.customMessage;
    if (custom && typeof session.sessionManager?.appendCustomMessageEntry === 'function') {
      const appMessage = {
        role: 'custom',
        customType: custom.customType,
        content: custom.content ?? [],
        display: custom.display,
        details: custom.details,
        timestamp: Date.now(),
        rubatoDelivery: 'steer',
      };
      session.sessionManager.appendCustomMessageEntry(
        appMessage.customType,
        appMessage.content,
        appMessage.display,
        appMessage.details,
      );
      pendingRefresh = true;
      session._emit?.({ type: 'message_start', message: appMessage });
      session._emit?.({ type: 'message_end', message: appMessage });
      req.persisted = true;
    }
  });
  return () => {
    unsubscribeBus?.();
    unsubscribeSession?.();
  };
}

/**
 * Connects `call.mjs` inside a companion runtime to the engine's ephemeral voice-front runner
 * (`companion-voice-front.mjs`) over the session eventBus, without touching the main session's
 * model, effort, or history.
 */
export function installCompanionVoiceFrontBridge(runtime, {
  env = process.env,
  cwd,
  agentDir,
  openVoiceFront = openCompanionVoiceFront,
} = {}) {
  const bus = runtime?.session?.resourceLoader?.eventBus;
  if (!bus || typeof bus.on !== 'function' || runtime[VOICE_FRONT_SUB]) return () => {};
  const unsubscribe = bus.on(VOICE_FRONT_OPEN_EVENT, (req) => {
    if (!req || typeof req !== 'object' || req.promise) return;
    req.promise = openVoiceFront({
      voiceModel: req.voiceModel,
      callId: req.callId,
      config: req.config,
      env: req.env ?? env,
      runtime,
      cwd: cwd ?? runtime.session?.sessionManager?.getCwd?.(),
      agentDir,
      onDelegate: req.onDelegate,
      onError: req.onError,
      signal: req.signal,
    });
  });
  const cleanup = () => {
    if (typeof unsubscribe === 'function') unsubscribe();
    runtime[VOICE_FRONT_SUB] = undefined;
  };
  runtime[VOICE_FRONT_SUB] = cleanup;
  const originalDispose = runtime.dispose;
  if (typeof originalDispose === 'function') {
    runtime.dispose = (...args) => {
      cleanup();
      return originalDispose.apply(runtime, args);
    };
  }
  return cleanup;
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

/** Mirror Pi RPC get_commands and get_available_models at registration time.
 * No RPC controller: binding it emits session_start (MCP, notes, terminal, ...).
 * The canonical CLI factory still resolves providers, user extensions, prompts,
 * skills, settings and the default model exactly as for a new conversation. */
export async function registeredCatalogue(session, env) {
  const commands = [];
  const add = (source, name, { description, sourceInfo }) => commands.push({ name, description, source, sourceInfo });
  for (const command of session.extensionRunner.getRegisteredCommands()) add('extension', command.invocationName, command);
  for (const prompt of session.promptTemplates) add('prompt', prompt.name, prompt);
  for (const skill of session.resourceLoader.getSkills().skills) add('skill', `skill:${skill.name}`, skill);
  const accounts = await listConfiguredAgyModels(env).catch(() => []);
  return { commands, models: mergeAvailableAgyModels(session.modelRuntime.getAvailableSnapshot(), accounts),
    model: session.model ?? null, settings: session.settingsManager, thinkingLevel: session.thinkingLevel };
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
  function attachAgyRuntimeLifecycle(runtime, nextRoute) {
    runtime[AGY_ROUTE]?.close();
    runtime[AGY_ROUTE] = nextRoute;
    if (nextRoute) runtime[NATIVE_LIVE_PROGRESS]?.cancelPending?.();
    if (nextRoute && !runtime[AGY_STEER_SUB]) {
      runtime[AGY_STEER_SUB] = installAgyLiveSessionSteer(runtime);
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
  }

  async function configureOrdinaryAgyModel(runtime, metadata, parsed, env) {
    const modelRuntime = runtime.services.modelRuntime;
    const account = await resolveCompanionAgy(parsed.selection, env);
    if (!account) throw new Error(`Antigravity model is unavailable: ${parsed.provider}/${parsed.modelId}`);
    const selectionKey = JSON.stringify(['ordinary', parsed.provider, parsed.modelId, account]);
    const current = runtime.session.model;
    if (runtime[AGY_ROUTE]?.selectionKey === selectionKey &&
        current?.provider === parsed.provider && current?.id === parsed.modelId) {
      return { provider: current.provider, id: current.id, contextWindow: current.contextWindow };
    }
    const [{ createAssistantMessageEventStream }, { getCurrentSystemPrompt }, { kCursorExecResolved }] = await Promise.all([
      load(ai + 'index.js'), load(ai + 'utils/transcript.js'), load(ai + 'utils/block-symbols.js'),
    ]);
    const route = createCompanionAgyProvider({
      ordinary: true,
      companionId: metadata.id,
      account,
      modelId: parsed.modelId,
      getThinkingLevel: () => runtime.session.thinkingLevel,
      resolveAccount: () => resolveCompanionAgy(parsed.selection, env),
      createAssistantMessageEventStream,
      getCurrentSystemPrompt,
      sessionManager: runtime.session.sessionManager,
      markResolved(block) { block[kCursorExecResolved] = true; },
    });
    route.selectionKey = selectionKey;
    modelRuntime.registerProvider(parsed.provider, route.config);
    const model = modelRuntime.getModel(parsed.provider, parsed.modelId);
    try {
      if (!model) throw new Error(`Antigravity model is unavailable: ${parsed.provider}/${parsed.modelId}`);
      if (runtime.session.model?.provider !== parsed.provider || runtime.session.model?.id !== parsed.modelId) {
        await runtime.session.setModel(model);
      }
    } catch (error) {
      route.close();
      throw error;
    }
    attachAgyRuntimeLifecycle(runtime, route);
    return { provider: parsed.provider, id: parsed.modelId, contextWindow: model.contextWindow };
  }

  async function configureSessionModel(runtime, metadata, selection, env, scheduled) {
    if (!selection) return;
    const modelRuntime = runtime.services.modelRuntime;
    const agySelection = scheduled ? selection : normalizeCompanionAgySelection(selection);
    const account = await resolveCompanionAgy(agySelection, env).catch(error => {
      if (!scheduled) throw error;
      // Plain startup exceptions cross the socket as internal errors. Only account lookup
      // failures warrant telling the scheduler to blame the selection.
      throw new RemoteServiceError('service_invalid_value', `${SCHEDULED_ACCOUNT_ERROR} ${selection.instanceId}: ${error.message}`);
    });
    let provider, modelId, nextRoute;
    if (account) {
      const selectionKey = JSON.stringify([account, scheduled]);
      const current = runtime.session.model;
      const agyModelId = scheduled ? `${scheduled.instanceId}/${selection.model}` : account.model;
      if (runtime[AGY_ROUTE]?.selectionKey === selectionKey && current?.provider === runtime[AGY_ROUTE].provider &&
          current?.id === agyModelId) {
        return { provider: current.provider, id: current.id, contextWindow: current.contextWindow, selection };
      }
      const [{ createAssistantMessageEventStream }, { getCurrentSystemPrompt }, { kCursorExecResolved }] = await Promise.all([
        load(ai + 'index.js'), load(ai + 'utils/transcript.js'), load(ai + 'utils/block-symbols.js'),
      ]);
      const route = createCompanionAgyProvider({ companionId: metadata.companionId ?? 'segno',
        account, scheduled, resolveAccount: scheduled ? (() => resolveCompanionAgy(agySelection, env)) : undefined, createAssistantMessageEventStream, getCurrentSystemPrompt,
        sessionManager: runtime.session.sessionManager,
        markResolved(block) { block[kCursorExecResolved] = true; },
      });
      route.selectionKey = selectionKey;
      nextRoute = route;
      provider = route.provider;
      modelId = agyModelId;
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
    attachAgyRuntimeLifecycle(runtime, nextRoute);
    if (runtime.session.sessionManager) {
      if (account?.instanceId) runtime.session.sessionManager[AGY_INSTANCE_ID_SYMBOL] = account.instanceId;
      else delete runtime.session.sessionManager[AGY_INSTANCE_ID_SYMBOL];
    }
    return { provider, id: modelId, contextWindow: model.contextWindow, selection };
  }

  async function preflightCompanionModel(runtime, selection, env, scheduled) {
    if (!selection) return;
    const modelRuntime = runtime.services.modelRuntime;
    const agySelection = scheduled ? selection : normalizeCompanionAgySelection(selection);
    const account = await resolveCompanionAgy(agySelection, env);
    if (account) return;
    const split = selection.model.indexOf('/');
    if (split < 1) throw new Error('Select a valid companion model');
    const provider = selection.model.slice(0, split);
    const modelId = selection.model.slice(split + 1);
    if (provider.startsWith(COMPANION_AGY_PROVIDER)) throw new Error('Select the Antigravity account, not its internal route');
    const model = modelRuntime.getModel(provider, modelId);
    if (!model) throw new Error(`Companion model is unavailable: ${selection.model}`);
    const registry = runtime.session.modelRegistry ?? runtime.services.modelRegistry;
    if (typeof registry?.hasConfiguredAuth === 'function' && !registry.hasConfiguredAuth(model)) {
      throw new Error(`No API key or auth configured for companion model: ${selection.model}`);
    }
    if (typeof registry?.getApiKey === 'function' && typeof registry?.hasConfiguredAuth !== 'function') {
      const key = await registry.getApiKey(model).catch(() => null);
      if (!key) throw new Error(`No API key or auth configured for companion model: ${selection.model}`);
    }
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
    SessionManager,
    async catalogue(folder, signal) {
      const cwd = await realpath(folder);
      const api = await hosted.loadTerminalApi();
      const scope = api.createUiScope({ process: { cwd: () => cwd }, env: { ...workerEnv({ cwd }), RUBATO_SPEED_INDEX: '0' } });
      return scope.run(async () => {
        let runtime;
        try {
          signal.throwIfAborted();
          runtime = await hosted.createRuntime({ cwd }, SessionManager.inMemory(cwd));
          signal.throwIfAborted();
          return await registeredCatalogue(runtime.session, scope.env);
        } finally {
          // Registration itself starts pollers. Run shutdown even without session_start.
          try {
            await announceUnloadOnDispose(runtime)?.dispose();
          } finally {
            runtime?.services?.modelRuntime?.speedIndexStore?.stop?.();
            scope.close();
            await api.releaseHttp?.();
          }
        }
      });
    },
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
      const { validateThemeJson } = await load(base + 'modes/interactive/theme/theme-schema.js');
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
    async createRuntime(metadata, inMemory) {
      if (!inMemory) runMigrations(metadata.cwd);
      if (!inMemory && metadata.file) {
        try {
          archiveSessionFile(metadata.file, { keepWindows: DEFAULT_KEEP_WINDOWS, triggerWindows: DEFAULT_KEEP_WINDOWS + 1 });
        } catch { /* Never block session open if archive rollover fails. */ }
      }
      const parsed = parseArgs(buildStockPiArgs(['--mode', 'rpc']));
      const sessionManager = inMemory ?? SessionManager.open(metadata.file, path.dirname(metadata.file));
      if (!inMemory && sessionManager.getSessionId() !== metadata.id) throw new Error('Persisted session identity changed before open');
      assertSessionCwdExists(sessionManager, metadata.cwd);
      const branch = sessionManager.getBranch();
      const saved = { model: branch.findLast(entry => entry.type === 'model_change'),
        thinkingLevel: branch.findLast(entry => entry.type === 'thinking_level_change')?.thinkingLevel };
      // Use the persisted cwd; never process.chdir in a shared host.
      const cwd = sessionManager.getCwd();
      const api = await hosted.loadTerminalApi();
      const createRuntime = createCliRuntimeFactory({ cwd, agentDir, parsed, appMode: 'rpc',
        startupSettingsManager: SettingsManager.create(cwd, agentDir),
        options: { createExtensionFactories: !inMemory ? api.createExtensionFactories : (ctx) =>
          api.createExtensionFactories(ctx).filter(({ name }) => !['mcp', 'terminal', 'codemode'].includes(name)) },
      });
      const runtime = await createAgentSessionRuntime(createRuntime, { cwd, agentDir, sessionManager });
      const errors = runtime.diagnostics.filter(item => item.type === 'error');
      if (errors.length) {
        await runtime.dispose();
        throw new Error(errors.map(item => item.message).join('\n'));
      }
      runtime[SAVED_SELECTION] = saved;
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
      let scheduled, companionSelection;
      let refresh, refreshController, refreshTimeout;
      return { ...creation,
        createRuntime: () => scope.run(async () => {
          try { runtime = await (creation?.createRuntime ? creation.createRuntime() : hosted.createRuntime(metadata)); }
          finally { creation = undefined; } // Startup's UI/trust callback must not pin a detached terminal.
          announceUnloadOnDispose(runtime);
          runtime[NATIVE_LIVE_PROGRESS] = installNativeLiveProgress(runtime, {
            isManagedExternally: () => Boolean(runtime[AGY_ROUTE]),
          });
          // The live branch, as set_companion_model reads it: a rewound branch keeps its own model.
          const entries = runtime.session.sessionManager.getBranch();
          const routeEntry = entries.findLast(entry => entry.type === 'custom' && entry.customType === SCHEDULED_AGY_ENTRY);
          if (metadata.companion || routeEntry) {
            if (metadata.companion) {
              installCompanionVoiceFrontBridge(runtime, { env: scope.env, cwd: metadata.cwd, agentDir });
            }
            try {
              if (routeEntry) {
                scheduled = scheduledAgy(routeEntry.data.model, routeEntry.data.thinking);
                if (!scheduled) throw new Error('Invalid scheduled Antigravity selection');
                await configureSessionModel(runtime, metadata, scheduled, scope.env, scheduled);
              } else {
                const saved = entries.findLast(entry => entry.type === 'custom' && entry.customType === COMPANION_MODEL_ENTRY);
                const selection = openingCompanionSelection(saved, metadata.companionId, runtime.session.model, scope.env,
                  (provider, model) => Boolean(runtime.services.modelRuntime.getModel(provider, model)));
                await configureSessionModel(runtime, metadata, selection, scope.env);
                companionSelection = selection;
              }
            } catch (error) {
              if (routeEntry) {
                await runtime.dispose();
                throw error;
              }
              // Keep the room editable, but never run a turn on Pi's fallback provider.
              runtime[AGY_RESTORE_ERROR] = `Saved companion model could not be restored (${error.message}). Select an available companion model.`;
            }
          } else {
            // Ordinary Pi thread resumed on a persisted AGY model: restore its ACP route automatically.
            const saved = runtime[SAVED_SELECTION];
            const lastModel = saved ? saved.model : entries.findLast(entry => entry.type === 'model_change');
            const ordinaryAgy = lastModel ? parseOrdinaryAgyModel(lastModel.provider, lastModel.modelId) : null;
            if (ordinaryAgy) {
              try {
                await configureOrdinaryAgyModel(runtime, metadata, ordinaryAgy, scope.env);
                // Opening clamped the level against the fallback model; the AGY model takes the saved one.
                if (saved?.thinkingLevel && runtime.session.thinkingLevel !== saved.thinkingLevel) runtime.session.setThinkingLevel(saved.thinkingLevel);
                runtime[AGY_RESTORE_ERROR] = undefined;
              } catch (error) {
                // Never silently fall back to Claude/Codex when the persisted AGY account cannot restore:
                // let the user inspect history and switch models, but refuse prompts until resolved.
                runtime[AGY_RESTORE_ERROR] =
                  `Saved Antigravity model ${ordinaryAgy.provider}/${ordinaryAgy.modelId} could not be restored (${error?.message ?? error}). Select an available model before sending another message.`;
              }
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
          const pendingAgyModels = new Map();
          let archivePending = false;
          const maybeArchiveIdle = () => {
            if (!archivePending || runtime.session.isStreaming || runtime.session.isCompacting) return;
            archivePending = false;
            const manager = runtime.session.sessionManager;
            const sessionFile = manager?.getSessionFile?.();
            if (!sessionFile) return;
            const leafBefore = manager.getLeafId();
            try {
              const result = archiveSessionFile(sessionFile, {
                keepWindows: DEFAULT_KEEP_WINDOWS,
                triggerWindows: DEFAULT_TRIGGER_WINDOWS,
                commitGuard: () => !runtime.session.isStreaming && !runtime.session.isCompacting && manager.getLeafId() === leafBefore,
              });
              if (result.archived && typeof manager.setSessionFile === 'function') {
                manager.setSessionFile(sessionFile);
              }
            } catch { /* Never fail a live session on background archive rollover. */ }
          };
          const wrappedTransport = {
            ...transport,
            output: (frame) => {
              if (frame?.type === 'compaction_end' && !frame.aborted && !frame.errorMessage) {
                archivePending = true;
                if (!runtime.session.isStreaming) queueMicrotask(maybeArchiveIdle);
              } else if (archivePending && frame?.type === 'agent_end') {
                queueMicrotask(maybeArchiveIdle);
              }
              if (!metadata.companion && !scheduled) acceptNativeModelResponse(runtime, frame);
              if (metadata.companion && frame?.type === 'response' && frame.command === 'get_state' && frame.success && (runtime[AGY_RESTORE_ERROR] || companionSelection)) {
                return transport.output({ ...frame, data: { ...frame.data, companionSelection, companionModelError: runtime[AGY_RESTORE_ERROR] } });
              }
              if (!metadata.companion && !scheduled && frame?.type === 'response' &&
                  frame.command === 'get_available_models' && frame.success && Array.isArray(frame.data?.models)) {
                const agyModels = pendingAgyModels.get(frame.id);
                if (Array.isArray(agyModels) && agyModels.length > 0) {
                  const merged = mergeAvailableAgyModels(frame.data.models, agyModels);
                  return transport.output({ ...frame, data: { ...frame.data, models: merged } });
                }
              }
              return transport.output(frame);
            },
          };
          const controller = await runRpcMode(runtime, wrappedTransport);
          const bound = api.bindUiContext(controller);
          const ordinaryDispatch = createOrdinaryAgyDispatcher({
            runtime,
            metadata,
            scheduled,
            env: scope.env,
            bound,
            transport,
            pendingAgyModels,
            configureOrdinaryAgy: configureOrdinaryAgyModel,
          });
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
              // Direct clients send a prompt without the app's original text. Preserve its
              // origin before Pi normalizes missing app text to null. Wakes, notices and
              // channel deliveries use the session link, not this command.
              if (metadata.companion && command.type === 'prompt' &&
                  command.rubatoOrigin === undefined && command.rubatoAppText === undefined) {
                return ordinaryDispatch({ ...command, rubatoOrigin: 'person' });
              }
              if (command.type !== 'set_companion_model') return ordinaryDispatch(command);
              try {
                if (!metadata.companion) throw new Error('Only a companion room can set its own companion model');
                const selection = validModelSelection(command.modelSelection);
                await settleCompanionRetry(runtime.session);
                const freshContext = command.freshContext === true;
                const previous = runtime.session.sessionManager.getBranch().findLast(entry =>
                  entry.type === 'custom' && entry.customType === COMPANION_MODEL_ENTRY);
                let previousSelection = null;
                if (previous) {
                  try { previousSelection = validModelSelection(previous.data); }
                  catch { /* A malformed marker must not prevent its own replacement. */ }
                } else previousSelection = companionModelSelection(metadata.companionId, scope.env);
                // Preflight and validate the target model BEFORE committing any window rollover.
                await preflightCompanionModel(runtime, selection, scope.env);
                const modelSwitchRollover = freshContext
                  ? runtime.session.sessionManager?.[ROLLOVER_FOR_MODEL_SWITCH]
                  : undefined;
                let hasNotesHook = typeof modelSwitchRollover === 'function';
                if (hasNotesHook) {
                  const rolled = await modelSwitchRollover('model-switch');
                  if (!rolled?.applied) {
                    throw new Error(`Could not roll context window before switching model: ${rolled?.reason ?? 'busy'}`);
                  }
                }
                const result = await configureSessionModel(runtime, metadata, selection, scope.env);
                companionSelection = selection;
                if (JSON.stringify(selection) !== JSON.stringify(previousSelection) || freshContext)
                  runtime.session.sessionManager.appendCustomEntry(COMPANION_MODEL_ENTRY, selection);
                runtime[AGY_RESTORE_ERROR] = undefined;
                if (freshContext && !hasNotesHook) {
                  appendFreshCompanionWindow(runtime.session);
                }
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
export async function settleCompanionRetry(session) {
  // Pi keeps isStreaming true throughout the abortable backoff. Never interrupt a live turn.
  if (session.isRetrying) {
    session.abortRetry();
    await session.waitForIdle();
  }
  if (session.isStreaming || session.isRetrying) throw new Error('Wait for the companion to finish before changing its model');
}

export function appendFreshCompanionWindow(session) {
  const branch = session.sessionManager.getBranch();
  const lastWindow = branch.findLast(entry =>
    entry.type === 'compaction' && entry.details?.source === FRESH_COMPANION_WINDOW_SOURCE);
  const nextWindow = (Number(lastWindow?.details?.window) || 0) + 1;
  const firstKeptEntryId = session.sessionManager.getLeafId();
  if (!firstKeptEntryId) return null;
  const id = session.sessionManager.appendCompaction(
    '',
    firstKeptEntryId,
    0,
    { source: FRESH_COMPANION_WINDOW_SOURCE, window: nextWindow },
    true,
  );
  if (typeof session._refreshFinalizedContext === 'function') {
    session._refreshFinalizedContext();
  } else if (typeof session.agent?.replaceMessages === 'function') {
    session.agent.replaceMessages(session.sessionManager.buildSessionContext().messages);
  }
  return { id, window: nextWindow, firstKeptEntryId };
}

