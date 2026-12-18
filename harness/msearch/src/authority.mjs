// Shared by the engine, the stand-alone CLI and the desktop service. The desktop
// carries opaque packets between its two authenticated connections. Neither
// machine needs an inbound port, a second SSH login or a copy of the other repo.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const unavailable = 'Shared memory is unavailable. Reconnect both devices in Rubato. No local copy was used.';
export const SHARE_TIMEOUT = 6_000;
export const shareDir = (root) => path.join(root, 'sharing');
export const mailbox = (root, grant) => path.join(shareDir(root), grant);

export function canonicalFolder(cwd) {
  try { return realpathSync.native(cwd); }
  catch {
    // A deleted checkout can still have a symlinked ancestor (e.g. /var on
    // macOS). Keep the very same identity before and after its removal.
    const full = path.resolve(cwd);
    const parent = path.dirname(full);
    return parent === full ? full : path.join(canonicalFolder(parent), path.basename(full));
  }
}

export function readSharing(root) {
  let state;
  try { state = JSON.parse(readFileSync(path.join(shareDir(root), 'authority.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw new Error(unavailable);
  }
  if (state?.version !== 1 || !['host', 'client'].includes(state.mode)
      || !Array.isArray(state.grants) || (state.mode === 'client' && state.grants.length !== 1)
      || !state.grants.length
      || !state.grants.every(g => Array.isArray(g?.projects) && g.projects.length && /^[a-f0-9-]{36}$/.test(g.id) && /^[a-f0-9]{64}$/.test(g.key)
        && g.projects.every(p => typeof p?.cwd === 'string' && path.isAbsolute(p.cwd) && /^[a-z0-9][a-z0-9-]*$/.test(p.store))))
    throw new Error(unavailable);
  return state;
}

export function writePrivate(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  renameSync(temp, file);
}

function route(state, cwd) {
  if (!state) return undefined;
  const root = canonicalFolder(cwd);
  const projects = state.grants.flatMap(g => g.projects).map(({ cwd, store }) => ({ cwd, store }));
  // A child folder may itself be a linked project. Match the deepest whole
  // path, not a string prefix or the folder's (non-unique) basename.
  const current = projects.sort((a, b) => b.cwd.length - a.cwd.length).find(p => {
    const rel = path.relative(p.cwd, root);
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
  });
  return { mode: state.mode, projects, ...(current ? { project: current.store } : {}) };
}

export function shareRoute(memoryRoot, cwd) {
  return route(readSharing(memoryRoot), cwd);
}

export function seal(grant, id, direction, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(grant.key, 'hex'), iv);
  cipher.setAAD(Buffer.from(`${grant.id}:${id}:${direction}`));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return { grant: grant.id, id, box: Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64') };
}

export function unseal(grant, packet, direction) {
  if (packet.grant !== grant.id || !/^[a-f0-9-]{36}$/.test(packet.id) || typeof packet.box !== 'string'
      || packet.box.length > 16 * 1024 * 1024) throw new Error(unavailable);
  const bytes = Buffer.from(packet.box, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(grant.key, 'hex'), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(`${grant.id}:${packet.id}:${direction}`));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
}

// Each operation lives only for this invocation. A timeout never becomes a
// write-behind or retries a write whose acknowledgement could have been lost.
export async function requestSharedMemory(memoryRoot, cwd, operation) {
  const state = readSharing(memoryRoot);
  if (state?.mode !== 'client') throw new Error(unavailable);
  const grant = state.grants[0];
  const id = randomUUID();
  const file = path.join(mailbox(memoryRoot, grant.id), id);
  const deadline = Date.now() + SHARE_TIMEOUT;
  const store = route(state, cwd).project ?? null;
  const packet = seal(grant, id, 'request', { store, operation, deadline });
  writePrivate(`${file}.request`, packet);
  try {
    let nextCheck = deadline;
    while (Date.now() < deadline + 120_000) {
      await delay(60);
      let reply;
      try { reply = JSON.parse(await readFile(`${file}.reply`, 'utf8')); }
      catch (error) {
        if (error.code !== 'ENOENT') throw new Error(unavailable);
        if (Date.now() >= nextCheck) {
          // A long-running search renews its claim. Closing the desktop in
          // flight must not leave every memory tool hanging for two minutes.
          const claim = await stat(`${file}.sent`).catch(() => null);
          if (!claim) throw new Error(unavailable);
          if (Date.now() - claim.mtimeMs > SHARE_TIMEOUT * 2 || readSharing(memoryRoot)?.grants[0]?.id !== grant.id)
            break;
          nextCheck = Date.now() + 1_000;
        }
        continue;
      }
      if (reply.id !== id || readSharing(memoryRoot)?.grants[0]?.id !== grant.id) throw new Error(unavailable);
      const result = unseal(grant, reply, 'response');
      if (result.error) throw new Error(result.error);
      return result.value;
    }
    throw new Error(`${unavailable} The result is unknown. Check the host before retrying.`);
  } finally {
    await Promise.all(['request', 'sent', 'reply'].map(ext => unlink(`${file}.${ext}`).catch(() => {})));
  }
}
