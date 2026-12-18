import { createPresenceTracker } from './targets.mjs';
import { createSessionStore } from './sessions.mjs';
import { createSubmitter } from './submit.mjs';
import { createVoiceService } from './service.mjs';
import { DEFAULT_HINTS, transcribeAudio } from './transcribe.mjs';
import {
  dictationHints, dictationTerms, ELEVENLABS_LIVE_HINTS_MAX, frequentCorrections, learnTerms, recordCorrections,
} from './vocabulary.mjs';
import { createTermClassifier } from './term-classifier.mjs';
import { cleanupTranscript, DEFAULT_CLEANUP_MODEL } from './cleanup.mjs';
import { mintLiveTranscription } from './live.mjs';
import { handleVoiceRequest, bearerMatches } from './http.mjs';
import {
  createVoiceConfigReader, DEFAULT_VOICE_MODEL, handleVoiceSettingsRequest, voiceApiKey, voiceConfigUsable,
  voiceElevenLabsApiKey, voiceLanguages, voiceLiveProvider,
} from './settings.mjs';
import { resolveAiGatewayUrl, resolveVoiceDeviceId } from './gateway.mjs';

/**
 * The voice service T3's server mounts at `/rubato/voice/*` (overlay RubatoVoice.ts).
 *
 * `configPath` names voice.json, which is read again whenever it changes: Settings
 * and voice-setup.mjs take effect on the next request, without restarting the app.
 * Without a usable file the routes answer 503 and only `/settings/*` works.
 * A fixed `config` is the older call shape (an app built before `configPath`).
 */
/** 1차 음성 인식 힌트: 개인 용어(최근 우선) + 기본 힌트. 실시간 ElevenLabs는 100개까지, OpenAI는 live.mjs가 40개로 자른다. */
const hintsFor = (env, max = ELEVENLABS_LIVE_HINTS_MAX) => dictationHints(env, DEFAULT_HINTS, Date.now, { max });

export function createVoiceRuntime({ config, configPath, statePath, env = process.env, classifyTerm, ...t3 }) {
  // A fix the person made teaches its term at once (vocabulary.mjs learnTerms), one fix after another.
  const classify = classifyTerm ?? createTermClassifier({ env });
  let learning = Promise.resolve();
  const learn = (pairs) => {
    learning = learning.then(() => learnTerms(pairs, { classify, env })).catch(() => {});
  };
  const readConfig = configPath ? createVoiceConfigReader(configPath) : () => ({ config, error: null });
  if (!configPath && !voiceConfigUsable(config)) throw new Error('Voice token must contain at least 32 characters');
  const deviceId = resolveVoiceDeviceId(env);
  const resolveAuth = (settings) => {
    const apiKey = voiceApiKey(settings, env);
    const elevenlabsApiKey = voiceElevenLabsApiKey(settings, env);
    const gatewayUrl = resolveAiGatewayUrl(env);
    return {
      apiKey,
      elevenlabsApiKey,
      gatewayUrl,
      openaiGatewayUrl: apiKey ? null : gatewayUrl,
      deviceId,
    };
  };
  const current = () => {
    const { config: value, error } = readConfig();
    if (error) return null;
    if (voiceConfigUsable(value)) return value;
    // Out-of-the-box desktop dictation works without voice.json when the built-in gateway or env key is available.
    if (configPath && (voiceApiKey(value, env) || voiceElevenLabsApiKey(value, env) || resolveAiGatewayUrl(env))) {
      return { ...(value ?? {}), model: value?.model?.trim() || DEFAULT_VOICE_MODEL, token: value?.token ?? null };
    }
    return null;
  };
  const presence = createPresenceTracker();
  const store = createSessionStore({ filename: statePath });
  const service = createVoiceService({
    ...t3, presence, store, defaultProjectId: () => current()?.defaultProjectId,
    submitter: createSubmitter(t3),
    transcriber: (audio) => {
      const settings = current();
      const auth = resolveAuth(settings);
      return transcribeAudio({
        ...audio,
        apiKey: auth.apiKey,
        elevenlabsApiKey: auth.elevenlabsApiKey,
        provider: voiceLiveProvider(settings),
        gatewayUrl: auth.openaiGatewayUrl,
        deviceId: auth.deviceId,
        model: settings?.model,
        languages: voiceLanguages(settings),
        hints: hintsFor(env),
      });
    },
  });
  const notConfigured = () => Response.json({ error: { code: 'voice-not-configured' } }, {
    status: 503, headers: { 'cache-control': 'no-store' },
  });
  return {
    noteActivity(input) {
      presence.noteActivity(input);
      void service.rememberMobileProject().catch(() => {});
    },
    noteSubscription(input) {
      const end = presence.noteSubscription(input);
      void service.rememberMobileProject().catch(() => {});
      return end;
    },
    acceptsToken: (header) => bearerMatches(header, current()?.token),
    handle(request, desktopAuthenticated = false) {
      const settings = current();
      if (!settings) return Promise.resolve(notConfigured());
      const auth = resolveAuth(settings);
      const live = (input) => mintLiveTranscription({
        ...auth,
        provider: voiceLiveProvider(settings),
        supportedProviders: Array.isArray(input?.providers) ? input.providers : null,
        languages: voiceLanguages(settings),
        hints: hintsFor(env),
      });
      // Post-processing is off by default: small LLM rewrites without audio or thread context
      // risk locking misheard or valid words into wrong words and add ~1.6s post-stop latency.
      // Returning the raw transcript unchanged keeps older mobile builds fast and safe.
      const cleanup = (input) => {
        const raw = typeof input?.transcript === 'string' ? input.transcript : '';
        if (settings.cleanup !== true) return Promise.resolve({ text: raw, changed: false });
        return cleanupTranscript({
          apiKey: auth.apiKey,
          gatewayUrl: auth.openaiGatewayUrl,
          deviceId: auth.deviceId,
          model: typeof settings.cleanupModel === 'string' && settings.cleanupModel.trim()
            ? settings.cleanupModel.trim() : DEFAULT_CLEANUP_MODEL,
          transcript: raw,
          draft: input?.draft,
          terms: dictationTerms(env),
          corrections: frequentCorrections(env),
          languages: voiceLanguages(settings),
        });
      };
      const corrections = (input) => ({ recorded: recordCorrections(input, { env, onRecorded: learn }) });
      return handleVoiceRequest(request, { service, token: settings.token, live, cleanup, corrections, desktopAuthenticated });
    },
    /** Settings › Chat › Voice input. The caller has checked the desktop session. */
    handleSettings(request) {
      if (!configPath) return Promise.resolve(Response.json({ error: { code: 'not-found' } }, { status: 404 }));
      return handleVoiceSettingsRequest(request, { configPath, env });
    },
    wake: service.wake,
    close: service.close,
  };
}
