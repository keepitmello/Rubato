import { createAiClient, EMBEDDING_BATCH_SIZE } from '../../msearch/src/ai.mjs';
import { loadConfig } from '../../msearch/src/config.mjs';
import { blobToVector, cosineDistance, vectorNorm, vectorToBlob } from '../../msearch/src/store.mjs';
import { openIndex, refresh, tokenize } from './session-search-index.mjs';

// Reserve one input for the query and eight of the remaining slots for
// old missing hashes so a busy workspace cannot starve its oldest sessions.
export const BACKFILL = EMBEDDING_BATCH_SIZE - 1;
const OLDEST_SLOTS = 8;
const particle = /(?:은|는|이|가|을|를|의|에|에서|에게|도|만|와|과|로|으로|부터|까지|랑|이랑|하고|이나|나)/u;
const common = new RegExp(`^(?:builds?|errors?|fix(?:es)?|(?:수정|확인|수정확인)(?:${particle.source}|해(?:요|줘|주세요)?|했(?:어|어요|다|습니다)?|하(?:기|다|자|고|세요)|함|합니다)?)$`, 'u');
const isCommon = term => common.test(term.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, ''));
const hangul = /^[가-힣]+$/u;
const words = /[\p{L}\p{N}_]+/gu;
const escape = term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function koreanWord(term) {
  // Spaces are optional only *inside* the complete word. A Korean particle
  // can close the word; neither a preceding nor a following stem can.
  return new RegExp(`(?<![\\p{L}\\p{N}_])${[...term].join('\\s*')}${particle.source}?(?![\\p{L}\\p{N}_])`, 'u');
}

function termOf(term) {
  const tokens = tokenize(term).match(words);
  if (!tokens) return null;
  const phrase = `"${tokens.join(' ')}"`;
  // Retain simple English plurals (edit / edits), not arbitrary prefixes or
  // segments of identifiers. Validate punctuation against the actual entry.
  const plural = /^[a-z]{4,}$/.test(term) && !term.endsWith('s');
  const left = /^[a-z0-9_]/.test(term) ? '(?<![a-z0-9_])' : '';
  const right = /[a-z0-9_]$/.test(term) ? '(?![a-z0-9_])' : '';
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

function snippet(text, needle, max) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = flat.search(new RegExp(needle.split(/(?<=[가-힣])(?=[가-힣])/u).map(escape).join(' *'), 'iu'));
  const start = Math.max(0, at - Math.floor(max / 3));
  return (start ? '…' : '') + flat.slice(start, start + max) + (start + max < flat.length ? '…' : '');
}

// Document frequency is per distinct conversation, not per message. Don't infer a
// stopword from the first few sessions on a new profile.
function distinctive(db, terms, tools, size) {
  const frequency = db.prepare(`SELECT COUNT(DISTINCT s.id) AS n FROM messages m
    JOIN entries e ON e.rowid=m.rowid JOIN sources s ON s.key=e.source WHERE messages MATCH ?`);
  return terms.some(t => !isCommon(t.term) && (size < 10 || frequency.get(filter(t.match, tools)).n < size * 0.55));
}
const filter = (expr, tools) => `${tools ? '{title body calls}' : '{title body}'} : (${expr})`;

function lexical(db, terms, tools, eligible, limits) {
  const groups = new Map();
  const compounds = new Map();
  const needle = terms.reduce((a, t) => t.term.length > a.length ? t.term : a, '');
  const rows = db.prepare(`SELECT e.source, e.original, e.metadata, ${tools ? 'e.toolText' : "''"} AS extra,
    -bm25(messages, 5, 1, 0.6) AS score FROM messages m JOIN entries e ON e.rowid=m.rowid
    WHERE messages MATCH ?`).iterate(filter(terms.map(t => t.match).join(' AND '), tools));
  for (const row of rows) {
    const info = eligible.get(row.source);
    if (!info) continue;
    const text = row.extra ? `${row.original}\n${row.extra}` : row.original;
    const normalized = text.normalize('NFC');
    if (!matches(terms, normalized, compounds)) continue;
    const hit = JSON.parse(row.metadata);
    hit.snippet = snippet(normalized, needle, limits.snippetChars);
    const group = groups.get(info.id) ?? { info, hits: new Map(), bm25: 0 };
    if (info.updatedAt > group.info.updatedAt) group.info = info;
    if (hit.role === 'title') group.title = hit;
    else group.hits.set(hit.entryId, hit);
    group.bm25 = Math.max(group.bm25, row.score);
    groups.set(info.id, group);
  }
  return groups;
}

export function configuredClient(env) {
  try {
    const client = createAiClient(loadConfig(env), { retries: 0 });
    return (client.route.fallback ?? client.route).mode === 'none' ? null : client;
  } catch { return null; }
}

// One bounded request, newest missing samples first. No network inside a write
// transaction. Failed requests leave samples pending, never poison the cache.
async function semantic(db, query, client, eligible, timeoutMs) {
  if (!client || !eligible.size) return {};
  const { embed, model } = client;
  let timer;
  try {
    const pending = [];
    const seen = new Set();
    // Restrict egress to in-scope conversations, including on the first search
    // for one archived thread. Select only missing content hashes.
    for (const row of db.prepare(`SELECT key,hash FROM sources s WHERE hash IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM embeddings v WHERE v.model=? AND v.hash=s.hash) ORDER BY updated DESC,key`).iterate(model)) {
      if (!eligible.has(row.key) || seen.has(row.hash)) continue;
      pending.push(row);
      seen.add(row.hash);
    }
    const batch = pending.length <= BACKFILL ? pending
      : [...pending.slice(0, BACKFILL - OLDEST_SLOTS), ...pending.slice(-OLDEST_SLOTS)];
    const sample = db.prepare('SELECT sample FROM sources WHERE key=?');
    const vectors = await Promise.race([
      embed([query, ...batch.map(b => sample.get(b.key).sample)], { timeoutMs }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('embedding timeout')), timeoutMs); }),
    ]);
    const q = Float32Array.from(vectors[0]);
    const norm = vectorNorm(q);
    if (!norm || !Number.isFinite(norm)) return {};
    const save = db.prepare('INSERT OR IGNORE INTO embeddings VALUES(?,?,?)');
    batch.forEach(({ hash }, i) => {
      const v = vectors[i + 1];
      if (v?.length === q.length && v.every(Number.isFinite) && vectorNorm(v)) save.run(model, hash, vectorToBlob(v));
    });
    const nearest = [];
    let complete = true;
    const covered = new Set();
    for (const { key, vector } of db.prepare(`SELECT s.key,v.vector FROM sources s
      LEFT JOIN embeddings v ON v.hash=s.hash AND v.model=? WHERE s.hash IS NOT NULL`).iterate(model)) {
      const info = eligible.get(key);
      if (!info) continue;
      const v = blobToVector(vector);
      const vNorm = v && vectorNorm(v);
      if (!vNorm || !Number.isFinite(vNorm) || v.length !== q.length) { complete = false; continue; }
      covered.add(info.id);
      nearest.push({ info, distance: cosineDistance(q, norm, v, vNorm) });
    }
    nearest.sort((a, b) => a.distance - b.distance);
    return { nearest, complete, covered: covered.size };
  } catch { return {}; } finally { clearTimeout(timer); }
}

function rank(groups, { nearest = [], complete = false, covered = 0 }, preferredCwd, limits) {
  // Only a strong absolute match or an isolated top neighbour stands on its
  // own. Real text-embedding-3-small English↔Korean hits sit around 0.55–0.68
  // while unrelated conversations sit at 0.78+; allow a tight top cluster (up
  // to 3 near-ties within 0.04) when clearly separated from the background.
  // Closeness to the caller's project can break ties, never qualify a hit.
  const topDist = nearest[0]?.distance ?? 1;
  const clusterEnd = nearest.findIndex((item, idx) => idx >= 3 || item.distance - topDist > 0.10);
  const clusterSize = clusterEnd === -1 ? Math.min(nearest.length, 3) : clusterEnd;
  const bgDist = nearest[clusterSize]?.distance ?? 1;
  const minClusterGap = complete ? 0.08 : 0.10;
  for (const [i, { info, distance }] of nearest.entries()) {
    let group = groups.get(info.id);
    if (!group) {
      const inTopCluster = covered >= 32 && i < clusterSize && distance <= 0.66 && (bgDist - distance) >= minClusterGap;
      if (distance > 0.48 && !inTopCluster) continue;
      group = { info, hits: new Map(), bm25: 0 };
      groups.set(info.id, group);
    }
    group.similarity = Math.max(0, 1 - distance);
  }
  const ranked = [];
  for (const { info, hits, title, bm25, similarity = 0 } of groups.values()) {
    const lexicalWeight = title ? 1.2 : hits.size ? 0.75 : 0;
    const evidence = lexicalWeight + (title && hits.size ? 0.1 : 0) + 0.25 * bm25 / (1 + bm25) + similarity;
    if (evidence < 0.34) continue;
    const score = evidence + (preferredCwd && info.cwd === preferredCwd ? 0.035 : 0);
    const shown = hits.size ? [...hits.values()].sort((a, b) => b.at - a.at).slice(0, limits.hitsPerTarget) : [title ?? info.anchor];
    const target = info.agent ? { kind: 'subagent', agentId: info.id, name: info.title, parentSessionId: info.parent ?? null }
      : { kind: 'conversation', sessionId: info.id, title: info.title };
    ranked.push({ score, dir: info.dir, result: { ...target, cwd: info.cwd, updatedAt: info.updatedAt, matches: hits.size || 1, hits: shown } });
  }
  return ranked.sort((a, b) => b.score - a.score || b.result.updatedAt - a.result.updatedAt);
}

export async function searchIndex(options, { query, sessionId, cwd, exclude, tools = false, limit = options.limits.searchDefault }) {
  query = query.normalize('NFC');
  // An introductory determiner is not part of the product name (새 맥 미니).
  const text = query.trim().toLowerCase().replace(/^새\s+(?=[가-힣])/u, '');
  const terms = text.split(/\s+/).map(termOf).filter(Boolean);
  const empty = { results: [], truncated: false };
  if (!terms.length || terms.every(t => isCommon(t.term))) {
    if (sessionId !== undefined && !await options.known(sessionId)) return { ...empty, unknown: true };
    return empty;
  }
  const db = openIndex(options.agentDir);
  try {
    await refresh(db, { ...options, tools });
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
    if (!distinctive(db, terms, tools, ids.size)) return empty;
    const groups = lexical(db, terms, tools, eligible, options.limits);
    const exactOnly = /[_\\/]|[a-z0-9][.:-][a-z0-9]/i.test(query);
    const semanticHits = exactOnly ? {} : await semantic(db, query, options.client, eligible, options.timeoutMs ?? 1400);
    const ranked = rank(groups, semanticHits, cwd ? null : preferredCwd, options.limits);
    const results = [];
    for (const { result, dir } of ranked.slice(0, limit)) {
      if (dir) Object.assign(result, await options.team(dir, result.agentId));
      results.push(result);
    }
    return { results, truncated: ranked.length > limit };
  } finally { db.close(); }
}
