// Voice replies share the companion's Fish Audio settings and gateway route with calls.
//
// Roo synthesizes WAV and encodes Opus with ffmpeg; this asks Fish for Opus directly, so nothing
// outside Node is needed and the audio is still compressed once.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveAiGatewayUrl, resolveVoiceDeviceId } from '../../t3-integration/src/voice/gateway.mjs';
import { DEFAULT_VOICE_TEMPERATURE, messengerPaths, readFishKey, readMessengerSettings } from './store.mjs';

export const FISH_ENDPOINT = 'https://api.fish.audio/v1/tts';
// Roo's measured choices: `balanced` latency does not grow with length; temperature 0.3 made
// repeated takes steadier with no loss of expression (tts-adapter.ts).
export const FISH_LATENCY = 'balanced';
export const FISH_TEMPERATURE = DEFAULT_VOICE_TEMPERATURE;
export const VOICE_MAX_CHARS = 2000;
const OUTPUT_TTL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 60_000;

export class VoiceError extends Error {
  constructor(message) { super(message); this.name = 'VoiceError'; }
}

export function fishRoute(env) {
  const key = readFishKey(env);
  if (key) return { key };
  const gatewayUrl = resolveAiGatewayUrl(env);
  return gatewayUrl ? { gatewayUrl, deviceId: resolveVoiceDeviceId(env) } : null;
}

/** The voice note's length from its last Ogg page: granule position (48 kHz) less Opus pre-skip. */
export function oggOpusSeconds(bytes) {
  const buffer = Buffer.from(bytes);
  const last = buffer.lastIndexOf('OggS');
  const head = buffer.indexOf('OpusHead');
  if (last < 0 || last + 14 > buffer.length) return undefined;
  const granule = Number(buffer.readBigUInt64LE(last + 6));
  const preSkip = head >= 0 && head + 12 <= buffer.length ? buffer.readUInt16LE(head + 10) : 0;
  const seconds = Math.round((granule - preSkip) / 48_000);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

function pruneOld(dir, now) {
  try {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      try { if (now - statSync(file).mtimeMs > OUTPUT_TTL_MS) rmSync(file, { force: true }); } catch {}
    }
  } catch {}
}

/** A private pronunciation dictionary changes synthesis input only, never text or history. */
export function pronunciationText(text, env = process.env) {
  const file = env.RUBATO_COMPANION_TTS_PRONUNCIATION_FILE;
  if (!file) return text;
  let rules;
  try {
    rules = JSON.parse(readFileSync(file, 'utf8')).rules.filter(rule =>
      typeof rule?.from === 'string' && rule.from && typeof rule.to === 'string');
  } catch { return text; }
  let spoken = '', index = 0;
  while (index < text.length) {
    const rule = rules.find(rule => text.startsWith(rule.from, index));
    if (rule) { spoken += rule.to; index += rule.from.length; }
    else spoken += text[index++];
  }
  return spoken;
}

/**
 * One voice note for `text`: `{ path, durationSec? }`. Errors name what is missing (no voice chosen,
 * no key) and never carry the key.
 */
export async function synthesizeVoice(text, { env = process.env, fetch: call = globalThis.fetch, now = Date.now,
  baseUrl = env.RUBATO_FISH_API_URL || FISH_ENDPOINT } = {}) {
  const spoken = String(text ?? '').trim();
  if (!spoken) throw new VoiceError('nothing to say');
  if (spoken.length > VOICE_MAX_CHARS) throw new VoiceError(`too long for a voice note: ${spoken.length} characters (at most ${VOICE_MAX_CHARS})`);
  const { voice } = readMessengerSettings(env);
  if (!voice.voiceId) throw new VoiceError(`no voice is chosen for ${env.RUBATO_COMPANION_TITLE || 'Segno'} yet`);
  const route = fishRoute(env);
  if (!route) throw new VoiceError('no Fish Audio key is set up and the AI gateway is disabled');
  const auth = route.key ? { authorization: `Bearer ${route.key}` } : { 'x-rubato-device-id': route.deviceId };
  let response;
  try {
    response = await call(route.key ? baseUrl : `${route.gatewayUrl}/v1/tts`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', model: voice.model },
      body: JSON.stringify({ text: pronunciationText(spoken, env), reference_id: voice.voiceId, format: 'opus', opus_bitrate: 48000,
        latency: FISH_LATENCY, temperature: voice.temperature ?? FISH_TEMPERATURE }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new VoiceError(`the voice request failed (${error?.name ?? 'Error'})`);
  }
  if (!response.ok) throw new VoiceError(`Fish Audio answered HTTP ${response.status}`);
  const audio = Buffer.from(await response.arrayBuffer());
  if (audio.length === 0) throw new VoiceError('Fish Audio returned no audio');
  if (audio.subarray(0, 4).toString('latin1') !== 'OggS') throw new VoiceError('Fish Audio did not return an Ogg/Opus voice note');
  const dir = messengerPaths(env).voice;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  pruneOld(dir, now());
  const file = path.join(dir, `segno-${now()}-${Math.random().toString(36).slice(2, 8)}.ogg`);
  writeFileSync(file, audio, { mode: 0o600 });
  const durationSec = oggOpusSeconds(audio);
  return { path: file, ...(durationSec ? { durationSec } : {}) };
}
