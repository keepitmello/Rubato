// Settings › Companion and the rail's Segno button, the server half. The T3 server loads this
// module from the Rubato checkout (next to bridge.mjs) and forwards one action per request. The
// companion's files belong to harness/companion: this page reads and writes the same files the
// engine's control tower and the companion's role prompt read. Explicit card choices are delivered
// through the engine; merely reading the room or its HTML cannot send a message.
// Turning the companion on is a saved setting; the engine's control tower picks it up within seconds and
// creates or loads the companion's conversation.
//
// Settings › Companion also shows the Telegram messenger (harness/companion/messenger): the bot it
// talks through, the code that pairs the person's chat, and every message Segno wants to send to
// someone else. Nothing here reaches the engine either; the page writes the same intent and
// decision files the resident messenger reads, and reads back what it did. While the product runs
// no Telegram (messenger/store.mjs TELEGRAM_ENABLED) the page gets no Telegram status, every Telegram
// action is refused, and the panel holds no message for approval.
//
// The route's `thread` action is not here: finding the T3 thread of a session needs the T3
// server's own bindings (RubatoCompanion.ts answers it).
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInnerReader, sessionFile } from './inner.mjs';
import { availableVoiceModels } from './voice-models.mjs';
import { settlementRow, listPresentations, markRead, readPresentation, readPresence } from '../../../companion/presentations.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const companionFile = path.resolve(here, '..', '..', '..', 'companion', 'companion.mjs');
const messengerFile = path.resolve(here, '..', '..', '..', 'companion', 'messenger', 'store.mjs');
const inboxFile = path.resolve(here, '..', '..', '..', 'companion', 'inbox.mjs');
const tgFile = path.resolve(here, '..', '..', '..', 'companion', 'messenger', 'tg.mjs');
const pieceCopyFile = path.resolve(here, '..', '..', '..', 'companion', 'piece-copy.mjs');
// Where the engine reads the default pieces from (rubato-pi system-prompt companionDefaultsDir).
const systemPromptFile = path.resolve(here, '..', '..', '..', 'rubato-pi', 'src', 'system-prompt.mjs');
const registryFile = path.resolve(here, '..', '..', '..', 'companion', 'registry.mjs');
const manageFile = path.resolve(here, '..', '..', '..', 'companion', 'manage.mjs');
const descriptorFile = path.resolve(here, '..', '..', '..', 'pi-server', 'src', 'descriptor.mjs');
const clientFile = path.resolve(here, '..', '..', '..', 'pi-server', 'src', 'client.mjs');

/** The engine's session list, from this profile's engine (pi-server descriptor.mjs). */
export async function engineSessions(env = process.env) {
  return withEngine(env, client => client.list());
}

async function withEngine(env, work) {
  const agentDir = env.RUBATO_PI_CODING_AGENT_DIR || path.join(env.HOME || env.USERPROFILE || homedir(), '.rubato-pi', 'agent');
  const { readDescriptor } = await import(pathToFileURL(descriptorFile).href);
  const { SessionClient } = await import(pathToFileURL(clientFile).href);
  const descriptor = await readDescriptor(path.join(agentDir, 'server', 'connection.json'));
  const client = new SessionClient({ ...descriptor, timeoutMs: 5000 });
  try { await client.connect(); return await work(client); } finally { await client.close().catch(() => {}); }
}

// Only saved outcomes may generate a user message. In particular, never forward
// a draft note that was hidden when its checkbox was selected again.
function keptMessage(proposal, language) {
  const rows = (proposal.items ?? [proposal]).filter(item => item.status === 'declined' && item.reason?.trim());
  if (!rows.length) return null;
  const title = language === 'ko' ? '이 부분은 그대로 둘게.' : 'I’m keeping these as they are:';
  return [title, ...rows.map(item => `• ${item.piece ?? item.kind} · ${item.label.replace(/\s+/g, ' ')}: ${item.reason.trim()}`)].join('\n');
}

export class CompanionRequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Whether the person's own MTProto client can make a bot here. The page polls every few seconds and
// spawning `tg status` each time would be rude, so each server keeps the answer briefly.
const TG_CACHE_MS = 30_000;

/**
 * @param {{ companion?: object, defaultsDir?: string, env?: NodeJS.ProcessEnv }} [options]
 *   `companion` stands in for harness/companion/companion.mjs; `defaultsDir` for the default
 *   pieces' folder; `env.RUBATO_COMPANION_HOME` moves the companion's files (tests).
 */
export function createCompanionService(options = {}) {
  const env = options.env ?? process.env;
  let loaded;
  const profiles = new Map();
  let tgProbe;
  const liveModel = options.liveModel ?? (id => withEngine(env, async client => {
    await client.attach(id);
    return client.command({ type: 'get_state' });
  }));
  async function modelStatus(base, fallback) {
    const saved = await readActiveModelSelection(base.sessionId, fallback);
    if (!base.settings.enabled || !base.sessionId) return { activeModelSelection: saved, modelReady: false };
    const state = await liveModel(base.sessionId).catch(() => null);
    const model = state?.model;
    if (!model?.provider || !model.id || model.provider === 'unknown' || model.id === 'unknown' || state.companionModelError)
      return { activeModelSelection: saved, modelReady: false };
    const effective = model.provider.startsWith('rubato-companion-acp') ? state.companionSelection ?? saved
      : { instanceId: saved?.instanceId ?? 'rubato-pi', model: `${model.provider}/${model.id}` };
    return { activeModelSelection: effective, modelReady: !!effective };
  }
  const modelCache = new Map();
  async function readActiveModelSelection(sessionId, fallback = null) {
    if (!sessionId) return fallback;
    try {
      const file = await sessionFile(sessionId, env);
      if (!file) return fallback;
      const info = await stat(file);
      const cached = modelCache.get(sessionId);
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.value ?? fallback;
      const raw = await readFile(file, 'utf8');
      let found = null;
      const marker = '"rubato.companion-model"';
      let pos = raw.lastIndexOf(marker);
      while (pos >= 0) {
        const start = raw.lastIndexOf('\n', pos) + 1;
        const end = raw.indexOf('\n', pos);
        try {
          const entry = JSON.parse(raw.slice(start, end < 0 ? raw.length : end));
          if (entry?.type === 'custom' && entry.customType === 'rubato.companion-model'
              && typeof entry.data?.instanceId === 'string' && typeof entry.data?.model === 'string') {
            found = { instanceId: entry.data.instanceId, model: entry.data.model };
            break;
          }
        } catch {}
        pos = start > 0 ? raw.lastIndexOf(marker, start - 1) : -1;
      }
      modelCache.set(sessionId, { mtimeMs: info.mtimeMs, size: info.size, value: found });
      return found ?? fallback;
    } catch {
      return fallback;
    }
  }
  // The work between the room's bubbles, read from the companion's session file (inner.mjs).
  const inner = options.inner ?? createInnerReader({ env });
  function botCreation(tg, now = Date.now) {
    if (tgProbe && now() - tgProbe.at < TG_CACHE_MS) return tgProbe.value;
    const value = tg.probeTg({ env });
    tgProbe = { at: now(), value };
    return value;
  }
  const modules = () => (loaded ??= (async () => {
    const companion = options.companion ?? await import(pathToFileURL(companionFile).href);
    const messenger = options.messenger ?? await import(pathToFileURL(messengerFile).href);
    const inbox = options.inbox ?? await import(pathToFileURL(inboxFile).href);
    const tg = options.tg ?? await import(pathToFileURL(tgFile).href);
    const { withCopy } = await import(pathToFileURL(pieceCopyFile).href);
    const manage = options.manage ?? await import(pathToFileURL(manageFile).href);
    const defaultsDir = options.defaultsDir
      ?? (await import(pathToFileURL(systemPromptFile).href)).companionDefaultsDir(env);
    return { companion, messenger, inbox, tg, defaultsDir, withCopy, manage };
  })().catch((error) => {
    loaded = undefined;
    throw new CompanionRequestError(500, 'companion-unavailable', `The companion module could not load: ${error.message}`);
  }));

  const listVoiceModels = options.listVoiceModels ?? availableVoiceModels;

  const status = (companion) => ({
    id: env.RUBATO_COMPANION_ID || 'segno',
    title: companion.readProfile?.(env)?.facts?.name || env.RUBATO_COMPANION_TITLE || companion.COMPANION_TITLE,
    settings: companion.readSettings(env),
    sessionId: companion.readState(env).sessionId ?? null,
    home: companion.companionPaths(env).home,
    steerAllow: companion.STEER_ALLOW_KINDS,
    // Whether this companion takes voice calls (its registry `call.enabled`); the call settings
    // only mean something then.
    calls: callsOn(),
    callEfforts: companion.CALL_EFFORTS,
    voiceModelEfforts: companion.VOICE_MODEL_EFFORTS,
    callVoiceModels: listVoiceModels(env),
  });
  const callsOn = () => {
    try { return JSON.parse(env.RUBATO_COMPANION_CALL || '{}').enabled === true; }
    catch { return false; }
  };
  const invalid = (work) => {
    try { return work(); }
    catch (error) {
      if (error instanceof TypeError) throw new CompanionRequestError(400, 'invalid', error.message);
      throw error;
    }
  };

  const telegramOn = (messenger) => (options.telegram ?? (env.RUBATO_COMPANION_TELEGRAM === '1' || messenger.TELEGRAM_ENABLED)) === true;

  // What Segno holds for the person: the leads it follows and the endings the person has not
  // closed yet. Segno's inbox is Segno's own worklist and stays out of this panel.
  async function panel(companion, messenger) {
    const activeId = env.RUBATO_COMPANION_ID || 'segno';
    const placements = companion.readThreadPlacements(env);
    const ownedHere = (sessionId) => {
      const p = placements[sessionId];
      return !p || p.mode !== 'companion' || p.companionId === activeId;
    };
    const rawPanel = companion.readPanel(env);
    let leads = rawPanel.leads.filter((item) => ownedHere(item.sessionId));
    let finished = rawPanel.finished.filter((item) => ownedHere(item.sessionId));

    // Include leads/endings explicitly moved to this companion from another companion's panel.
    const movedHereIds = new Set(
      Object.entries(placements)
        .filter(([, p]) => p.mode === 'companion' && p.companionId === activeId)
        .map(([sessionId]) => sessionId),
    );
    if (movedHereIds.size > 0) {
      const seenLeads = new Set(leads.map((item) => item.sessionId));
      const seenFinished = new Set(finished.map((item) => `${item.sessionId}:${item.at}`));
      const { companionEnv, listCompanions } = await import(pathToFileURL(registryFile).href);
      for (const profile of listCompanions(env)) {
        if (profile.id === activeId) continue;
        const otherPanel = companion.readPanel(companionEnv(profile.id, env));
        for (const item of otherPanel.leads) {
          if (movedHereIds.has(item.sessionId) && !seenLeads.has(item.sessionId)) {
            seenLeads.add(item.sessionId);
            leads = [...leads, item];
          }
        }
        for (const item of otherPanel.finished) {
          const key = `${item.sessionId}:${item.at}`;
          if (movedHereIds.has(item.sessionId) && !seenFinished.has(key)) {
            seenFinished.add(key);
            finished = [...finished, item];
          }
        }
      }
    }

    const { open, dismissed } = companion.splitDismissed(finished, env);
    // A held message the person already answered leaves the panel now; the messenger applies the
    // answer on its next pass.
    if (!telegramOn(messenger)) return { leads, finished: open, dismissed, held: [] };
    const answered = new Set(messenger.listDecisions(env).map((row) => row.id));
    const held = messenger.listOutbox(env).filter((row) => row.state === 'held' && !answered.has(row.id))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .map((row) => ({ id: row.id, text: row.text, createdAt: row.createdAt,
        to: row.target === 'user' ? null : { chatId: row.target.chatId, name: row.target.name ?? null } }));
    return { leads, finished: open, dismissed, held };
  }

  /** Stop running engine resident services for a removed companion; no-op when the engine is offline. */
  async function stopEngineCompanionServices(companionId) {
    const agentDir = env.RUBATO_PI_CODING_AGENT_DIR || path.join(env.HOME || env.USERPROFILE || homedir(), '.rubato-pi', 'agent');
    const { readDescriptor } = await import(pathToFileURL(descriptorFile).href);
    const { SessionClient } = await import(pathToFileURL(clientFile).href);
    let descriptor;
    try { descriptor = await readDescriptor(path.join(agentDir, 'server', 'connection.json')); }
    catch (error) { if (error?.code === 'ENOENT') return; throw error; }
    const client = new SessionClient({ ...descriptor, timeoutMs: 15_000 });
    try {
      await client.connect();
      await client.stopCompanionServices(companionId);
    } catch (error) {
      const code = error?.code ?? error?.cause?.code;
      if (['ENOENT', 'ECONNREFUSED', 'ECONNRESET'].includes(code) || /ENOENT|ECONNREFUSED|ECONNRESET/.test(String(error?.message ?? ''))) return;
      throw error;
    } finally {
      await client.close().catch(() => {});
    }
  }

  /** A refusal from harness/companion/manage.mjs answers with its own status and code. */
  const managed = async (work) => {
    try { return await work(); }
    catch (error) {
      if (error?.name === 'ManageError') throw new CompanionRequestError(error.status ?? 400, error.code, error.message);
      if (error instanceof TypeError) throw new CompanionRequestError(400, 'invalid', error.message);
      throw error;
    }
  };

  async function handle(action, input, meta) {
    // A new companion: the app makes its home and registers it (manage.mjs createCompanion); the
    // engine starts its control tower within seconds, which opens its conversation.
    // `modelSelection` ({ instanceId, model }, optional) is the Add flow's model choice, kept in the
    // registry entry (registry.mjs companionModelSelection); a malformed one answers 400 and makes nothing.
    if (action === 'create') {
      const { manage, defaultsDir } = await modules();
      const created = await managed(() => manage.createCompanion({ env, defaultsDir, modelSelection: input?.modelSelection }));
      return { companion: { id: created.id, sessionId: null } };
    }
    if (action === 'delete') {
      const id = typeof input?.companionId === 'string' ? input.companionId : typeof input?.id === 'string' ? input.id : '';
      const { manage } = await modules();
      const stopServices = options.stopCompanionServices ?? stopEngineCompanionServices;
      const result = await managed(() => manage.removeCompanion({ id, env, stopServices }));
      profiles.delete(id);
      modelCache.delete(id);
      return { ok: true, id: result.id, removedHome: result.removedHome };
    }
    if (action === 'thread-placements') {
      const { companion } = await modules();
      return {
        placements: companion.readThreadPlacements(env),
        workingDismissed: companion.readWorkingDismissed(env),
      };
    }
    if (action === 'dismiss-working-leads') {
      const { companion } = await modules();
      const ids = Array.isArray(input?.sessionIds) ? input.sessionIds : input?.sessionId;
      const minTimestamp = typeof input?.minTimestamp === 'number' && Number.isFinite(input.minTimestamp)
        ? input.minTimestamp : 0;
      return invalid(() => companion.dismissWorkingLeads(ids, { minTimestamp }, env));
    }
    if (action === 'restore-working-leads') {
      const { companion } = await modules();
      const ids = Array.isArray(input?.sessionIds) ? input.sessionIds : input?.sessionId;
      return invalid(() => companion.restoreWorkingLeads(ids, {}, env));
    }
    if (action === 'promote-thread') {
      const { companion } = await modules();
      const placements = invalid(() =>
        companion.promoteThreadToOrdinary(input?.sessionId, {
          companionId: typeof input?.companionId === 'string' ? input.companionId : null,
        }, env),
      );
      return { placements };
    }
    if (action === 'move-thread-to-companion') {
      const { companion } = await modules();
      const { listCompanions } = await import(pathToFileURL(registryFile).href);
      const registrations = listCompanions(env);
      const targetId = typeof input?.companionId === 'string' ? input.companionId.trim() : '';
      if (!targetId || !registrations.some((profile) => profile.id === targetId)) {
        throw new CompanionRequestError(400, 'invalid', 'Unknown companion.');
      }
      const placements = invalid(() => companion.moveThreadToCompanion(input?.sessionId, targetId, {}, env));
      return { placements };
    }
    if (action === 'theme') {
      const { manageAppTheme } = await import('./theme.mjs');
      try {
        return manageAppTheme(env, input);
      } catch (error) {
        throw new CompanionRequestError(400, 'invalid-theme', error instanceof Error ? error.message : String(error));
      }
    }
    if (action === 'companions' || input?.companionId !== undefined) {
      const { companionEnv, listCompanions } = await import(pathToFileURL(registryFile).href);
      const registrations = listCompanions(env);
      if (action === 'companions') {
        const rows = await (options.listSessions ?? (() => engineSessions(env)))().catch(() => null);
        return { companions: await Promise.all(registrations.map(async profile => {
          const own = serviceFor(profile.id, companionEnv);
          const status = await own.handle('status', { fallback: profile.modelSelection ?? null });
          const about = await own.handle('about', { createdAt: profile.createdAt });
          return {
            ...status, id: profile.id,
            // The name its first meeting gave it, as soon as it is said; null while it has none (the apps
            // show their own words then). Registered companions keep their registry title.
            title: about.name ?? (profile.madeInApp ? null : profile.title),
            profile: about.profile, onboarding: about.onboarding, avatarVersion: about.avatarVersion, pictureSet: about.pictureSet,
            iconVersion: about.iconVersion,
            telegram: profile.telegram === true, madeInApp: profile.madeInApp === true,
            modelSelection: profile.modelSelection ?? null,
            activeModelSelection: status.activeModelSelection,
            conversations: Array.isArray(rows) ? companionConversations(rows, profile.id) : null,
          };
        })) };
      }
      if (typeof input.companionId !== 'string' || !registrations.some(profile => profile.id === input.companionId))
        throw new CompanionRequestError(400, 'invalid', 'Unknown companion.');
      const { companionId, ...request } = input;
      return serviceFor(companionId, companionEnv).handle(action, request, meta);
    }
    const { companion, messenger, inbox, tg, defaultsDir, withCopy, manage } = await modules();
    // Each piece with what it is for (companion/piece-copy.mjs): the page and Segno read the same words.
    const pieces = () => companion.readPieces({ defaultsDir, env }).map(withCopy);
    if (action === 'telegram' && !telegramOn(messenger)) return { telegram: null };
    if ((action.startsWith('telegram-') || action === 'voice-key') && !telegramOn(messenger))
      throw new CompanionRequestError(404, 'telegram-off', 'Telegram is off in Rubato for now.');
    switch (action) {
      case 'status': {
        const base = status(companion);
        return { ...base, ...await modelStatus(base, input?.fallback ?? null) };
      }
      case 'active-model':
        return modelStatus(status(companion), input?.fallback ?? null);
      case 'save-settings': {
        if (!input.patch || typeof input.patch !== 'object') throw new CompanionRequestError(400, 'invalid', 'patch is missing.');
        const { heartbeat } = input.patch;
        const toggleOnly = typeof heartbeat?.enabled === 'boolean' && Object.keys(heartbeat).length === 1;
        if (('heartbeat' in input.patch && !toggleOnly) ||
            ['greetings', 'dailyReport', 'proactivePreferences'].some(key => key in input.patch))
          throw new CompanionRequestError(400, 'invalid', 'Tune the rhythm by talking to the companion.');
        invalid(() => companion.writeSettings(input.patch, env));
        return status(companion);
      }
      case 'telegram':
        return { telegram: { ...messenger.messengerStatus(env), botCreation: await botCreation(tg) } };
      case 'telegram-settings':
        if (!input.patch || typeof input.patch !== 'object') throw new CompanionRequestError(400, 'invalid', 'patch is missing.');
        invalid(() => messenger.writeMessengerSettings(input.patch, env));
        return { telegram: messenger.messengerStatus(env) };
      case 'telegram-pair':
        messenger.writeIntent({ action: 'pair' }, env);
        return { telegram: messenger.messengerStatus(env) };
      case 'telegram-unpair':
        messenger.writeIntent({ action: 'unpair' }, env);
        return { telegram: messenger.messengerStatus(env) };
      case 'telegram-set-token':
        if (typeof input.token !== 'string' || !input.token.trim())
          throw new CompanionRequestError(400, 'invalid', 'A bot token is missing.');
        messenger.writeIntent({ action: 'set-token', token: input.token.trim() }, env);
        return { telegram: messenger.messengerStatus(env) };
      // The Fish Audio key for Segno's voice replies, entered here or given to Segno
      // (harness/companion/settings.mjs); it is never handed back.
      case 'voice-key':
        if (input.key === null) messenger.clearFishKey(env);
        else invalid(() => messenger.writeFishKey(input.key, env));
        return { telegram: messenger.messengerStatus(env) };
      case 'telegram-create-bot':
        messenger.writeIntent({ action: 'create-bot',
          ...(typeof input.name === 'string' && input.name.trim() ? { name: input.name.trim() } : {}),
          ...(typeof input.username === 'string' && input.username.trim() ? { username: input.username.trim() } : {}) }, env);
        return { telegram: messenger.messengerStatus(env) };
      case 'telegram-decide':
        if (typeof input.id !== 'string' || !input.id) throw new CompanionRequestError(400, 'invalid', 'id is missing.');
        invalid(() => messenger.writeDecision(input.id, input.decision,
          { by: 'app', ...(input.text === undefined ? {} : { text: input.text }) }, env));
        return { telegram: messenger.messengerStatus(env) };
      case 'apps': {
        const { manageApps } = await import('./apps.mjs');
        try {
          return await manageApps(env, input, async message => {
            const { sessionId } = companion.readState(env);
            await (options.withEngine ?? withEngine)(env, async client => {
              const rooms = companionConversations(await client.list(), env.RUBATO_COMPANION_ID || 'segno');
              if (!rooms.includes(sessionId)) throw new Error('No current companion room');
              await client.attach(sessionId);
              await client.command({ type: 'prompt', message, streamingBehavior: 'followUp' });
            });
          }, { origin: meta?.origin, localBridge: meta?.localBridge === true });
        } catch (error) {
          throw new CompanionRequestError(400, 'app-error', error.message);
        }
      }
      case 'presentations':
        return listPresentations(env);
      case 'presentation': {
        const presentation = invalid(() => readPresentation(input.key, env));
        if (!presentation) throw new CompanionRequestError(404, 'missing-card', 'This card is no longer available.');
        return { presentation };
      }
      case 'presence':
        return readPresence(env);
      case 'markRead':
        return invalid(() => markRead(input.at, env));
      case 'choose': {
        const { key, actionId, updatedAt } = input;
        if (typeof key !== 'string' || !key.trim() || key.length > 120 || typeof actionId !== 'string' ||
            !actionId.trim() || actionId.length > 80 || !Number.isSafeInteger(updatedAt))
          throw new CompanionRequestError(400, 'invalid', 'A card key, actionId and updatedAt are required.');
        const choice = { companionId: env.RUBATO_COMPANION_ID || 'segno', key, actionId, updatedAt };
        const presentation = await withEngine(env, client => client.choosePresentation(choice));
        if (!presentation) throw new CompanionRequestError(409, 'changed-card', 'This choice is unavailable. Refresh the card.');
        return { presentation };
      }
      // The task panel below Segno's chat: what it follows (the control tower's panel.json) and the
      // messages to other people that wait for the person.
      case 'panel':
        return await panel(companion, messenger);
      // The person closes finished work in the panel; the conversations themselves stay.
      case 'dismiss':
        invalid(() => companion.dismissFinished(input.endings, env));
        return await panel(companion, messenger);
      // Restores closed endings back into the finished list.
      case 'restore':
        invalid(() => companion.restoreFinished(input.endings, env));
        return await panel(companion, messenger);
      // Segno's art for one expression of its space, as a data URL (the route answers JSON to
      // authenticated calls).
      case 'art': {
        const file = invalid(() => companion.stageArtFile(env, input.state ?? 'idle'));
        const data = await readFile(file);
        const mime = file.endsWith('.png') ? 'image/png' : 'image/webp';
        return { art: { url: `data:${mime};base64,${data.toString('base64')}`, version: (await stat(file)).mtimeMs } };
      }
      // The companion's face for the phone's list and room (companion.mjs avatarFile); null when
      // it has none.
      case 'avatar':
      case 'icon': {
        const file = action === 'avatar' ? companion.avatarFile(env) : companion.pictureFile(env, 'icon');
        if (!file) return { [action]: null };
        const data = await readFile(file);
        const mime = file.endsWith('.svg') ? 'image/svg+xml' : file.endsWith('.png') ? 'image/png' : /\.jpe?g$/.test(file) ? 'image/jpeg' : 'image/webp';
        return { [action]: { url: `data:${mime};base64,${data.toString('base64')}`, version: (await stat(file)).mtimeMs } };
      }
      // Segno's inbox: its own issue list, which the daily report reads.
      case 'inbox': {
        const box = inbox.openInbox({ env });
        try {
          return { inbox: { path: box.path,
            items: box.list({ status: input.status ?? 'open', ...(input.source ? { source: String(input.source) } : {}),
              ...(input.unlinked === true ? { unlinked: true } : {}), ...(input.limit ? { limit: Number(input.limit) } : {}) }),
            counts: box.counts() } };
        } finally { box.close(); }
      }
      case 'pieces':
        {
          const { usesProductTexts } = await import(pathToFileURL(registryFile).href);
          const reviewSupported = usesProductTexts(env);
          if (!reviewSupported) companion.clearPersonaReviewRequest(env);
          return {
            pieces: pieces(),
            reviewSupported,
            reviewRequested: reviewSupported ? (companion.readPersonaReviewRequest(env) ?? null) : null,
          };
        }
      // The list row's profile part (the `companions` action): how it calls the person and since when,
      // the first meeting's chips while it lasts, and which picture version to fetch.
      case 'about': {
        const profile = companion.readProfile(env);
        const picture = companion.avatarFile(env);
        const icon = companion.pictureFile(env, 'icon');
        return { profile: manage.profileView(profile, { createdAt: input.createdAt, home: companion.companionPaths(env).home }),
          onboarding: manage.onboardingView(profile), name: profile.facts.name ?? null,
          avatarVersion: picture ? (await stat(picture)).mtimeMs : null, pictureSet: Boolean(companion.pictureFile(env)),
          iconVersion: icon ? (await stat(icon)).mtimeMs : null };
      }
      // The picture from the profile on either device, already cropped square by the client; null clears it.
      case 'set-avatar':
        await managed(() => manage.setPicture(input.image, { env }));
        return handle('avatar', {});
      case 'set-icon':
        await managed(() => manage.setPicture(input.image, { env, slot: 'icon' }));
        return handle('icon', {});
      // What the companion proposed to change about itself, each waiting for the person's apply.
      case 'proposals': {
        // Settings also polls proposals. Only an explicitly visible room can start a meeting.
        const meeting = input?.roomOpen === true && settlementRow(env, { event: 'open', language: input.language });
        const woke = meeting && meeting.opened && !meeting.state.firstGreetingDelivered && !meeting.state.firstChatAt
          ? companion.readState(env).woke : undefined;
        const waking = woke?.pending === 'fresh' || woke?.at !== undefined;
        const includeClosedImages = input?.versioned !== true || input.includeClosedImages === true;
        const result = waking ? { waking: true } : {};
        if (input?.versioned === true) {
          result.revision = manage.proposalRevision({ env, waking, includeClosedImages });
          if (input.revision === result.revision) return { ...result, unchanged: true };
        }
        return { ...result, proposals: manage.listProposals({ env }).map(item => manage.proposalView(item, { env, includeClosedImages })) };
      }
      case 'propose': {
        // Text only: don't expose the engine's local picture file reader over HTTP.
        const reviewId = typeof input.reviewId === 'string' && input.reviewId ? `http:${input.reviewId}` : undefined;
        const card = await managed(() => manage.propose({ items: input.items }, { env, defaultsDir, reviewId }));
        return { proposal: manage.proposalView(card, { env }) };
      }
      case 'apply-proposal':
      case 'decline-proposal':
      case 'decide-proposal': {
        const { proposalId, reason } = input;
        const result = await managed(() => action === 'decide-proposal'
          ? manage.decideProposal(proposalId, input, { env, defaultsDir })
          : action === 'decline-proposal' ? manage.declineProposal(proposalId, { env, defaultsDir, reason })
          : manage.applyProposal(proposalId, { env, defaultsDir, confirmResetCompanionIds: input.confirmResetCompanionIds }));
        const proposal = manage.proposalView(result, { env });
        const message = keptMessage(result, input.language);
        if (!message) return { proposal };
        try {
          const { sessionId } = companion.readState(env);
          if (!sessionId) return { proposal, feedbackFailed: true };
          await (options.withEngine ?? withEngine)(env, async client => {
            const rooms = companionConversations(await client.list(), env.RUBATO_COMPANION_ID || 'segno');
            if (!rooms.includes(sessionId)) throw new Error('No current companion room');
            await client.attach(sessionId);
            await client.command({ type: 'prompt', message, streamingBehavior: 'followUp' });
          });
          return { proposal };
        } catch {
          // The decision is already durable. Do not invite a second application.
          return { proposal, feedbackFailed: true };
        }
      }
      // The two readable cards the companion keeps: who it is, and what it knows about the person.
      case 'summaries':
        return manage.cardsView(companion.readProfile(env));
      // What the companion did between the room's bubbles: a summary per span for the folded lines,
      // and the items of one span when the person opens it (inner.mjs). `boundaries` are the bubble
      // times in ms, oldest first; `after` is where the first span starts.
      case 'inner': {
        const sessionId = companion.readState(env).sessionId;
        const boundaries = Array.isArray(input.boundaries) ? input.boundaries.filter(Number.isFinite) : null;
        if (!boundaries) throw new CompanionRequestError(400, 'invalid', 'boundaries is missing.');
        const after = Number.isFinite(input.after) ? input.after : -Infinity;
        if (input.versioned === true && sessionId && typeof inner.versioned === 'function') {
          const activeId = env.RUBATO_COMPANION_ID || 'segno';
          const placements = companion.readThreadPlacements(env);
          const placementStamp = Object.entries(placements)
            .filter(([, p]) => p.mode === 'companion')
            .map(([id, p]) => `${id}=${p.companionId}@${p.updatedAt ?? 0}`)
            .sort()
            .join(',');
          const rawRevision = typeof input.revision === 'string' && input.revision.includes('#p:')
            ? input.revision.slice(0, input.revision.indexOf('#p:'))
            : input.revision;
          const prevStamp = typeof input.revision === 'string' && input.revision.includes('#p:')
            ? input.revision.slice(input.revision.indexOf('#p:') + 3)
            : '';
          const effectiveRevision = prevStamp === placementStamp ? rawRevision : undefined;
          const result = await inner.versioned(sessionId, { boundaries, after, view: input.view, revision: effectiveRevision });
          if (!result) return result;
          const nextRevision = result.revision && placementStamp ? `${result.revision}#p:${placementStamp}` : result.revision;
          if (result.unchanged === true) return nextRevision === result.revision ? result : { ...result, revision: nextRevision };
          if (input.view === 'work-ids' || input.view === 'launches') {
            const movedAway = new Set(
              Object.entries(placements)
                .filter(([, p]) => p.mode === 'companion' && p.companionId !== activeId)
                .map(([id]) => id),
            );
            const movedHere = Object.entries(placements)
              .filter(([, p]) => p.mode === 'companion' && p.companionId === activeId)
              .map(([id]) => id);
            const workIds = new Set((result.workSessionIds ?? []).filter((id) => !movedAway.has(id)));
            for (const id of movedHere) workIds.add(id);
            return {
              ...result,
              revision: nextRevision,
              workSessionIds: [...workIds],
              ...(Array.isArray(result.launches)
                ? { launches: result.launches.filter((item) => !item.sessionId || !movedAway.has(item.sessionId)) }
                : {}),
            };
          }
          return { ...result, revision: nextRevision };
        }
        return { spans: sessionId ? await inner.summaries(sessionId, boundaries, after) : boundaries.concat(null).map(() => null) };
      }
      case 'inner-items': {
        const sessionId = companion.readState(env).sessionId;
        const after = Number.isFinite(input.after) ? input.after : -Infinity;
        const until = Number.isFinite(input.until) ? input.until : null;
        if (input.versioned === true) return inner.versionedSpan(sessionId, after, until, input.revision);
        return { items: sessionId ? await inner.span(sessionId, after, until) : [] };
      }
      // The kind of work the companion's tool does right now ('search', 'file', 'terminal', 'other')
      // or null, for the room's typing bubble while it works on the person's message (inner.mjs
      // liveWork), and the steps it took after `after`, the person's latest message (liveSteps).
      case 'live': {
        const sessionId = companion.readState(env).sessionId;
        const after = Number.isFinite(input.after) ? input.after : -Infinity;
        return sessionId ? await inner.live(sessionId, after) : { work: null, steps: [] };
      }
      case 'save-piece':
        if (typeof input.id !== 'string') throw new CompanionRequestError(400, 'invalid', 'id is missing.');
        invalid(() => companion.writePiece(input.id, input.text, { defaultsDir, env }));
        return { pieces: pieces() };
      case 'acknowledge-update':
        if (typeof input.id !== 'string') throw new CompanionRequestError(400, 'invalid', 'id is missing.');
        {
          const { usesProductTexts } = await import(pathToFileURL(registryFile).href);
          if (!usesProductTexts(env)) {
            companion.clearPersonaReviewRequest(env);
            throw new CompanionRequestError(400, 'invalid', 'Manual default review is only available for product companions.');
          }
        }
        const acknowledged = invalid(() => companion.acknowledgePieceUpdate(input.id, { defaultsDir, env }));
        return { pieces: pieces(), acknowledged };
      // "Have Segno review it": a request file the engine's control tower wakes Segno for. The page never
      // wakes a conversation itself, and it never merges a default into the person's file.
      case 'review-persona':
        {
          const { usesProductTexts } = await import(pathToFileURL(registryFile).href);
          if (!usesProductTexts(env)) {
            companion.clearPersonaReviewRequest(env);
            throw new CompanionRequestError(400, 'invalid', 'Manual default review is only available for product companions.');
          }
        }
        invalid(() => companion.requestPersonaReview(env));
        return { pieces: pieces(), reviewRequested: companion.readPersonaReviewRequest(env) ?? null };
      default:
        throw new CompanionRequestError(404, 'unknown-action', `Unknown action: ${action}`);
    }
  }
  function serviceFor(id, companionEnv) {
    if (!profiles.has(id)) profiles.set(id, createCompanionService({ ...options, env: companionEnv(id, env) }));
    return profiles.get(id);
  }

  // A fork and an older launch may have no opening handoff. Share the room's
  // incremental reader with the inventory, not a scan on each shell request.
  let launches;
  async function ownLaunchIds() {
    const companion = options.companion ?? await import(pathToFileURL(companionFile).href);
    const id = companion.readState(env).sessionId;
    if (!id) return [];
    const result = await inner.versioned(id, { boundaries: [], after: -Infinity, view: 'work-ids', revision: launches?.revision });
    if (!result.unchanged) launches = result;
    return launches.workSessionIds;
  }
  async function launchedSessions() {
    const { companionEnv, listCompanions } = await import(pathToFileURL(registryFile).href);
    const groups = await Promise.all(listCompanions(env).map(({ id }) => serviceFor(id, companionEnv).ownLaunchIds()));
    return groups.flat();
  }
  return { handle, ownLaunchIds, launchedSessions };
}

export async function handleCompanionRequest(service, request) {
  if (request.method !== 'POST')
    return Response.json({ error: { code: 'method', message: 'Use POST.' } }, { status: 405 });
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input;
  try { input = await request.json(); } catch {
    return Response.json({ error: { code: 'bad-request', message: 'Request body must be JSON.' } }, { status: 400 });
  }
  try {
    const meta = request.headers.get('x-rubato-local-bridge') === '1'
      ? { origin: new URL(request.url).origin, localBridge: true }
      : undefined;
    return Response.json(await service.handle(action, input ?? {}, meta));
  } catch (error) {
    const known = error instanceof CompanionRequestError;
    return Response.json({ error: { code: known ? error.code : 'failed', message: error instanceof Error ? error.message : String(error) } },
      { status: known ? error.status : 500 });
  }
}

/**
 * Every conversation the engine holds with `companionId`'s mark: the one it runs in now and any it
 * ran in before. None of them is a thread of the sidebar's (the rail opens the current one).
 */
export function companionConversations(rows, companionId) {
  return rows.filter((row) => row?.companion === true && (row.companionId ?? 'segno') === companionId
    && typeof row.sessionId === 'string').map((row) => row.sessionId);
}

let shared;
/** The instance the T3 server uses. */
export function companionService() {
  shared ??= createCompanionService();
  return shared;
}
