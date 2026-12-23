// 마크다운 → 조각. 요약 조각 하나(설명 + Symptom + Conclusion)와 `##` 절 조각들.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { fileId } from './corpus.mjs';

export const MAX_CHUNK_CHARS = 3000;
export const MAX_CHUNKS_PER_FILE = 6;
export const CHUNK_OVERLAP = 200;
export const MIN_CHUNK_CHARS = 40;

const SKIP_SECTION_KEYWORDS = ['테스트 결과', '테스트 - 문제', '테스트 - 완벽', '직접 검색', '훅에서 -', '코덱스 해결책', '최종 구현'];
const SLUG_ALIASES = {
  telegram: '텔레그램',
  reconnect: '재연결',
  memory: '기억 메모리',
  search: '검색',
  profile: '프로필',
  finance: '재정 자금',
  finances: '재정 자금',
};
const PRIORITY_SECTIONS = new Set(['symptom', '증상', 'conclusion', '결론', 'rationale', '이유']);
export const META_MARKER = '[메타]';

// 길이와 자르기는 Python 처럼 코드 포인트로 센다. 이모지 하나가 반으로 잘리면 임베딩 입력이 깨진다.
export const cpLength = (text) => (/[\uD800-\uDFFF]/.test(text) ? Array.from(text).length : text.length);
export function cpSlice(text, start, end) {
  if (!/[\uD800-\uDFFF]/.test(text)) return text.slice(start, end);
  return Array.from(text).slice(start, end).join('');
}

/** Python str.strip(): 앞뒤 공백. */
export const strip = (text) => String(text).trim();

export function dedupe(items) {
  return [...new Set(items)];
}

export function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 설명과 검색용 요약·별칭·태그만 읽는다. 출처 등 다른 필드는 색인하지 않는다. */
export function extractFrontmatter(content) {
  const match = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(content);
  if (!match) return { description: '', body: content };
  const body = content.slice(match[0].length);
  let description = '';
  const terms = [];
  let block = false;
  for (const line of match[1].split('\n')) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (block && /^(?:\s|-\s)/.test(line)) {
      terms.push(line.trim().replace(/^-\s+/, ''));
      continue;
    }
    block = false;
    const field = /^(description|summary|aka|tags)\s*:(.*)$/.exec(line.trimEnd());
    if (!field) continue;
    let raw = field[2].trim();
    if (field[1] !== 'description' && (!raw || /^[>|][-+]?$/.test(raw))) {
      block = true;
      continue;
    }
    if (raw.length >= 2 && raw[0] === raw.at(-1) && (raw[0] === '"' || raw[0] === "'")) raw = raw.slice(1, -1).trim();
    if (field[1] === 'description') description = raw;
    else if (raw) terms.push(raw);
  }
  return { description, body, terms: dedupe(terms).join('\n') };
}

// 색인 설명의 첫 줄은 원래 한 줄짜리 description, 나머지는 로컬 어휘 검색 전용이다.
export const originalDescription = text => text?.split('\n', 1)[0];

export function extractTitle(content, file) {
  const match = /^#\s+(.+)$/m.exec(content);
  return match ? match[1].trim() : path.basename(file, path.extname(file));
}

export function metadataTerms(rel) {
  const parts = rel.toLowerCase().split(/[-_/\s.]+/);
  const aliases = parts.filter((part) => Object.hasOwn(SLUG_ALIASES, part)).map((part) => SLUG_ALIASES[part]);
  return dedupe([...parts, ...aliases]).join(' ');
}

/** `## <heading>` 절의 본문, 없으면 null. 다음 `##` 이나 끝까지. */
export function markdownSection(text, heading) {
  const re = new RegExp(`^##\\s+${escapeRegExp(heading)}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'm');
  const match = re.exec(text);
  return match ? match[1].trim() : null;
}

function namedSection(body, names) {
  for (const name of names) {
    const found = markdownSection(body, name);
    if (found) return found;
  }
  return '';
}

function summaryText(description, body) {
  const parts = [];
  if (description) parts.push(description);
  const symptom = namedSection(body, ['Symptom', '증상']);
  const conclusion = namedSection(body, ['Conclusion', '결론']);
  if (symptom) parts.push(`Symptom: ${symptom}`);
  if (conclusion) parts.push(`Conclusion: ${conclusion}`);
  if (!symptom && !conclusion) {
    const plain = body.replace(/^#\s+.+\n?/, '').trim();
    if (plain) parts.push(cpSlice(plain, 0, MAX_CHUNK_CHARS));
  }
  return cpSlice(parts.join('\n\n'), 0, MAX_CHUNK_CHARS).trim();
}

export function splitLargeSection(content) {
  if (cpLength(content) <= MAX_CHUNK_CHARS) return [content];
  const chars = Array.from(content);
  const chunks = [];
  const step = MAX_CHUNK_CHARS - CHUNK_OVERLAP;
  for (let start = 0; start < chars.length; start += step) {
    const piece = chars.slice(start, start + MAX_CHUNK_CHARS).join('').trim();
    if (cpLength(piece) >= MIN_CHUNK_CHARS) chunks.push(piece);
  }
  return chunks;
}

/** A companion searches from memory/ itself. Also honor older nested and home-root files. */
export function loadMetaOverrides(memoryRoot) {
  const overrides = new Set();
  for (const dir of [memoryRoot, path.join(memoryRoot, 'memory')]) {
    let entries;
    try { entries = JSON.parse(readFileSync(path.join(dir, 'meta-overrides.json'), 'utf8')); } catch { continue; }
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      if (typeof e?.rel_path === 'string' && typeof e.section === 'string') overrides.add(`${e.rel_path}\u0000${e.section}`);
    }
  }
  return overrides;
}

export function metaFlag(rel, section, overrides) {
  if (section.includes(META_MARKER)) return '1';
  return overrides.has(`${rel}\u0000${section}`) ? '1' : '0';
}

/**
 * 한 파일의 조각들. `{ key, title, section, content, rel, chunkIdx, mtime, description }`.
 * 파일당 조각은 최대 MAX_CHUNKS_PER_FILE 개 — 긴 문서가 상위 자리를 다 차지하지 못하게, Symptom/Conclusion
 * 절을 먼저 남긴다.
 */
export function chunkMarkdown(content, { file, rel, mtime, keyPrefix }) {
  const { description, body, terms } = extractFrontmatter(content);
  const title = extractTitle(body, file);
  const sections = body.split(/\n##\s+/);
  const id = fileId(rel);
  const searchDescription = terms ? `${description}\n${terms}` : description;
  const make = (section, text, chunkIdx) => ({
    key: `${keyPrefix}${id}:${chunkIdx}`, title, section, content: text, rel, chunkIdx, mtime,
    description: searchDescription,
  });
  const chunks = [];
  const summary = summaryText(description, body);
  if (terms || cpLength(summary) >= 20) chunks.push(make('Summary', summary || title, 'summary'));

  let sectionChunks = [];
  sections.forEach((section, sectionIdx) => {
    let sectionTitle;
    let sectionContent;
    if (sectionIdx === 0) {
      sectionTitle = '';
      sectionContent = section.replace(/^#\s+.+\n?/, '').trim();
    } else {
      const cut = section.indexOf('\n');
      sectionTitle = (cut < 0 ? section : section.slice(0, cut)).trim();
      sectionContent = cut < 0 ? '' : section.slice(cut + 1).trim();
    }
    if (!sectionContent || cpLength(sectionContent) < MIN_CHUNK_CHARS) return;
    if (SKIP_SECTION_KEYWORDS.some((keyword) => sectionTitle.includes(keyword))) return;
    const large = cpLength(sectionContent) > MAX_CHUNK_CHARS;
    splitLargeSection(sectionContent).forEach((part, partIdx) => {
      sectionChunks.push(make(sectionTitle, part, large ? `${sectionIdx}-${partIdx}` : String(sectionIdx)));
    });
  });

  const maxSections = Math.max(1, MAX_CHUNKS_PER_FILE - chunks.length);
  if (sectionChunks.length > maxSections) {
    const isPriority = (c) => PRIORITY_SECTIONS.has(c.section.trim().toLowerCase());
    sectionChunks = [...sectionChunks.filter(isPriority), ...sectionChunks.filter((c) => !isPriority(c))].slice(0, maxSections);
  }
  return [...chunks, ...sectionChunks];
}

export const SYMPTOM_HEADINGS = ['Symptom', '증상'];
const MIN_PROBE_CHARS = 6;
const MAX_PROBES_PER_FILE = 12;

/**
 * `## Symptom` 절의 원문 한 줄 한 줄. 기록은 사용자가 처음 겪었을 때의 말을 여기 그대로 남기고,
 * 다음 사람은 비슷한 말로 다시 찾아온다. 절을 통째로(제목·경로까지 붙여) 임베딩하면 원문 여럿이
 * 한 벡터에 섞여 묽어지므로, 줄마다 따로 재서 그 절 조각의 거리로 쓴다 (합의 기록의 목록 항목과 같은 방식).
 */
export function symptomProbes(content) {
  const { body } = extractFrontmatter(content);
  let section = null;
  for (const heading of SYMPTOM_HEADINGS) {
    section = markdownSection(body, heading);
    if (section) break;
  }
  if (!section) return [];
  const lines = section.split(/\r?\n/)
    .map((line) => line.replace(/^(?:\s*(?:>|[-*+]|\d+[.)]))+\s*/, '').trim())
    .filter((line) => cpLength(line) >= MIN_PROBE_CHARS);
  return dedupe(lines).slice(0, MAX_PROBES_PER_FILE).map((line) => cpSlice(line, 0, 2000));
}

export function embeddingInput(chunk) {
  return cpSlice(`${chunk.title}\n${originalDescription(chunk.description)}\n${chunk.section}\n${chunk.rel}\n${metadataTerms(chunk.rel)}\n---\n${chunk.content}`, 0, 8000);
}

/** 어휘 색인에 들어가는 글. 제목·설명·절·경로·경로 낱말·본문. */
export function lexicalText(chunk) {
  return `${chunk.title}\n${chunk.description}\n${chunk.section}\n${chunk.rel}\n${metadataTerms(chunk.rel)}\n${chunk.content}`;
}

/**
 * FTS5 에 넣는 낱말 목록: 소문자 낱말을 처음 나온 순서로 한 번씩. 같은 낱말을 여러 번 쓴 긴 기록이
 * 그 낱말 하나로 BM25 를 독차지하지 않게 한다 — 옛 색인(형태소 목록을 중복 없이 넣었다)과 같은 저울이다.
 */
export function lexicalTerms(text) {
  return dedupe(text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).join(' ');
}
