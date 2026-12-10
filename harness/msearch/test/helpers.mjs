// Shared fixtures: a temporary memory root, git repos, and a fake OpenAI/gateway fetch whose
// embeddings are bag-of-words vectors (texts sharing words are close), so ranking runs end to end
// without the network.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function tempDir(prefix = 'msearch-test-') {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function write(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, 'utf8');
  return file;
}

export function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...gitEnv } });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

const gitEnv = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' };

export function gitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  return realpathSync(dir);
}

export const DIM = 256;

/** Bag-of-words embedding: lowercase word hashes into DIM buckets, unit length. */
export function fakeEmbedding(text) {
  const vector = new Array(DIM).fill(0);
  for (const word of String(text).toLowerCase().match(/[a-z0-9]+|[가-힣]+/g) ?? []) {
    const bucket = createHash('md5').update(word).digest().readUInt32LE(0) % DIM;
    vector[bucket] += 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vector.map((v) => v / norm);
}

/**
 * A fetch that answers OpenAI's /embeddings and /chat/completions and the gateway's /v1/embeddings,
 * /v1/translate-query, /v1/rerank and /health. `calls` records every request.
 */
export function fakeFetch({ translations = {}, rerank = null, failEmbeddings = false, healthOk = true } = {}) {
  const calls = [];
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const impl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), headers: init.headers ?? {}, body });
    if (String(url).endsWith('/health')) return healthOk ? reply(200, { ok: true }) : reply(503, { error: { message: 'down' } });
    if (/\/embeddings$/.test(url)) {
      if (failEmbeddings) return reply(503, { error: { message: 'unavailable' } });
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return reply(200, { object: 'list', model: body.model, data: inputs.map((text, index) => ({ object: 'embedding', index, embedding: fakeEmbedding(text) })) });
    }
    if (url.endsWith('/v1/translate-query')) return reply(200, { translation: translations[body.query] ?? '', model: body.model });
    if (url.endsWith('/v1/rerank')) {
      if (typeof rerank === 'function') {
        const out = await rerank(body);
        if (out === null) return reply(503, { error: { message: 'rerank unavailable' } });
        return reply(200, { model: body.model, selected: out });
      }
      return reply(404, { error: { message: 'rerank not configured in test fake' } });
    }
    if (url.endsWith('/chat/completions')) {
      const userContent = String(body.messages.at(-1)?.content ?? '');
      if (userContent.startsWith('Q: ')) {
        if (typeof rerank === 'function') {
          const [first, ...rest] = userContent.split('\n');
          const out = await rerank({ query: first.slice(3), candidates: rest, model: body.model });
          if (out === null) return reply(503, { error: { message: 'rerank unavailable' } });
          return reply(200, { choices: [{ message: { content: JSON.stringify({ selected: out }) } }] });
        }
        return reply(503, { error: { message: 'rerank not configured in test fake' } });
      }
      const query = userContent.replace(/^<query>|<\/query>$/g, '');
      return reply(200, { choices: [{ message: { content: translations[query] ?? '' } }] });
    }
    return reply(404, { error: { message: 'not found' } });
  };
  return { impl, calls };
}

/** A sink that collects what a CLI writes. */
export function sink() {
  const chunks = [];
  return { write: (text) => { chunks.push(String(text)); return true; }, text: () => chunks.join('') };
}
