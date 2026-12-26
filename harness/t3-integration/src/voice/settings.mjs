// 맥 음성 입력 설정(~/.rubato/voice.json)을 읽고 쓴다. 설정 화면(설정 › 채팅 › 음성 입력)과
// voice-setup.mjs 가 같은 파일을 같은 규칙으로 다룬다.
//
// 런타임은 요청마다 이 파일을 다시 본다(바뀐 경우에만 읽는다). 그래서 저장하면 앱을
// 다시 켜지 않아도 다음 녹음부터 바뀐 키와 모델을 쓴다.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { resolveAiGatewayUrl, resolveVoiceHome } from './gateway.mjs';

/** 설정에 모델이 없을 때 쓰는 파일 전사 모델. 근거와 세대 차이는 transcribe.mjs 에 있다. */
export const DEFAULT_VOICE_MODEL = 'gpt-transcribe';

export function voiceConfigPath(env = process.env) {
  return env.RUBATO_VOICE_CONFIG
    ?? path.join(resolveVoiceHome(env), '.rubato', 'voice.json');
}

export class VoiceSettingsError extends Error {
  constructor(code, message, field = undefined, status = 400) {
    super(message);
    this.code = code;
    this.field = field;
    this.status = status;
  }
}

function readRaw(configPath) {
  let text;
  try { text = readFileSync(configPath, 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT') return { config: null, error: null };
    return { config: null, error: 'unreadable' };
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { config: null, error: 'invalid' };
    return { config: parsed, error: null };
  } catch {
    return { config: null, error: 'invalid' };
  }
}

/** 파일이 바뀐 경우에만 다시 읽는 읽기 함수. 반환값은 `{ config, error }` 다. */
export function createVoiceConfigReader(configPath) {
  let stamp = null;
  let last = { config: null, error: null };
  return () => {
    let stat;
    try { stat = statSync(configPath); }
    catch (error) {
      stamp = null;
      last = { config: null, error: error?.code === 'ENOENT' ? null : 'unreadable' };
      return last;
    }
    const next = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
    if (next !== stamp) {
      last = readRaw(configPath);
      stamp = next;
    }
    return last;
  };
}

/** 언어 목록을 모델이 받는 꼴로: 2~3자 기본 부분 태그, 소문자, 겹침 없이, 넷까지. */
export function normalizeLanguages(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : [];
  const codes = [];
  for (const entry of list) {
    const code = typeof entry === 'string' ? entry.trim().toLowerCase().split(/[-_]/)[0] : '';
    if (/^[a-z]{2,3}$/.test(code) && !codes.includes(code)) codes.push(code);
  }
  return codes.slice(0, 4);
}

let systemLanguagesCache = null;
/**
 * 이 맥의 언어: macOS 가 고른 선호 언어들(AppleLanguages), 아니면 이 프로세스의 언어. 개발 용어는
 * 영어로 말하니 영어를 더한다. 받아쓰기 언어를 설정하지 않은 사람의 기본값이다.
 */
export function systemLanguages({ platform = process.platform, read = readAppleLanguages } = {}) {
  if (systemLanguagesCache) return systemLanguagesCache;
  let found = [];
  if (platform === 'darwin') { try { found = normalizeLanguages(read()); } catch { found = []; } }
  if (!found.length) {
    try { found = normalizeLanguages([Intl.DateTimeFormat().resolvedOptions().locale]); } catch { found = []; }
  }
  systemLanguagesCache = normalizeLanguages([...found.slice(0, 2), 'en']);
  return systemLanguagesCache;
}

function readAppleLanguages() {
  const out = execFileSync('defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', timeout: 2000 });
  return [...out.matchAll(/"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?/g)].map((match) => match[1]);
}

/** 받아쓰기가 듣는 언어: 설정에 저장한 것, 없으면 이 맥의 언어. */
export function voiceLanguages(config) {
  const saved = normalizeLanguages(config?.languages);
  return saved.length ? saved : systemLanguages();
}

/** 세션을 열 수 있는 설정인가. 키는 환경변수로도 올 수 있어 여기서 보지 않는다. */
export function voiceConfigUsable(config) {
  return typeof config?.token === 'string' && config.token.length >= 32
    && typeof config.model === 'string' && config.model.trim() !== '';
}

export function voiceApiKey(config, env = process.env) {
  if (typeof config?.openaiApiKey === 'string' && config.openaiApiKey.trim() !== '') return config.openaiApiKey;
  return env.OPENAI_API_KEY || null;
}

function readElevenLabsConfigFile(env = process.env) {
  const home = resolveVoiceHome(env, { fallback: env === process.env ? homedir : null });
  if (!home) return null;
  try {
    const raw = readFileSync(path.join(home, '.config', 'elevenlabs', 'api_key'), 'utf8').trim();
    return raw !== '' ? raw : null;
  } catch {
    return null;
  }
}

/** ElevenLabs 키: voice.json -> ELEVENLABS_API_KEY -> ~/.config/elevenlabs/api_key. */
export function voiceElevenLabsApiKey(config, env = process.env) {
  if (typeof config?.elevenlabsApiKey === 'string' && config.elevenlabsApiKey.trim() !== '') return config.elevenlabsApiKey.trim();
  if (typeof env.ELEVENLABS_API_KEY === 'string' && env.ELEVENLABS_API_KEY.trim() !== '') return env.ELEVENLABS_API_KEY.trim();
  return readElevenLabsConfigFile(env);
}

const VALID_LIVE_PROVIDERS = new Set(['auto', 'elevenlabs', 'openai', 'macos']);

/** 실시간 받아쓰기·통화 전사 제공사 선호: auto(ElevenLabs 우선, OpenAI 폴백) | elevenlabs | openai | macos(macOS 온디바이스 통화 전사). */
export function voiceLiveProvider(config) {
  const raw = typeof config?.liveProvider === 'string' ? config.liveProvider.trim().toLowerCase() : '';
  return VALID_LIVE_PROVIDERS.has(raw) ? raw : 'auto';
}

/** 키는 앞 3자와 끝 4자만 남긴다. 화면과 로그에 키 전체가 나가지 않게. */
export function maskSecret(secret) {
  if (typeof secret !== 'string' || secret === '') return null;
  if (secret.length <= 12) return '…';
  return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}

export const newVoiceToken = () => randomBytes(32).toString('base64url');

function writeAtomic(configPath, config) {
  mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  const temp = `${configPath}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, configPath);
}

/**
 * 바꿀 것만 받아 합쳐 쓴다. `openaiApiKey: null` 은 저장한 키를 지운다(환경변수로
 * 돌아간다). 토큰이 없으면 만들고, 모델이 없으면 기본 모델을 넣는다.
 */
export function updateVoiceConfig(configPath, {
  model, openaiApiKey, elevenlabsApiKey, liveProvider, defaultProjectId, languages, rotateToken = false,
} = {}) {
  const { config: existing, error } = readRaw(configPath);
  if (error) throw new VoiceSettingsError('config-unreadable', `${configPath} could not be read as JSON. Fix or remove it first.`, undefined, 409);
  const next = { ...(existing ?? {}) };
  if (model !== undefined) {
    if (typeof model !== 'string' || model.trim() === '' || /\s/.test(model.trim())) {
      throw new VoiceSettingsError('invalid-model', 'Enter a model id without spaces.', 'model');
    }
    next.model = model.trim();
  }
  if (openaiApiKey === null) delete next.openaiApiKey;
  else if (openaiApiKey !== undefined) {
    const key = typeof openaiApiKey === 'string' ? openaiApiKey.trim() : '';
    if (key.length < 20 || /\s/.test(key)) {
      throw new VoiceSettingsError('invalid-api-key', 'Paste the whole OpenAI API key.', 'openaiApiKey');
    }
    next.openaiApiKey = key;
  }
  if (elevenlabsApiKey === null) delete next.elevenlabsApiKey;
  else if (elevenlabsApiKey !== undefined) {
    const key = typeof elevenlabsApiKey === 'string' ? elevenlabsApiKey.trim() : '';
    if (key.length < 20 || /\s/.test(key)) {
      throw new VoiceSettingsError('invalid-api-key', 'Paste the whole ElevenLabs API key.', 'elevenlabsApiKey');
    }
    next.elevenlabsApiKey = key;
  }
  if (liveProvider === null || liveProvider === 'auto') delete next.liveProvider;
  else if (liveProvider !== undefined) {
    const normalized = typeof liveProvider === 'string' ? liveProvider.trim().toLowerCase() : '';
    if (!VALID_LIVE_PROVIDERS.has(normalized)) {
      throw new VoiceSettingsError('invalid-live-provider', 'Choose auto, elevenlabs, openai, or macos.', 'liveProvider');
    }
    next.liveProvider = normalized;
  }
  if (languages === null || (languages !== undefined && normalizeLanguages(languages).length === 0 && String(languages).trim() === '')) delete next.languages;
  else if (languages !== undefined) {
    const codes = normalizeLanguages(languages);
    if (!codes.length) throw new VoiceSettingsError('invalid-languages', 'Enter language codes such as ko, en.', 'languages');
    next.languages = codes;
  }
  if (defaultProjectId === null) delete next.defaultProjectId;
  else if (typeof defaultProjectId === 'string' && defaultProjectId.trim() !== '') next.defaultProjectId = defaultProjectId.trim();
  if (rotateToken || typeof next.token !== 'string' || next.token.length < 32) next.token = newVoiceToken();
  if (typeof next.model !== 'string' || next.model.trim() === '') next.model = DEFAULT_VOICE_MODEL;
  writeAtomic(configPath, next);
  return next;
}

/** 설정 화면이 보는 상태. 키는 가리고, 단축어 토큰은 복사할 수 있게 그대로 준다. */
export function voiceSettingsStatus(configPath, env = process.env) {
  const { config, error } = readRaw(configPath);
  const savedKey = typeof config?.openaiApiKey === 'string' && config.openaiApiKey.trim() !== '' ? config.openaiApiKey : null;
  const key = savedKey ?? (env.OPENAI_API_KEY || null);
  const savedElKey = typeof config?.elevenlabsApiKey === 'string' && config.elevenlabsApiKey.trim() !== '' ? config.elevenlabsApiKey.trim() : null;
  const envElKey = typeof env.ELEVENLABS_API_KEY === 'string' && env.ELEVENLABS_API_KEY.trim() !== '' ? env.ELEVENLABS_API_KEY.trim() : null;
  const fileElKey = !savedElKey && !envElKey ? readElevenLabsConfigFile(env) : null;
  const elKey = savedElKey ?? envElKey ?? fileElKey;
  const gatewayUrl = resolveAiGatewayUrl(env);
  const usable = voiceConfigUsable(config);
  const liveProvider = voiceLiveProvider(config);
  const hasAnyKey = key !== null || elKey !== null;
  const usingGateway = !hasAnyKey && gatewayUrl !== null;
  const macosSpeechSupported = process.platform === 'darwin';
  const effectiveLiveProvider = liveProvider === 'macos' && macosSpeechSupported
    ? 'macos'
    : liveProvider === 'openai'
      ? 'openai'
      : (elKey !== null || usingGateway)
        ? 'elevenlabs'
        : key !== null
          ? 'openai'
          : 'elevenlabs';
  return {
    configPath,
    configError: error,
    ready: error === null && (hasAnyKey || usingGateway),
    mode: hasAnyKey ? 'custom-key' : usingGateway ? 'gateway' : 'unavailable',
    gatewayUrl,
    model: typeof config?.model === 'string' && config.model.trim() !== '' ? config.model : null,
    defaultModel: DEFAULT_VOICE_MODEL,
    liveProvider,
    effectiveLiveProvider,
    macosSpeech: { supported: macosSpeechSupported },
    apiKey: {
      source: savedKey ? 'settings' : key ? 'environment' : null,
      preview: maskSecret(key),
    },
    elevenlabsApiKey: {
      source: savedElKey ? 'settings' : envElKey ? 'environment' : fileElKey ? 'config-file' : null,
      preview: maskSecret(elKey),
    },
    shortcutToken: usable ? config.token : null,
    /** What dictation listens for now, whether saved, and what it falls back to. */
    languages: voiceLanguages(config),
    languagesSaved: normalizeLanguages(config?.languages).length > 0,
    defaultLanguages: systemLanguages(),
  };
}

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/**
 * 설정 화면의 요청: `POST /rubato/voice/settings/<status|save|rotate-token>`.
 * 인증은 부르는 쪽(T3 서버의 데스크톱 세션)이 이미 했다. 아이폰 토큰으로는 오지 않는다.
 */
export async function handleVoiceSettingsRequest(request, { configPath, env = process.env }) {
  const action = /^\/rubato\/voice\/settings\/([^/]+)$/.exec(new URL(request.url).pathname)?.[1];
  if (request.method !== 'POST' || !action) return json({ error: { code: 'not-found' } }, 404);
  let body = {};
  try {
    const text = await request.text();
    body = text ? JSON.parse(text) : {};
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
  } catch {
    return json({ error: { code: 'invalid-json', message: 'Provide a JSON object' } }, 400);
  }
  try {
    if (action === 'status') return json(voiceSettingsStatus(configPath, env));
    if (action === 'save') {
      const patch = {};
      if ('model' in body) patch.model = body.model;
      if ('openaiApiKey' in body) patch.openaiApiKey = body.openaiApiKey;
      if ('elevenlabsApiKey' in body) patch.elevenlabsApiKey = body.elevenlabsApiKey;
      if ('liveProvider' in body) patch.liveProvider = body.liveProvider;
      if ('languages' in body) patch.languages = body.languages;
      updateVoiceConfig(configPath, patch);
      return json(voiceSettingsStatus(configPath, env));
    }
    if (action === 'rotate-token') {
      updateVoiceConfig(configPath, { rotateToken: true });
      return json(voiceSettingsStatus(configPath, env));
    }
    return json({ error: { code: 'not-found' } }, 404);
  } catch (error) {
    if (error instanceof VoiceSettingsError) {
      return json({ error: { code: error.code, message: error.message, ...(error.field ? { field: error.field } : {}) } }, error.status);
    }
    return json({ error: { code: 'voice-settings-failed', message: 'Could not save the voice settings.' } }, 500);
  }
}
