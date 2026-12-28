// Which companion a call reaches and how it sounds. Everything comes from the places that already
// own it: the registry (~/.rubato/companions.json) for the call bridge, and the companion's
// messenger settings for its voice, so a call speaks in the same voice as its voice replies. A
// companion without a chosen voice cannot be called; no voice is picked for it here.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { accountHome } from '../home.mjs';
import { companionEnv, listCompanions } from '../registry.mjs';
import { readMessengerSettings } from '../messenger/store.mjs';
import { fishRoute, pronunciationText } from '../messenger/voice.mjs';

export class CallSetupError extends Error {
  constructor(message) { super(message); this.name = 'CallSetupError'; }
}

function readVoiceConfig(env = process.env) {
  const file = env.RUBATO_VOICE_CONFIG ?? path.join(accountHome(env), '.rubato', 'voice.json');
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

/** The OpenAI key the app's own voice input uses (~/.rubato/voice.json), else OPENAI_API_KEY. */
export function readOpenAiKey(env = process.env) {
  const key = readVoiceConfig(env)?.openaiApiKey;
  if (typeof key === 'string' && key.trim()) return key.trim();
  return env.OPENAI_API_KEY?.trim() || null;
}

/**
 * A LiveKit Cloud project's key pair for the full turn detector (v1), which only runs on LiveKit
 * Inference: LIVEKIT_INFERENCE_API_KEY / _SECRET, else ~/.rubato/call/livekit-cloud.json
 * `{ apiKey, apiSecret }`. This Mac's own LiveKit key pair is a different one and never used here.
 */
export function readLiveKitCloud(env = process.env) {
  const fromEnv = { apiKey: env.LIVEKIT_INFERENCE_API_KEY?.trim(), apiSecret: env.LIVEKIT_INFERENCE_API_SECRET?.trim() };
  if (fromEnv.apiKey && fromEnv.apiSecret) return fromEnv;
  try {
    const file = path.join(env.RUBATO_CALL_HOME ?? path.join(accountHome(env), '.rubato', 'call'), 'livekit-cloud.json');
    const { apiKey, apiSecret } = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof apiKey === 'string' && apiKey.trim() && typeof apiSecret === 'string' && apiSecret.trim())
      return { apiKey: apiKey.trim(), apiSecret: apiSecret.trim() };
  } catch {}
  return null;
}

/** The ElevenLabs key: ~/.rubato/voice.json, else ELEVENLABS_API_KEY, else ~/.config/elevenlabs/api_key. */
export function readElevenLabsKey(env = process.env) {
  const saved = readVoiceConfig(env)?.elevenlabsApiKey;
  if (typeof saved === 'string' && saved.trim()) return saved.trim();
  if (env.ELEVENLABS_API_KEY?.trim()) return env.ELEVENLABS_API_KEY.trim();
  try { return readFileSync(path.join(accountHome(env), '.config', 'elevenlabs', 'api_key'), 'utf8').trim() || null; }
  catch { return null; }
}

const VALID_CALL_STT_PROVIDERS = new Set(['auto', 'elevenlabs', 'openai', 'macos']);

/**
 * Preferred realtime transcription provider for calls: RUBATO_CALL_STT_PROVIDER override first,
 * else ~/.rubato/voice.json liveProvider ('auto' | 'elevenlabs' | 'openai' | 'macos').
 */
export function readSttProvider(env = process.env) {
  const raw = env.RUBATO_CALL_STT_PROVIDER ?? readVoiceConfig(env)?.liveProvider;
  if (typeof raw !== 'string') return 'auto';
  const normalized = raw.trim().toLowerCase();
  return VALID_CALL_STT_PROVIDERS.has(normalized) ? normalized : 'auto';
}

/** Preferred dictation/call languages from ~/.rubato/voice.json, or null when unset. */
export function readVoiceLanguages(env = process.env) {
  const raw = readVoiceConfig(env)?.languages;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  const cleaned = list
    .filter(entry => typeof entry === 'string')
    .map(entry => entry.trim())
    .filter(Boolean);
  return cleaned.length ? cleaned : null;
}

/**
 * Voice engines a call can use, all in the companion's own voice. The first is its voice-reply
 * setting; the others are there to compare by ear. ElevenLabs needs a key and a voice the person
 * chose there (`call.elevenlabsVoiceId` in the profile), since a Fish voice id means nothing to it.
 */
export function voiceChoices(companion, env = process.env) {
  const fish = [...new Set([companion.voice.model, 's2.1-pro', 'drama-3'])].map((model, at) => ({
    id: `fish:${model}`, provider: 'fish', model, voiceId: companion.voice.voiceId,
    label: at === 0 ? `Fish ${model} (기본)` : `Fish ${model}`, ready: true }));
  const key = readElevenLabsKey(env), voiceId = companion.elevenlabsVoiceId;
  const reason = !key ? 'ElevenLabs 키가 없어' : !voiceId ? `${companion.title}의 ElevenLabs 목소리가 없어` : null;
  const eleven = ['eleven_v4_turbo', 'eleven_v4'].map(model => ({
    id: `elevenlabs:${model}`, provider: 'elevenlabs', model, voiceId, label: `ElevenLabs ${model.replace('eleven_', '')}`,
    ready: !reason, ...(reason ? { reason } : {}) }));
  return [...fish, ...eleven];
}

/** Companions that can take a call now, and why the rest cannot. Never throws for one bad profile. */
export function callableCompanions(env = process.env) {
  return listCompanions(env).map(profile => {
    try { return { id: profile.id, title: profile.title, ready: true, ...describe(resolveCompanion(profile.id, env)) }; }
    catch (error) { return { id: profile.id, title: profile.title, ready: false, reason: error.message }; }
  });
}

const describe = companion => ({ voiceId: companion.voice.voiceId, model: companion.voice.model,
  voices: voiceChoices(companion).map(({ id, label, ready, reason }) => ({ id, label, ready, reason })) });

export function resolveCompanion(id, env = process.env) {
  const own = companionEnv(id, env);
  const title = own.RUBATO_COMPANION_TITLE;
  const call = JSON.parse(own.RUBATO_COMPANION_CALL || '{}');
  if (!call.enabled) throw new CallSetupError(`${title} has no call bridge turned on`);
  const { voice } = readMessengerSettings(own);
  if (!voice.voiceId) throw new CallSetupError(`no voice is chosen for ${title} yet`);
  const route = fishRoute(own);
  if (!route) throw new CallSetupError(`no Fish Audio key is set up for ${title} and the AI gateway is disabled`);
  return {
    id, title,
    bridge: { url: `http://${call.host?.includes(':') ? `[${call.host}]` : call.host ?? '127.0.0.1'}:${call.port}`, token: call.token ?? null },
    voice, fishKey: route.key ?? `rubato-device:${route.deviceId}`, fishBaseURL: route.gatewayUrl,
    userLabel: call.userLabel ?? null,
    // Words the transcription should expect: who is on the call, and names the person says often
    // (`call.keywords` in the profile), so 세뇨 is not written down as 새뉴.
    keywords: [...new Set([title, call.companionLabel, call.userLabel, ...(Array.isArray(call.keywords) ? call.keywords : [])]
      .filter(word => typeof word === 'string' && word.trim()).map(word => word.trim()))],
    elevenlabsVoiceId: typeof call.elevenlabsVoiceId === 'string' ? call.elevenlabsVoiceId : null,
    speakable: text => pronunciationText(text, own),
  };
}
