// The one copy of the query-translation prompt. msearch sends it to OpenAI directly when the user
// has their own key; the Rubato AI gateway imports this file so the shared-key route answers the
// same way. Changing it starts the local translation cache over (the cache version hashes it).

export const TRANSLATION_MODEL_DEFAULT = 'gpt-6-luna';

// Words Rubato uses in Korean with a fixed meaning; without them "사고" (thinking) becomes "accident".
// The same list is in memory-discipline (writers) and the dream's language-migration.md.
export const TRANSLATION_PROMPT = (
  'You turn a search query into the English words its answer would be written in. '
  + 'The records are engineering notes about software built with AI coding agents.\n'
  + 'Rubato terms: 사고 = thinking (model reasoning), 꿈 = dream (memory maintenance run), 기억 = memory, '
  + '의도/인텐트 = intent, 서브에이전트 = subagent, 팀원 = teammate, 센파이 = Senpi, 파이 = pi, 루바토 = Rubato.\n'
  + 'Keep code, paths, names and numbers as they are. Add no words the query does not have. '
  + 'Reply with the English query only, no quotes.'
);

export const TRANSLATION_KO_PROMPT = (
  'You turn an English search query into short Korean search words that a Korean user or AI assistant would write in a past conversation.\n'
  + 'Rubato terms: thinking = 사고, dream = 꿈, memory = 기억, intent = 의도, subagent = 서브에이전트, '
  + 'teammate = 팀원, companion = 컴패니언, Senpi = 센파이, pi = 파이, Rubato = 루바토.\n'
  + 'Keep code identifiers, file paths, versions, and numbers as they are. Add no words the query does not have. '
  + 'Reply with the Korean search words only, no quotes.'
);

export function translationPromptFor(target = 'en') {
  return target === 'ko' ? TRANSLATION_KO_PROMPT : TRANSLATION_PROMPT;
}

/** Longest query text sent for translation (code points). */
export const TRANSLATION_MAX_QUERY_CHARS = 500;

/** Strip XML-like <query> / </query> tags so untrusted text cannot break out of the prompt frame. */
export function frameTranslationQuery(query) {
  const bounded = Array.from(String(query)).slice(0, TRANSLATION_MAX_QUERY_CHARS).join('');
  return `<query>${bounded.replace(/<\/?query\b[^>]*>/gi, ' ').trim()}</query>`;
}

/** The chat.completions body both routes send. gpt-6-luna rejects `temperature: 0`; reasoning off keeps it ~1s. */
export function translationRequest(query, model = TRANSLATION_MODEL_DEFAULT, target = 'en') {
  return {
    model,
    reasoning_effort: 'none',
    messages: [
      { role: 'system', content: translationPromptFor(target) },
      { role: 'user', content: frameTranslationQuery(query) },
    ],
  };
}
