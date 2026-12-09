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

/** Longest query text sent for translation (code points). */
export const TRANSLATION_MAX_QUERY_CHARS = 500;

/** The chat.completions body both routes send. gpt-6-luna rejects `temperature: 0`; reasoning off keeps it ~1s. */
export function translationRequest(query, model = TRANSLATION_MODEL_DEFAULT) {
  return {
    model,
    reasoning_effort: 'none',
    messages: [
      { role: 'system', content: TRANSLATION_PROMPT },
      { role: 'user', content: `<query>${Array.from(String(query)).slice(0, TRANSLATION_MAX_QUERY_CHARS).join('')}</query>` },
    ],
  };
}
