import { createHash } from 'node:crypto';
import { createAiClient, EMBEDDING_BATCH_SIZE } from '../../msearch/src/ai.mjs';
import { loadConfig } from '../../msearch/src/config.mjs';
import { cosineDistance, vectorNorm } from '../../msearch/src/store.mjs';
import { HANGUL_RE, translationModel } from '../../msearch/src/translate.mjs';
import { TRANSLATION_KO_PROMPT } from '../../msearch/src/translate-prompt.mjs';
import { openIndex, packVector, refresh, tokenize, unpackVector } from './session-search-index.mjs';

// Reserve one input per query language and eight of the remaining slots for
// old missing hashes so a busy workspace cannot starve its oldest sessions.
export const BACKFILL = EMBEDDING_BATCH_SIZE - 1;
const OLDEST_SLOTS = 8;
const particle = /(?:은|는|이|가|을|를|의|에|에서|에게|도|만|와|과|로|으로|부터|까지|랑|이랑|하고|이나|나|조차|마저|뿐|밖에|처럼|보다|마다|라도|이라도|조차도|에서는|으로는)/u;
const conjugation = /(?:하|해|했|할|한|함|합|되|돼|됐|될|된|됨|됩|시켜|시키|시킨|시킬)[가-힣]*/u;
const common = new RegExp(`^(?:builds?|errors?|fix(?:es)?|(?:수정|확인|수정확인)(?:${particle.source}|${conjugation.source})?)$`, 'u');
const isCommon = term => common.test(term.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, ''));
const hangul = /^[가-힣]+$/u;
const words = /[\p{L}\p{N}_]+/gu;
const identifier = /[_\\/]|[\p{L}\p{N}][.:-][\p{L}\p{N}]/u;
const inflected = new RegExp(`^([가-힣]{2,}?)(?:${particle.source}|${conjugation.source})$`, 'u');
const escape = term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function koreanWord(term, conjugate = true) {
  // FTS erases Korean word boundaries. Verify the start in the original;
  // only multi-syllable stems can take a productive verbal suffix.
  const ending = term.length < 2 || !conjugate ? particle.source : `(?:${particle.source}|${conjugation.source})`;
  return new RegExp(`(?<![\\p{L}\\p{N}_])${[...term].join('\\s*')}${ending}?(?![\\p{L}\\p{N}_])`, 'u');
}

function termOf(term) {
  const tokens = tokenize(term).match(words);
  if (!tokens) return null;
  const phrase = `"${tokens.join(' ')}"`;
  // Retain simple English plurals (edit / edits), not arbitrary prefixes or
  // segments of identifiers. Validate punctuation against the actual entry.
  const plural = /^[a-z]{4,}$/.test(term) && !term.endsWith('s');
  const left = /^[a-z0-9_]/.test(term) ? '(?<![a-z0-9_])' : '';
  const right = identifier.test(term) ? '(?![a-z0-9_]|[.:-][a-z0-9])'
    : /[a-z0-9_]$/.test(term) ? '(?![a-z0-9_])' : '';
  return { term, match: plural ? `(${phrase} OR "${term}s")` : phrase,
    check: hangul.test(term) ? koreanWord(term) : new RegExp(left + escape(term) + (plural ? 's?' : '') + right, 'iu') };
}

// Keep unordered AND semantics for independent words, but allow adjacent
// Hangul query pieces to cover a single word anywhere in the message.
function matches(terms, text, compounds) {
  if (terms.every(t => t.check.test(text))) return true;
  const reachable = new Set([0]);
  for (const start of reachable) {
    if (start === terms.length) return true;
    const first = terms[start];
    if (first.check.test(text)) reachable.add(start + 1);
    if (!hangul.test(first.term)) continue;
    let joined = first.term;
    for (let end = start + 1; end < terms.length && hangul.test(terms[end].term); end++) {
      joined += terms[end].term;
      if (!compounds.has(joined)) compounds.set(joined, koreanWord(joined));
      if (compounds.get(joined).test(text)) reachable.add(end + 1);
    }
  }
  return false;
}

// A sliding window over occurrences counts distinct clues, not repetitions
// of the first word. Keep context on both sides and the original entry id.
function passage(text, terms, max) {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return { snippet: flat, found: terms.filter(t => t.check.test(flat)) };
  const events = [];
  for (const term of terms) {
    const re = new RegExp(term.check.source, term.check.flags + 'g');
    for (const m of flat.matchAll(re)) events.push({ term, at: m.index, end: m.index + m[0].length });
  }
  events.sort((a, b) => a.at - b.at);
  const counts = new Map();
  let left = 0, start = 0, best = 0, score = 0, width = Infinity;
  for (const event of events) {
    const { term, end } = event;
    if (!counts.get(term)) score += term.weight;
    counts.set(term, (counts.get(term) ?? 0) + 1);
    while (events[left] !== event && (end - events[left].at > max || counts.get(events[left].term) > 1)) {
      const old = events[left++].term;
      counts.set(old, counts.get(old) - 1);
      if (!counts.get(old)) score -= old.weight;
    }
    const span = end - events[left].at;
    if (score > best || (score === best && span < width)) {
      best = score;
      width = span;
      start = Math.max(0, Math.min(flat.length - max, Math.max(end - max, events[left].at - Math.floor(max / 3))));
    }
  }
  // Evaluate boundaries before clipping: an ellipsis is not a word break.
  const found = new Set();
  for (const event of events) if (event.at >= start && event.end <= start + max) found.add(event.term);
  const snippet = (start ? '…' : '') + flat.slice(start, start + max) + (start + max < flat.length ? '…' : '');
  return { snippet, found: [...found] };
}

// Document frequency is per distinct conversation, not per message. Don't infer a
// stopword from the first few sessions on a new profile.
function weigh(db, terms, tools, size, singleTerm = terms.length === 1, scoped = false) {
  const frequency = db.prepare(`SELECT COUNT(DISTINCT s.id) AS n FROM messages m
    JOIN entries e ON e.rowid=m.rowid JOIN sources s ON s.key=e.source WHERE messages MATCH ?`);
  for (const term of terms) {
    const df = frequency.get(filter(term.match, tools)).n;
    term.weight = isCommon(term.term) || (!scoped && size >= 10 && df >= size * 0.55) ? 0
      : Math.max(scoped ? 0.5 : 0, Math.log((size + 1) / Math.max(1, df)));
    term.rare = df > 0 && df <= Math.max(1, size / 4);
    // A common two-syllable stem on its own needs a noun boundary. Allow
    // broad conjugations when rare or corroborated by another search term.
    if (size >= 10 && singleTerm && !term.rare && /^[가-힣]{2}$/u.test(term.term)) {
      term.check = koreanWord(term.term, false);
    }
  }
  return terms.some(t => t.weight > 0);
}
const filter = (expr, tools) => `${tools ? '{title body calls}' : '{title body}'} : (${expr})`;

function lexical(db, terms, tools, eligible, limits, exactOnly, size, scoped = false) {
  const groups = new Map();
  const rejected = new Set();
  const compounds = new Map();
  // A missing word still costs as much as a singleton. Never let repetition,
  // split single syllables or common words manufacture independent evidence.
  const stems = new Map();
  if (!exactOnly && terms.length >= 3) {
    // Normalize case endings in the question only for partial evidence; the
    // full match must still work for names that happen to end in a particle.
    for (const term of terms) {
      const stem = inflected.exec(term.term)?.[1];
      const clue = stem ? termOf(stem) : term;
      if (clue.term.length >= 2) stems.set(clue.term, clue);
    }
    weigh(db, [...stems.values()].filter(t => t.weight === undefined), tools, size, false, scoped);
  }
  const clues = [...stems.values()].filter(t => t.weight);
  const partial = clues.length >= 3 && clues.some(t => t.rare);
  const total = clues.reduce((sum, t) => sum + t.weight, 0);
  const expr = partial ? clues.map(t => t.match).join(' OR ') : terms.map(t => t.match).join(' AND ');
  // A scoped search uses the same global term weights, but unrelated hits
  // need neither a BM25 score nor a copy of their full message in JavaScript.
  const scope = scoped ? ' AND e.source IN (SELECT value FROM json_each(?))' : '';
  const params = scoped ? [JSON.stringify([...eligible.keys()])] : [];
  const rows = db.prepare(`SELECT e.source, e.original, e.metadata, ${tools ? 'e.toolText' : "''"} AS extra,
    -bm25(messages, 5, 1, 0.6) AS score FROM messages m JOIN entries e ON e.rowid=m.rowid
    WHERE messages MATCH ?${scope}`).iterate(filter(expr, tools), ...params);
  for (const row of rows) {
    const info = eligible.get(row.source);
    if (!info) continue;
    const text = row.extra ? `${row.original}\n${row.extra}` : row.original;
    const normalized = text.normalize('NFC');
    let coverage = 1, excerpt;
    const full = matches(terms, normalized, compounds);
    if (!full) {
      if (!partial) {
        // Don't let a vector promote the same false syllable bridge that
        // original-text verification just rejected.
        if (terms.every(t => hangul.test(t.term))) rejected.add(info.id);
        continue;
      }
      // Don't combine unrelated sections of a long log into one partial
      // answer. The supporting evidence must fit in the returned passage.
      excerpt = passage(normalized, clues, limits.snippetChars);
      const { found } = excerpt;
      coverage = found.reduce((sum, t) => sum + t.weight, 0) / total;
      if (found.length * 2 < clues.length || !found.some(t => t.rare) || coverage < 0.5) continue;
    }
    const hit = JSON.parse(row.metadata);
    if (!excerpt) {
      const windows = [...terms];
      for (const [term, check] of compounds) if (check.test(normalized)) windows.push({ check, weight: term.length });
      excerpt = passage(normalized, windows, limits.snippetChars);
    }
    hit.snippet = excerpt.snippet;
    const group = groups.get(info.id) ?? { info, hits: new Map(), bm25: 0 };
    group.full ||= full;
    if (info.updatedAt > group.info.updatedAt) group.info = info;
    if (hit.role === 'title') group.title = hit;
    else group.hits.set(hit.entryId, { hit, coverage, score: row.score });
    group.coverage = Math.max(group.coverage ?? 0, coverage);
    group.bm25 = Math.max(group.bm25, row.score);
    groups.set(info.id, group);
  }
  return { groups, rejected };
}

export function configuredClient(env) {
  try {
    const client = createAiClient(loadConfig(env), { retries: 0 });
    if ((client.route.fallback ?? client.route).mode === 'none') return null;
    return { ...client, translateModel: translationModel(env), translate: env.MSEARCH_TRANSLATE === '0' ? null : client.translate };
  } catch { return null; }
}

async function koreanQuery(db, query, client, timeoutMs = 3000) {
  if (!client?.translate || HANGUL_RE.test(query) || !/\p{Script=Latin}/u.test(query)) return null;
  const model = client.translateModel ?? translationModel();
  const version = createHash('sha256').update(`${model}\n${TRANSLATION_KO_PROMPT}`).digest('hex');
  const key = query.trim().toLowerCase().normalize('NFC');
  const cached = db.prepare('SELECT text FROM translations WHERE version=? AND query=?').get(version, key);
  if (cached) return cached.text;
  let timer;
  try {
    const rendered = await Promise.race([
      client.translate(key, model, { target: 'ko', timeoutMs }),
      new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
    if (typeof rendered !== 'string') return null;
    const lines = rendered.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (lines.length !== 1) return null;
    const text = lines[0].replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim().normalize('NFC');
    if (!text || text.length > 160 || text.split(' ').length > 16 || !HANGUL_RE.test(text)) return null;
    db.prepare('INSERT OR REPLACE INTO translations VALUES(?,?,?)').run(version, key, text);
    return text;
  } catch { return null; } finally { clearTimeout(timer); }
}

// One bounded request, newest missing samples first. No network inside a write
// transaction. Failed requests leave samples pending, never poison the cache.
async function semantic(db, queries, client, eligible, timeoutMs, scoped) {
  if (!client?.embed || !eligible.size) return [];
  const { embed, model } = client;
  let timer;
  try {
    const pending = [];
    const seen = new Set();
    // A targeted conversation lookup already knows its source keys. Read only
    // those turns from SQLite instead of loading the whole embedding index.
    const keys = scoped ? [JSON.stringify([...eligible.keys()])] : [];
    const pendingScope = scoped ? 's.key IN (SELECT value FROM json_each(?)) AND ' : '';
    // Restrict egress to in-scope conversations, including on the first search
    // for one archived thread. Select only missing content hashes.
    for (const row of db.prepare(`SELECT key,t.first,t.hash FROM turns t JOIN sources s ON s.key=t.source
      WHERE ${pendingScope}NOT EXISTS (SELECT 1 FROM embeddings v WHERE v.model=? AND v.hash=t.hash)
      ORDER BY updated DESC,key,t.first DESC`).iterate(...keys, model)) {
      if (!eligible.has(row.key) || seen.has(row.hash)) continue;
      pending.push(row);
      seen.add(row.hash);
    }
    const capacity = EMBEDDING_BATCH_SIZE - queries.length;
    const batch = pending.length <= capacity ? pending
      : [...pending.slice(0, capacity - OLDEST_SLOTS), ...pending.slice(-OLDEST_SLOTS)];
    const sample = db.prepare('SELECT sample FROM turns WHERE source=? AND first=?');
    const vectors = await Promise.race([
      embed([...queries, ...batch.map(b => sample.get(b.key, b.first).sample)], { timeoutMs }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('embedding timeout')), timeoutMs); }),
    ]);
    const lanes = queries.map((_, i) => {
      const q = Float32Array.from(vectors[i] ?? []);
      return { q, norm: vectorNorm(q), best: new Map() };
    });
    const dims = lanes[0].q.length;
    if (!lanes[0].norm || !Number.isFinite(lanes[0].norm)) return [];
    const save = db.prepare('INSERT OR IGNORE INTO embeddings VALUES(?,?,?)');
    batch.forEach(({ hash }, i) => {
      const v = vectors[i + queries.length];
      const packed = v?.length === dims && packVector(v);
      if (packed) save.run(model, hash, packed);
    });
    // Compare conversations, not turns: multiple related turns from one long
    // thread must not fill every slot or cancel one another's confidence.
    let complete = true;
    const scratch = new Float32Array(dims);
    // The original table scan visits turns by rowid; retain that order so
    // equally close turns keep the same anchors with the source index.
    const turnScope = scoped ? ' WHERE t.source IN (SELECT value FROM json_each(?)) ORDER BY t.rowid' : '';
    for (const { key, first, last, vector } of db.prepare(`SELECT t.source AS key,t.first,t.last,v.vector FROM turns t
      LEFT JOIN embeddings v ON v.hash=t.hash AND v.model=?${turnScope}`).iterate(model, ...keys)) {
      const info = eligible.get(key);
      if (!info) continue;
      const v = unpackVector(vector, scratch);
      const vNorm = v && vectorNorm(v);
      if (!vNorm || !Number.isFinite(vNorm)) { complete = false; continue; }
      for (const { q, norm, best } of lanes) {
        if (!norm || !Number.isFinite(norm) || q.length !== dims) continue;
        const distance = cosineDistance(q, norm, v, vNorm);
        const prior = best.get(info.id);
        // Keep a second request as context, not another vote for the conversation.
        if (!prior || distance < prior.distance) {
          best.set(info.id, { info, distance, first, last, next: prior && { distance: prior.distance, first: prior.first } });
        } else if (!prior.next || distance < prior.next.distance) prior.next = { distance, first };
      }
    }
    return lanes.map(({ best }) => {
      const nearest = [...best.values()].sort((a, b) => a.distance - b.distance);
      return { nearest, complete, covered: nearest.length };
    });
  } catch { return []; } finally { clearTimeout(timer); }
}

// Per-query scale matters: some queries have a narrow band of neighbours.
// Use the normal-consistent median absolute deviation, robust to a few true
// matches. With too little data (or a degenerate distribution), fall back to
// the conservative fixed gap. Don't infer a distribution during backfill.
function outlierLimit(nearest, complete) {
  if (!complete || nearest.length < 32) return -Infinity;
  const middle = Math.floor(nearest.length / 2);
  const median = nearest[middle].distance;
  const mad = nearest.map(x => Math.abs(x.distance - median)).sort((a, b) => a - b)[middle];
  return mad > 0 ? median - 3 * 1.4826 * mad : -Infinity;
}

function rank(db, { groups, rejected }, { nearest = [], complete = false, covered = 0 } = {}, preferredCwd, limits, terms) {
  const entry = db.prepare('SELECT original,metadata FROM entries WHERE rowid=?');
  const outlier = outlierLimit(nearest, complete);
  const topDist = nearest[0]?.distance ?? 1;
  const clusterEnd = nearest.findIndex((item, idx) => idx >= 3 || item.distance - topDist > 0.10);
  const clusterSize = clusterEnd === -1 ? Math.min(nearest.length, 3) : clusterEnd;
  const bgDist = nearest[clusterSize]?.distance ?? 1;
  const minClusterGap = complete ? 0.08 : 0.10;
  const tied = nearest.length > 1 && nearest[1].distance === topDist;
  // Partial words and relative neighbours are fallback evidence. If there is
  // already a full match, don't pad the output with weaker alternatives.
  const hasFull = [...groups.values()].some(group => group.full);
  if (hasFull) for (const [id, group] of groups) if (!group.full) groups.delete(id);
  for (const [i, { info, distance, first, last, next }] of nearest.entries()) {
    let group = groups.get(info.id);
    if (!group) {
      if (rejected.has(info.id) || tied) continue;
      const gap = bgDist - distance;
      const separated = gap >= minClusterGap || (distance <= outlier && gap >= minClusterGap / 2);
      const inTopCluster = !hasFull && covered >= 32 && i < clusterSize && distance <= 0.66 && separated;
      // A large tied plateau is not evidence, even at high cosine similarity.
      if ((distance > 0.48 && !inTopCluster) || (nearest.length > 3 && gap < 0.01)) continue;
      const anchors = new Set([first, last]);
      if (next && next.distance - distance < minClusterGap / 2) anchors.add(next.first);
      group = { info, hits: new Map(), bm25: 0, anchors };
      groups.set(info.id, group);
    }
    group.similarity = Math.max(0, 1 - distance);
  }
  const ranked = [];
  for (const { info, hits, title, bm25, similarity = 0, coverage, anchors } of groups.values()) {
    const lexicalWeight = coverage < 1 ? 0.75 * coverage : title ? 1.2 : hits.size ? 0.75 : 0;
    const evidence = lexicalWeight + (title && hits.size ? 0.1 : 0) + 0.25 * bm25 / (1 + bm25) + similarity;
    if (evidence < 0.34) continue;
    const score = evidence + (preferredCwd && info.cwd === preferredCwd ? 0.035 : 0);
    const shown = [...hits.values()].sort((a, b) => b.coverage - a.coverage || b.score - a.score || b.hit.at - a.hit.at)
      .slice(0, limits.hitsPerTarget).map(x => x.hit);
    if (!shown.length && title) shown.push(title);
    if (!shown.length) {
      for (const id of anchors) {
        const row = entry.get(id);
        if (!row) continue;
        shown.push({ ...JSON.parse(row.metadata), snippet: passage(row.original.normalize('NFC'), terms, limits.snippetChars).snippet });
        if (shown.length === limits.hitsPerTarget) break;
      }
    }
    const target = info.agent ? { kind: 'subagent', agentId: info.id, name: info.title, parentSessionId: info.parent ?? null }
      : { kind: 'conversation', sessionId: info.id, title: info.title };
    ranked.push({ score, dir: info.dir, result: { ...target, cwd: info.cwd, updatedAt: info.updatedAt, matches: hits.size || 1, hits: shown } });
  }
  return ranked;
}

function queryTerms(query) {
  // An introductory determiner is not part of the product name (새 맥 미니).
  const text = query.trim().toLowerCase().replace(/^새\s+(?=[가-힣])/u, '');
  return text.split(/\s+/).map(termOf).filter(Boolean);
}

export async function searchIndex(options, { query, sessionId, cwd, exclude, tools = false, limit = options.limits.searchDefault, liveSession }) {
  query = query.normalize('NFC');
  const terms = queryTerms(query);
  const empty = { results: [], truncated: false };
  if (!terms.length || terms.every(t => isCommon(t.term))) {
    if (sessionId !== undefined && !await options.known(sessionId)) return { ...empty, unknown: true };
    return empty;
  }
  const db = openIndex(options.agentDir);
  try {
    await refresh(db, { ...options, tools, liveSession, sessionId, cwd });
    const eligible = new Map();
    const ids = new Set();
    let preferredCwd;
    for (const row of db.prepare('SELECT key,info FROM sources').iterate()) {
      const info = JSON.parse(row.info);
      ids.add(info.id);
      if (info.id === exclude && sessionId !== exclude) { preferredCwd = info.cwd; continue; }
      if (cwd !== undefined && info.cwd !== cwd) continue;
      if (sessionId === undefined ? info.listed === false : ![info.id, info.root, info.parent].includes(sessionId)) continue;
      eligible.set(row.key, info);
    }
    if (sessionId !== undefined && !ids.has(sessionId) && !await options.known(sessionId)) return { ...empty, unknown: true };
    // Workspace refreshes can leave unrelated conversations unindexed. Their absence
    // is not evidence that a workspace term is common across the whole profile.
    const scoped = sessionId !== undefined || cwd !== undefined;
    if (!eligible.size || !weigh(db, terms, tools, ids.size, terms.length === 1, scoped)) return empty;
    const exactOnly = identifier.test(query);
    const lanes = [{ query, terms }];
    const ko = !exactOnly && await koreanQuery(db, query, options.client, options.timeoutMs);
    if (ko && !identifier.test(ko)) {
      const translated = queryTerms(ko);
      if (weigh(db, translated, tools, ids.size, translated.length === 1, scoped)) lanes.push({ query: ko, terms: translated });
    }
    const vectors = exactOnly ? [] : await semantic(db, lanes.map(l => l.query), options.client, eligible, options.timeoutMs ?? 1400, scoped);
    // Qualify each language against its own neighbours, then keep the best
    // surviving evidence per conversation. Never pool their noise floors.
    const byId = new Map();
    for (const [i, lane] of lanes.entries()) {
      const hits = lexical(db, lane.terms, tools, eligible, options.limits, exactOnly, ids.size, scoped);
      for (const row of rank(db, hits, vectors[i], cwd ? null : preferredCwd, options.limits, lane.terms)) {
        const id = row.result.sessionId ?? row.result.agentId;
        if (!byId.has(id) || row.score > byId.get(id).score) byId.set(id, row);
      }
    }
    const ranked = [...byId.values()].sort((a, b) => b.score - a.score || b.result.updatedAt - a.result.updatedAt);
    const results = [];
    for (const { result, dir } of ranked.slice(0, limit)) {
      if (dir) Object.assign(result, await options.team(dir, result.agentId));
      results.push(result);
    }
    return { results, truncated: ranked.length > limit };
  } finally { db.close(); }
}
