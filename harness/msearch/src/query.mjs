// 질의 낱말: 한국어는 조사·어미를 떼고, 영어는 기능어를 뺀다. 앵커(강한 단서)를 뽑는다.
// 형태소 분석기 없이 돈다 — 색인 쪽은 FTS5 가 낱말을 나누고, 한글 질의 낱말은 앞부분 일치로
// 찾아 "검색" 이 "검색하면" 에 걸린다(어간 + 조사·어미).

import { cpLength, dedupe } from './chunk.mjs';

export const STRONG_ANCHOR_THRESHOLD = 0.7;
const SHORT_QUERY_LENGTH = 10;

export const QUERY_WORD_RE = /\d{1,4}(?:년|월|일)|[A-Za-z0-9][A-Za-z0-9_.+/#:-]*|[가-힣]+/g;
export const HANGUL_ONLY = /^[가-힣]+$/;

const DEICTIC_HINTS = ['그거', '이거', '저거', '아까', '방금', '전에', '그때', '요즘'];
const META_HINTS = ['시스템', '검색', '테스트', '인덱스', 'BM25', 'bm25', '벡터', 'vector', '메모리', 'memory'];
export const ANCHOR_STOPWORDS = new Set([
  '기억', '기억나다', '기억나', '기억해', '기억하',
  '관련', '정도', '오늘', '어제', '내일',
  '어떻게', '괜찮아', '혹시', '그냥', '뭐야', '뭔가', '진짜', '뭐였지', '뭐였더라',
  '뭐였는지', '어땠었지', '어땠는지', '언제였더라', '언제였는지', '했었는지', '였더라',
  '감각', '묘사', '상세', '상세하다', '상세하게', '소개', '소개해봐', '느낌', '쾌감', '대화', '계속',
  '컨텍스트', '스크립트', '실행', '판정', '응답', '출력',
  '언니', '오빠', '친구', '선배',
  '그거', '이거', '저거', '아까', '방금', '전에', '그때', '요즘',
  '생각', '생각나', '생각나다', '생각해', '말', '말해', '말해줘', '해줘', '알려', '요약',
  '무슨', '어느', '어떤', '진짜', '때', '거', '것', '알았',
]);
export const BM25_INTENT_STOPWORDS = new Set([
  '기억', '기억나다', '기억나', '기억해', '기억하', '나다',
  '말', '말하', '말해', '말해줘', '해주', '해줘', '관련',
  '생각', '생각나', '생각나다', '알리', '알려', '설명',
  '요약', '찾아', '찾아줘', '궁금',
  '어떻다', '괜찮다', '혹시', '그냥', '뭐', '뭔가', '이다', '하다',
  '뭐였는지', '어땠었지', '어땠는지', '언제였더라', '언제였는지', '했었는지', '였더라',
  '감각', '묘사', '상세', '상세하게', '소개', '소개해봐', '느낌', '쾌감', '대화', '계속',
  '컨텍스트', '스크립트', '실행', '판정', '응답', '출력',
  '무슨', '어느', '어떤', '진짜', '때', '거', '것', '알았',
]);
const QUERY_PARTICLE_SUFFIXES = [
  '으로부터', '한테서', '에게서', '에서', '으로', '이랑', '에게', '한테',
  '까지', '부터', '처럼', '보다', '라고', '이라', '이나', '하고', '라도',
];
const QUERY_SINGLE_PARTICLES = ['가', '은', '는', '을', '를', '에', '도'];
const QUERY_ENDING_SUFFIXES = [
  '했었는지', '했더라', '했었지', '했다가', '했는지', '했던', '했어', '했고',
  '하면', '하는', '하다', '였더라', '였는지', '이었지', '였지', '였던', '였다',
  '인지', '었던', '았던', '었지', '던',
];

// Records are English now: English function words in a query match every record and once let
// "Postgres index is not used" score a phrase hit on "is not" in an unrelated file.
export const ENGLISH_STOPWORDS = new Set(`
a an the and or but nor so yet if then than that this these those there here
is am are was were be been being do does did doing done have has had having
i me my we our you your he she it its they them their what which who whom whose why how when where
to of in on at by for with without from into onto out over under up down off about after before
again once all any both each few more most other some such no not only own same too very
can could should would will shall may might must just also still even ever never not
as per via vs etc s t don doesn didn isn aren wasn weren won can't don't doesn't isn't
get gets got make makes made use used using one ones every
`.split(/\s+/).filter(Boolean));

export function normalizeQueryToken(token) {
  if (!HANGUL_ONLY.test(token)) return token.toLowerCase();
  const n = cpLength(token);
  for (const suffix of [...QUERY_ENDING_SUFFIXES, ...QUERY_PARTICLE_SUFFIXES]) {
    if (token.endsWith(suffix) && n - suffix.length >= 2) return token.slice(0, -suffix.length);
  }
  for (const suffix of QUERY_SINGLE_PARTICLES) {
    if (token.endsWith(suffix) && n - suffix.length >= 2) return token.slice(0, -suffix.length);
  }
  if (token.endsWith('이') && n >= 3 && token.at(-2) !== '리') return token.slice(0, -1);
  if (token.endsWith('인') && n >= 3) return token.slice(0, -1);
  if (token.endsWith('로') && n === 3) return token.slice(0, -1);
  return token;
}

const tokenCache = new Map();
export function queryTokens(text) {
  let found = tokenCache.get(text);
  if (!found) {
    found = dedupe((text.match(QUERY_WORD_RE) ?? []).map(normalizeQueryToken).filter(Boolean));
    if (tokenCache.size > 256) tokenCache.clear();
    tokenCache.set(text, found);
  }
  return found;
}

export function isIntentOnlyToken(token) {
  if (ANCHOR_STOPWORDS.has(token) || BM25_INTENT_STOPWORDS.has(token)) return true;
  if (ENGLISH_STOPWORDS.has(token.toLowerCase())) return true;
  return /^(?:뭐|어때|어땠|언제|기억|했었|였)(?:는지|었지|더라|나)?$/.test(token);
}

export function isConversationalRecall(query) {
  return /기억나|뭐였(?:는지|지|더라)|어땠(?:었지|는지)|언제였(?:더라|는지)|했었는지|였더라/.test(query);
}

export function extractAnchors(text) {
  const anchors = [];
  for (const token of queryTokens(text)) {
    if (isIntentOnlyToken(token)) continue;
    const n = cpLength(token);
    if (n < 2) continue;
    if (HANGUL_ONLY.test(token)) anchors.push({ token, score: n >= 4 ? 0.8 : 0.7, kind: 'surface' });
    else anchors.push({ token, score: n >= 3 ? 0.8 : 0.55, kind: 'latin' });
  }
  return anchors;
}

export const anchorTokens = (anchors) => anchors.map((anchor) => anchor.token);
export const anchorStrength = (anchors) => anchors.reduce((max, anchor) => Math.max(max, anchor.score), 0);
const hasDeicticHint = (prompt) => DEICTIC_HINTS.some((hint) => prompt.includes(hint));
const hasMetaHint = (prompt) => META_HINTS.some((hint) => prompt.includes(hint));

export function shouldUseContext(prompt, anchors) {
  if (hasMetaHint(prompt)) return false;
  if (hasDeicticHint(prompt)) return true;
  if (anchorStrength(anchors) >= STRONG_ANCHOR_THRESHOLD) return false;
  return !anchors.length && cpLength(prompt.trim()) <= SHORT_QUERY_LENGTH;
}

export function bm25Tokens(text, anchors) {
  let tokens = queryTokens(text).filter((token) => !isIntentOnlyToken(token));
  const anchorList = anchorTokens(anchors);
  // 의도어("뭐였지" 등)는 앵커 강도와 무관하게 상시 제거한다.
  if (anchorStrength(anchors) >= STRONG_ANCHOR_THRESHOLD) tokens = tokens.filter((token) => cpLength(token) > 1 || anchorList.includes(token));
  const dateTokens = [...text.matchAll(/(\d{1,2})월\s*(\d{1,2})일/g)].map((m) => m[2]).filter((day) => day.length > 1);
  return dedupe([...tokens, ...anchorList, ...dateTokens]);
}
