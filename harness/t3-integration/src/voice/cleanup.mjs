// 녹음 종료 직후 전사 결과를 문맥·개인 용어·반복 오인식 짝으로 다듬는 빠른 후처리.
// 실시간 표시 속도는 그대로 두고, 최종 텍스트를 입력창에 넣기 직전에 명백한 음성 오인식만 고친다.
// 실패하거나 타임아웃이 나면 예외를 던지지 않고 원문을 그대로 돌려주어 받아쓰기가 막히지 않게 한다.
import { languageNames } from './transcribe.mjs';

/** 초저지연·저비용 최신 경량 모델. voice.json 의 cleanupModel 로 바꿀 수 있다. */
export const DEFAULT_CLEANUP_MODEL = 'gpt-6-luna';
/** 후처리가 이 시간을 넘기면 원문을 그대로 확정한다. */
export const DEFAULT_CLEANUP_TIMEOUT_MS = 3_500;
const DRAFT_CONTEXT_CHARS = 400;

export function buildCleanupSystemPrompt({ languages = ['ko', 'en'], terms = [], corrections = [] } = {}) {
  const lines = [
    'You fix obvious speech-to-text recognition errors in a voice message dictated to a coding assistant.',
    `The speaker speaks ${languageNames(languages)}.`,
    'Rules:',
    '- Fix ONLY clear speech recognition mistakes: misheard Korean/English words, garbled code-switching, and wrong spellings of names or technical terms.',
    '- Keep the speaker\'s exact tone, casualness, word order, sentence structure, and meaning. Do NOT summarize, translate, polish style, add new content, or copy surrounding draft text.',
    '- Use the surrounding draft and known terms/corrections to resolve ambiguity. Only apply a correction pair when it fits the context; never blindly replace a valid word.',
    '- If nothing is clearly misheard, return the transcript unchanged.',
    '- Output ONLY the cleaned transcript text, with no quotes, tags, or explanation.',
  ];
  if (terms.length > 0) {
    lines.push(`Known names and technical terms (prefer these spellings when heard): ${terms.join(', ')}`);
  }
  if (corrections.length > 0) {
    const pairs = corrections.map(({ from, to }) => `"${from}" -> "${to}"`).join('; ');
    lines.push(`Frequent past misrecognitions for this speaker (apply only when context matches): ${pairs}`);
  }
  return lines.join('\n');
}

export function buildCleanupUserPrompt({ transcript, draft } = {}) {
  const before = typeof draft?.before === 'string' ? draft.before.slice(-DRAFT_CONTEXT_CHARS) : '';
  const after = typeof draft?.after === 'string' ? draft.after.slice(0, DRAFT_CONTEXT_CHARS) : '';
  const parts = [];
  if (before) parts.push(`<draft_before>\n${before}\n</draft_before>`);
  if (after) parts.push(`<draft_after>\n${after}\n</draft_after>`);
  parts.push(`<transcript>\n${transcript}\n</transcript>`);
  return parts.join('\n');
}

/** 모델이 원문을 요약하거나 멋대로 늘린 환각을 막기 위한 길이 안전선. */
function isPlausibleCleanup(raw, cleaned) {
  if (!cleaned) return false;
  const rawLen = raw.trim().length;
  const cleanLen = cleaned.length;
  if (cleanLen > rawLen * 2.2 + 24) return false;
  // 긴 발화에서는 끝부분 잘림이나 요약으로 큰 토막이 사라지는 일을 막는다.
  if (rawLen >= 40 && cleanLen < rawLen * 0.65) return false;
  if (rawLen >= 12 && cleanLen < rawLen * 0.45) return false;
  return true;
}

export async function cleanupTranscript({
  fetchImpl = fetch,
  apiKey,
  gatewayUrl = null,
  deviceId = null,
  model = DEFAULT_CLEANUP_MODEL,
  transcript,
  draft = null,
  terms = [],
  corrections = [],
  languages = ['ko', 'en'],
  baseUrl = 'https://api.openai.com/v1',
  timeoutMs = null,
} = {}) {
  const raw = typeof transcript === 'string' ? transcript : '';
  const useGateway = !apiKey && typeof gatewayUrl === 'string' && gatewayUrl.trim() !== '';
  if ((!apiKey && !useGateway) || raw.trim().length <= 1) return { text: raw, changed: false };

  const effectiveTimeoutMs =
    typeof timeoutMs === 'number' && timeoutMs > 0
      ? timeoutMs
      : Math.min(8_000, DEFAULT_CLEANUP_TIMEOUT_MS + Math.floor(raw.length / 400) * 1_000);

  if (useGateway) {
    const headers = { 'content-type': 'application/json', ...(deviceId ? { 'x-rubato-device-id': deviceId } : {}) };
    const trimmedDraft = draft && typeof draft === 'object'
      ? {
          before: typeof draft.before === 'string' ? draft.before.slice(-DRAFT_CONTEXT_CHARS) : '',
          after: typeof draft.after === 'string' ? draft.after.slice(0, DRAFT_CONTEXT_CHARS) : '',
        }
      : undefined;
    let response;
    try {
      response = await fetchImpl(`${gatewayUrl.replace(/\/+$/, '')}/v1/voice/cleanup`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ transcript: raw, draft: trimmedDraft, terms, corrections, languages }),
        signal: AbortSignal.timeout(effectiveTimeoutMs),
      });
    } catch {
      return { text: raw, changed: false };
    }
    if (!response?.ok) return { text: raw, changed: false };
    const payload = await response.json().catch(() => null);
    const content = payload?.text;
    if (typeof content !== 'string') return { text: raw, changed: false };
    const cleaned = content.trim();
    if (!isPlausibleCleanup(raw, cleaned)) return { text: raw, changed: false };
    return { text: cleaned, changed: cleaned !== raw.trim() };
  }

  const systemPrompt = buildCleanupSystemPrompt({ languages, terms, corrections });
  const userPrompt = buildCleanupUserPrompt({ transcript: raw, draft });
  // 긴 발화(수 분)에서 max_completion_tokens 에 걸려 끝이 잘리지 않게 넉넉히 잡는다.
  const maxTokens = Math.min(8192, Math.max(256, Math.ceil(raw.length * 2.5)));
  const body = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    max_completion_tokens: maxTokens,
  };
  if (/^gpt-[56]/i.test(model)) body.reasoning_effort = 'none';

  let response;
  try {
    response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(effectiveTimeoutMs),
    });
  } catch {
    return { text: raw, changed: false };
  }
  if (!response?.ok) return { text: raw, changed: false };
  const payload = await response.json().catch(() => null);
  const choice = payload?.choices?.[0];
  // 토큰 상한('length')이나 필터로 중간에 잘린 응답은 절대 원문을 덮어쓰지 않는다.
  if (choice?.finish_reason && choice.finish_reason !== 'stop') return { text: raw, changed: false };
  const content = choice?.message?.content;
  if (typeof content !== 'string') return { text: raw, changed: false };
  const cleaned = content.trim();
  if (!isPlausibleCleanup(raw, cleaned)) return { text: raw, changed: false };
  return { text: cleaned, changed: cleaned !== raw.trim() };
}
