import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { modelSwitch, queueSwitch } from '../../companion/model-switch.mjs';
import { catalogSlugs } from '../../../packages/model-core/src/product-model-catalog.mjs';
import { privateOutput } from './connections-files.mjs';
import {
  DEFAULT_COMPANION_ID, clearCompanionEnv, companionEnv, listCompanions,
  listExternalCompanions, registryPath, validModelSelection,
} from '../../companion/registry.mjs';
import {
  CALL_EFFORTS, DOCS_CADENCES, DOCS_ROOT_MODES, DREAM_REASONING_LEVELS, HEARTBEAT_MINUTES,
  HEARTBEAT_JITTER_MINUTES, STEER_ALLOW_KINDS, VOICE_MODEL_EFFORTS, readSettings, writeSettings,
} from '../../companion/companion.mjs';
import { MAX_PROACTIVE_CAP, proactivePreferences, writeProactivePreferences } from '../../companion/home.mjs';
import {
  clearFishKey, messengerStatus, readHandoff, readIntent, readMessengerSettings, readPairing,
  writeDecision, writeFishKey, writeIntent, writeMessengerSettings,
} from '../../companion/messenger/store.mjs';

const post = (ctx, action, body = {}) => ctx.request(`/rubato/companion/${action}`, { method: 'POST', body });

// A companion thread inherits its own home. Resolve the requested id from the workspace instead.
function workspace({ home, env }) {
  const scoped = clearCompanionEnv(env);
  return { ...scoped, HOME: path.dirname(home),
    RUBATO_COMPANIONS_FILE: scoped.RUBATO_COMPANIONS_FILE || path.join(home, 'companions.json'),
    RUBATO_DEFAULT_COMPANION_HOME: scoped.RUBATO_DEFAULT_COMPANION_HOME || path.join(home, 'companion') };
}

function patchOf(patch, shape) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length)
    throw new Error('Provide a non-empty settings patch.');
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(shape, key)) throw new Error('Unknown setting; use show to inspect the available fields.');
    const inner = shape[key];
    if (key !== 'targets' && key !== 'voiceModel' && inner && typeof inner === 'object' && !Array.isArray(inner)) patchOf(value, inner);
  }
  return patch;
}

const callKeys = ['enabled', 'host', 'port', 'token', 'stateDir', 'transcriptDir', 'recordTranscripts',
  'turnTimeoutMs', 'briefFile', 'voiceToneFile', 'userLabel', 'companionLabel', 'keywords', 'elevenlabsVoiceId'];

function publicCall(call = { enabled: false }) {
  return { ...Object.fromEntries(callKeys.filter(k => k !== 'token' && Object.hasOwn(call, k)).map(k => [k, call[k]])),
    tokenConfigured: Boolean(call.token) };
}

// registry.mjs exposes create/remove but no capability patch. Use its exclusive lock file and
// validate the entire candidate with the same readers before the atomic replace.
function capabilities(env, id, patch) {
  patchOf(patch, { telegram: false, call: Object.fromEntries(callKeys.map(k => [k, null])) });
  if (patch.telegram !== undefined && typeof patch.telegram !== 'boolean') throw new Error('telegram must be boolean.');
  for (const [key, value] of Object.entries(patch.call ?? {})) {
    const valid = key === 'keywords' ? Array.isArray(value) && value.every(word => typeof word === 'string')
      : ['enabled', 'recordTranscripts'].includes(key) ? typeof value === 'boolean'
      : ['port', 'turnTimeoutMs'].includes(key) ? Number.isSafeInteger(value) && value > 0
      : (key === 'token' && value === null) || (typeof value === 'string' && value.trim());
    if (!valid) throw new Error('Invalid call setting type.');
  }
  const file = registryPath(env), lock = `${file}.lock`, temp = `${file}.${randomUUID()}.tmp`;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
  try {
    let data;
    try { data = JSON.parse(readFileSync(file, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Cannot read companions.json.');
      data = { companions: [] };
    }
    const entry = id === DEFAULT_COMPANION_ID ? (data.default ??= {}) : data.companions.find(row => row.id === id);
    if (!entry) throw new Error('Unknown companion.');
    if (patch.telegram !== undefined) entry.telegram = patch.telegram;
    if (patch.call) {
      const current = entry.call ?? listCompanions(env).find(profile => profile.id === id)?.call;
      entry.call = { ...current, ...patch.call };
      if (entry.call.token === null) delete entry.call.token;
    }
    writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    const check = { ...env, RUBATO_COMPANIONS_FILE: temp };
    listCompanions(check);
    listExternalCompanions('validate', check);
    renameSync(temp, file);
    return { companionId: id, telegram: entry.telegram === true, call: publicCall(entry.call),
      ...(patch.call ? { next: 'Check calls for readiness in a few seconds. An ongoing call keeps its settings until hangup.' } : {}) };
  } finally {
    rmSync(temp, { force: true });
    rmSync(lock, { force: true });
  }
}

function telegramView(env) {
  const { settings, fishKey, bot, handoff, pairing, waiting } = messengerStatus(env);
  const intent = readIntent(env);
  return { settings, fishKeyConfigured: Boolean(fishKey), botConfigured: Boolean(bot.token),
    username: bot.username, pairing: pairing.status, lastResult: handoff.result,
    pending: intent && intent.at !== handoff.intentAt ? intent.action : null,
    waiting: waiting.map(({ id, createdAt }) => ({ id, createdAt })) };
}

function queueTelegram(env, intent) {
  const current = readIntent(env);
  if (current && current.at !== readHandoff(env).intentAt)
    throw new Error('Telegram still has a pending request. Wait for the messenger, then check show.');
  writeIntent(intent, env);
  return { queued: intent.action };
}

export const companions = {
  description: 'Companion lifecycle, model, rhythm, Telegram, voice replies and call bridge. Show optionally takes companionId and proposals:true for its review cards.',
  operations: {
    create: 'Create and enable a companion with optional modelSelection:{instanceId,model}.',
    delete: 'Remove companionId and its app-created home. The built-in companion cannot be deleted.',
    model: 'Switch the running companionId to modelSelection:{instanceId,model,options?}; freshContext?:boolean.',
    settings: 'Set companionId, patch matching settings in show (enabled, heartbeat.quietHours, greetings.morningTime/nightTime (HH:MM), dream, call.effort, call.voiceModel, etc.).',
    propose: 'Create a persona review for companionId, items:[{piece,label,before,after}]. Reuse reviewId to revise an open card.',
    'decide-proposal': 'Only for the user’s explicit choice, never the companion itself. Supply companionId, proposalId, applyIds and declineIds covering the shown revision, optional reasons keyed by declined ID. Flat cards use proposalId as their sole item ID.',
    preferences: 'Set companionId, text for proactive outreach preferences.',
    capabilities: 'Set companionId, patch:{telegram?:boolean,call?:{enabled,port,host?,token?,...}}. Use distinct loopback ports; null clears token.',
    'telegram-settings': 'Set companionId, patch:{enabled?,approvalRequired?,outbound?,voice?:{voiceId?,model?,temperature?}}. Voice also applies to calls.',
    'telegram-set-token': 'Queue BotFather verification for companionId, token via $env/$file. Check pending and lastResult before pairing.',
    'telegram-create-bot': 'Queue creation for companionId, optional name and username. Requires local tg login.',
    'telegram-pair': 'Request a pairing code for companionId. When pending, use telegram-code to save it privately.',
    'telegram-code': 'Save companionId’s pending pairing code to a private file for the user; never paste the code into chat.',
    'telegram-unpair': 'Disconnect the Telegram chat for companionId.',
    'telegram-decide': 'Set companionId, waiting id, decision approve or reject, optional edited text for approval.',
    'voice-key': 'Set the Fish Audio key for companionId with key via $env/$file or null to clear.',
  },
  async show(ctx, { companionId, proposals } = {}) {
    if (proposals === true) {
      if (!companionId || typeof companionId !== 'string') throw new Error('companionId is required.');
      const result = await post(ctx, 'proposals', { companionId });
      return { values: result.proposals.filter(card => card.status !== 'superseded').map(({ image, ...card }) => card) };
    }
    const env = workspace(ctx);
    const profiles = listCompanions(env);
    const { companions: rows } = await post(ctx, 'companions');
    const selected = rows.filter(row => companionId === undefined || row.id === companionId);
    if (companionId !== undefined && !selected.length) throw new Error('Unknown companion.');
    return {
      values: selected.map(({ id, title, sessionId, modelSelection, activeModelSelection, madeInApp }) => {
        const own = companionEnv(id, env);
        const profile = profiles.find(p => p.id === id);
        return { id, title, sessionId, madeInApp, modelSelection, activeModelSelection,
          modelSwitch: modelSwitch(own, sessionId), settings: readSettings(own), proactivePreferences: proactivePreferences(own),
          call: publicCall(profile.call), telegram: { registered: profile.telegram, ...telegramView(own) } };
      }),
      choices: { companionId: profiles.map(p => p.id), models: catalogSlugs(),
        instanceId: 'Use the configured Rubato provider instance ID for provider/model slugs. For a bare Gemini model ID use its Antigravity account instance ID.',
        heartbeatEveryMinutes: HEARTBEAT_MINUTES,
        heartbeatJitterMinutes: HEARTBEAT_JITTER_MINUTES, maxDailyCap: MAX_PROACTIVE_CAP,
        callEffort: CALL_EFFORTS, voiceModelEffort: VOICE_MODEL_EFFORTS,
        callVoiceModels: rows[0]?.callVoiceModels ?? [], callFields: callKeys, steerAllow: STEER_ALLOW_KINDS,
        docsCadence: DOCS_CADENCES, docsRootMode: DOCS_ROOT_MODES, dreamReasoning: DREAM_REASONING_LEVELS },
    };
  },
  async change(ctx, operation, input = {}) {
    const { companionId, modelSelection, patch } = input;
    if (operation === 'create') {
      const { companion } = await post(ctx, 'create', modelSelection === undefined ? {} : { modelSelection: validModelSelection(modelSelection) });
      return { companionId: companion.id };
    }
    if (!companionId || typeof companionId !== 'string') throw new Error('companionId is required.');
    const env = workspace(ctx);
    const own = companionEnv(companionId, env);
    switch (operation) {
      case 'propose': return post(ctx, operation, { companionId, items: input.items, reviewId: input.reviewId });
      case 'decide-proposal': {
        const { proposalId, applyIds, declineIds, reasons, language } = input;
        const { proposal: { image, ...proposal }, feedbackFailed } = await post(ctx, operation,
          { companionId, proposalId, applyIds, declineIds, reasons, language });
        return { proposal, ...(feedbackFailed && { feedbackFailed }) };
      }
      case 'delete': {
        const { removedHome } = await post(ctx, 'delete', { companionId });
        return { companionId, removedHome };
      }
      case 'model': {
        const { sessionId } = await post(ctx, 'status', { companionId });
        const { threadId } = sessionId ? await post(ctx, 'thread', { sessionId }) : {};
        if (!threadId) throw new Error('Enable the companion and wait for its conversation to open.');
        if (ctx.sessionId && ctx.sessionId === sessionId && ctx.env.RUBATO_PI_ROLE === 'companion') {
          const queued = queueSwitch(own, sessionId, threadId, modelSelection, input.freshContext === true);
          return { companionId, ...queued, next: 'Queued, not applied yet. End this turn; verify modelSwitch and activeModelSelection with show companions afterward.' };
        }
        await ctx.request('/rubato/companion-room/model', { method: 'POST',
          body: { threadId, modelSelection, freshContext: input.freshContext === true } });
        return { companionId, threadId };
      }
      case 'capabilities': return capabilities(env, companionId, patch);
      case 'settings': return { settings: writeSettings(patchOf(patch, readSettings(own)), own) };
      case 'preferences': writeProactivePreferences(input.text, own); return { companionId };
      case 'voice-key':
        if (input.key === null) clearFishKey(own);
        else writeFishKey(input.key, own);
        return { companionId, fishKeyConfigured: telegramView(own).fishKeyConfigured };
      case 'telegram-settings':
        return { settings: writeMessengerSettings(patchOf(patch, readMessengerSettings(own)), own) };
    }
    if (own.RUBATO_COMPANION_TELEGRAM !== '1') throw new Error('Enable telegram with capabilities first.');
    switch (operation) {
      case 'telegram-set-token':
        if (typeof input.token !== 'string' || !input.token.trim()) throw new Error('Provide token via $env or $file.');
        return queueTelegram(own, { action: 'set-token', token: input.token.trim() });
      case 'telegram-create-bot': return queueTelegram(own, { action: 'create-bot', name: input.name, username: input.username });
      case 'telegram-pair': return queueTelegram(own, { action: 'pair' });
      case 'telegram-unpair': return queueTelegram(own, { action: 'unpair' });
      case 'telegram-code': {
        const pairing = readPairing(own);
        if (pairing.status !== 'pending' || !pairing.code) throw new Error('No pending Telegram code.');
        const save = await privateOutput(ctx);
        return { codeFile: await save('telegram.txt', pairing.code) };
      }
      case 'telegram-decide':
        if (!telegramView(own).waiting.some(row => row.id === input.id)) throw new Error('Unknown waiting message.');
        return writeDecision(input.id, input.decision, { text: input.text }, own);
      default: throw new Error('Unknown companion operation.');
    }
  },
};
