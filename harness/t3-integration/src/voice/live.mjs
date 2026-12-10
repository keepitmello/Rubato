// 실시간 받아쓰기의 1회용 열쇠. 맥이 OpenAI 키로 짧게 사는 client secret 을 받아
// 폰과 데스크탑에 건네고, 둘은 그 열쇠로 OpenAI 실시간 전사에 직접 붙는다(웹소켓,
// packages/shared rubatoLiveDictation). 진짜 키는 맥을 떠나지 않는다.
//
// 모델은 단어 단위로 글자를 흘려 주는 `gpt-live-transcribe` 다. 파일 전사 모델
// (`gpt-transcribe`)도 같은 연결에 붙지만 말이 멈춘 뒤에야 문장째 온다. 둘을 같은
// 음성으로 나란히 재 보고 사용자가 단어 단위를 골랐다(2026-11-20). 통화(call-agent)도
// 같은 모델이다. 실시간 전용 모델이라 서버의 쉼 감지(turn_detection)는 받지 않는다.
//
// 근거(실측): POST /v1/realtime/client_secrets 로 session.type 'transcription' 을 만들면
// `ek_…` 가 오고, 그 열쇠로 wss://api.openai.com/v1/realtime 이 열려(헤더 또는 서브프로토콜
// `openai-insecure-api-key.<ek>`, 2026-11-21) `conversation.item.input_audio_transcription.delta`
// 가 단어마다 온다. 응답의 callsUrl(WebRTC 자리)은 웹소켓 이전 앱 빌드가 읽는다.
import { DEFAULT_HINTS, TranscriptionError, transcriptionInstructions, transcriptionKeywords } from './transcribe.mjs';

export const LIVE_TRANSCRIPTION_MODEL = 'gpt-live-transcribe';
export const ELEVENLABS_LIVE_MODEL = 'scribe_v3_live';
export const ELEVENLABS_TOKEN_TTL_SECONDS = 900;
const ELEVENLABS_BASE_URL = 'https://api.elevenlabs.io/v1';

/**
 * 단어를 내보내기 전에 모델이 소리를 얼마나 더 듣는지. 같은 23초 한국어 음성으로 재면 단어를 다
 * 말한 뒤 화면에 뜨기까지 가운데값이 minimal 0.44초, low 0.76초, 지정 안 함(medium) 1.03초, high
 * 1.31초였다(2026-11-20). 한영 혼용 발화에서 앞뒤 소리 문맥을 조금 더 보고 내보내도록 low 로 둔다
 * (2026-12-03). 정지 때 들어가는 최종본은 모델이 다시 확정한 글이고, 뒤이어 문맥 후처리를 거친다.
 */
export const LIVE_TRANSCRIPTION_DELAY = 'low';

/** 열쇠가 연결을 여는 데 쓰일 수 있는 시간. 연결이 열린 뒤에는 끝나도 세션은 이어진다. */
export const LIVE_SECRET_TTL_SECONDS = 60;

/** WebRTC 로 붙던 앱 빌드가 SDP 를 보낼 곳. 지금 앱은 웹소켓으로 붙는다. */
export const LIVE_CALLS_URL = 'https://api.openai.com/v1/realtime/calls';

/** OpenAI 에 보낼 전사 세션 설정. 시험이 같은 값을 본다. */
export function liveSessionConfig({ model = LIVE_TRANSCRIPTION_MODEL, hints = DEFAULT_HINTS, languages = ['en'] } = {}) {
  return {
    type: 'transcription',
    audio: {
      input: {
        transcription: {
          model,
          prompt: transcriptionInstructions(languages),
          keywords: transcriptionKeywords(hints),
          languages,
          delay: LIVE_TRANSCRIPTION_DELAY,
        },
      },
    },
  };
}

/** ElevenLabs Scribe v3 Live 실시간 받아쓰기용 1회용 토큰을 발급받는다. */
export async function mintElevenLabsLiveTranscription({
  fetchImpl = fetch,
  apiKey,
  model = ELEVENLABS_LIVE_MODEL,
  hints = DEFAULT_HINTS,
  languages = ['en'],
  baseUrl = ELEVENLABS_BASE_URL,
  timeoutMs = 15000,
} = {}) {
  if (!apiKey) throw new TranscriptionError('missing-api-key', 'No ElevenLabs API key is configured on this Mac');
  let response;
  try {
    response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/single-use-token/realtime_scribe`, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    throw new TranscriptionError('transcription-unreachable', `ElevenLabs live token failed: ${cause?.message ?? cause}`);
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    if (response.status === 429) {
      throw new TranscriptionError('rate-limited', `ElevenLabs live token rate-limited: ${detail.slice(0, 200)}`, 429);
    }
    throw new TranscriptionError(
      'transcription-rejected',
      `ElevenLabs live token failed with ${response.status}: ${detail.slice(0, 300)}`,
      response.status,
    );
  }
  const payload = await response.json().catch(() => null);
  if (typeof payload?.token !== 'string' || !payload.token) {
    throw new TranscriptionError('transcription-rejected', 'ElevenLabs live token response had no token');
  }
  return {
    provider: 'elevenlabs',
    clientSecret: payload.token,
    expiresAt: Date.now() + ELEVENLABS_TOKEN_TTL_SECONDS * 1000,
    model,
    keyterms: transcriptionKeywords(hints),
    languages,
  };
}

/** 실시간 전사 연결 하나를 열 수 있는 1회용 열쇠를 받는다. */
export async function mintLiveTranscription({
  fetchImpl = fetch,
  apiKey,
  elevenlabsApiKey = null,
  provider = 'auto',
  supportedProviders = null,
  gatewayUrl = null,
  deviceId = null,
  baseUrl = 'https://api.openai.com/v1',
  elevenlabsBaseUrl = ELEVENLABS_BASE_URL,
  timeoutMs = 15000,
  ...session
} = {}) {
  const clientSupportsElevenLabs = Array.isArray(supportedProviders)
    ? supportedProviders.includes('elevenlabs')
    : provider === 'elevenlabs';
  const wantsElevenLabs = provider !== 'openai' && clientSupportsElevenLabs;
  const useGateway = !apiKey && !elevenlabsApiKey && typeof gatewayUrl === 'string' && gatewayUrl.trim() !== '';
  if (!apiKey && !elevenlabsApiKey && !useGateway) {
    throw new TranscriptionError('missing-api-key', 'No voice API key is configured on this Mac');
  }

  if (useGateway) {
    const headers = { 'content-type': 'application/json', ...(deviceId ? { 'x-rubato-device-id': deviceId } : {}) };
    const gwBody = {
      model: wantsElevenLabs ? ELEVENLABS_LIVE_MODEL : (session.model ?? LIVE_TRANSCRIPTION_MODEL),
      languages: session.languages ?? ['en'],
      hints: transcriptionKeywords(session.hints ?? DEFAULT_HINTS),
      delay: LIVE_TRANSCRIPTION_DELAY,
      ...(Array.isArray(supportedProviders) ? { providers: supportedProviders } : {}),
      ...(provider === 'elevenlabs' || provider === 'openai' ? { provider } : {}),
    };
    let response;
    try {
      response = await fetchImpl(`${gatewayUrl.replace(/\/+$/, '')}/v1/voice/live-token`, {
        method: 'POST',
        headers,
        body: JSON.stringify(gwBody),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      throw new TranscriptionError('transcription-unreachable', `Live transcription setup failed: ${cause?.message ?? cause}`);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      if (response.status === 429) {
        throw new TranscriptionError('rate-limited', 'Daily built-in voice limit reached', 429);
      }
      throw new TranscriptionError(
        'transcription-rejected',
        `Live transcription setup failed with ${response.status}: ${detail.slice(0, 300)}`,
        response.status,
      );
    }
    const payload = await response.json().catch(() => null);
    if (typeof payload?.clientSecret !== 'string' || !payload.clientSecret) {
      throw new TranscriptionError('transcription-rejected', 'Live transcription setup returned no secret');
    }
    if (payload.provider === 'elevenlabs') {
      return {
        provider: 'elevenlabs',
        clientSecret: payload.clientSecret,
        expiresAt: typeof payload.expiresAt === 'number' ? payload.expiresAt : null,
        model: payload.model ?? ELEVENLABS_LIVE_MODEL,
        keyterms: Array.isArray(payload.keyterms) ? payload.keyterms : transcriptionKeywords(session.hints ?? DEFAULT_HINTS),
        languages: session.languages ?? ['en'],
      };
    }
    return {
      clientSecret: payload.clientSecret,
      expiresAt: typeof payload.expiresAt === 'number' ? payload.expiresAt : null,
      model: payload.model ?? LIVE_TRANSCRIPTION_MODEL,
      callsUrl: payload.callsUrl ?? LIVE_CALLS_URL,
    };
  }

  if (wantsElevenLabs && elevenlabsApiKey) {
    try {
      return await mintElevenLabsLiveTranscription({
        fetchImpl,
        apiKey: elevenlabsApiKey,
        model: ELEVENLABS_LIVE_MODEL,
        hints: session.hints ?? DEFAULT_HINTS,
        languages: session.languages ?? ['en'],
        baseUrl: elevenlabsBaseUrl,
        timeoutMs,
      });
    } catch (error) {
      // When auto-selecting ElevenLabs, fall back cleanly to OpenAI if available (e.g. free quota hit).
      if (provider === 'elevenlabs' || !apiKey) throw error;
    }
  }
  if (!apiKey) {
    throw new TranscriptionError('missing-api-key', 'No OpenAI API key is configured on this Mac');
  }

  let response;
  try {
    response = await fetchImpl(`${baseUrl}/realtime/client_secrets`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: LIVE_SECRET_TTL_SECONDS },
        session: liveSessionConfig(session),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    throw new TranscriptionError('transcription-unreachable', `Live transcription setup failed: ${cause?.message ?? cause}`);
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new TranscriptionError(
      'transcription-rejected',
      `Live transcription setup failed with ${response.status}: ${detail.slice(0, 300)}`,
      response.status,
    );
  }
  const payload = await response.json().catch(() => null);
  if (typeof payload?.value !== 'string' || !payload.value) {
    throw new TranscriptionError('transcription-rejected', 'Live transcription setup returned no secret');
  }
  return {
    clientSecret: payload.value,
    expiresAt: typeof payload.expires_at === 'number' ? payload.expires_at * 1000 : null,
    model: payload.session?.audio?.input?.transcription?.model ?? LIVE_TRANSCRIPTION_MODEL,
    callsUrl: LIVE_CALLS_URL,
  };
}
