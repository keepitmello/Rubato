// A work location is the only source of routes. Keep just the local folders,
// original store ids and packet keys needed by agents outside the desktop.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { readFile, readdir, rename, rm, rmdir, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { listCompanions } from '../../../companion/registry.mjs';
import {
  canonicalFolder, mailbox, readSharing, seal, shareDir, SHARE_TIMEOUT, unseal, writePrivate,
} from '../../../msearch/src/authority.mjs';
import {
  explicitAgentName, explicitStoreName, gitRoot, listStoreDirs, readStoreRecord, resolveStore, sanitizeToSlug, shortHash,
} from '../../../msearch/src/scope.mjs';

const uuid = /^[a-f0-9-]{36}$/;
const safeStore = /^[a-z0-9][a-z0-9-]{0,126}$/;
const validId = value => typeof value === 'string' && /^[^\x00-\x1f]{1,512}$/.test(value);
const deny = () => { throw new Error('Invalid work location.'); };
const contains = (dir, file) => {
  const rel = path.relative(dir, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
};

function projectFolder(cwd, home, root, profiles) {
  if (!validId(cwd) || !path.isAbsolute(cwd)) deny();
  const folder = canonicalFolder(cwd);
  if (folder === canonicalFolder(home) || path.dirname(folder) === folder
      || contains(canonicalFolder(root), folder) || contains(folder, canonicalFolder(root))
      || profiles.some(p => contains(canonicalFolder(p.home), folder) || contains(folder, canonicalFolder(p.home)))) deny();
  return folder;
}

function allowedStore(root, store, profiles) {
  if (!safeStore.test(store) || store === 'home' || profiles.some(p => p.memoryAgent === store)) deny();
  // A symlinked repository must not turn this into a file service.
  for (const id of [store, 'user.shared']) {
    let file = root;
    for (const part of ['agents', id, 'repo']) {
      file = path.join(file, part);
      if (existsSync(file) && lstatSync(file).isSymbolicLink()) deny();
    }
  }
  return store;
}

// Resolve from the authority's folder and metadata. A missing checkout keeps
// its old identity. Never hand out an unrelated store by slug on a collision.
function projectStore(root, cwd, existing) {
  const agents = path.join(root, 'agents');
  const prior = existing.find(p => p.cwd === cwd);
  if (prior) return prior.store;
  const project = gitRoot(cwd) ?? cwd;
  const explicit = explicitAgentName(cwd);
  if (explicit) return explicitStoreName(explicit);
  const stores = listStoreDirs(agents);
  const recorded = stores.find(store => {
    const roots = readStoreRecord(path.join(agents, store))?.roots;
    return roots?.includes(cwd) || roots?.includes(project);
  });
  if (recorded) return recorded;
  const base = sanitizeToSlug(path.basename(project));
  if (stores.includes(base) || existing.some(p => p.store === base && p.cwd !== cwd))
    return `${base}-${shortHash(project)}`;
  return base;
}

export function workMemoryActions({ root, home, env, dispatch }) {
  const config = path.join(shareDir(root), 'authority.json');
  const local = () => readSharing(root) ?? { version: 1, grants: [] };
  const profiles = () => listCompanions(env);
  const clientRoute = id => {
    const state = local();
    if (state.mode !== 'client' || state.grants[0].id !== id) deny();
    return state.grants[0];
  };

  function link({ hostId, clientId, projects, route, restore, expected }) {
    if (!validId(hostId) || !validId(clientId) || hostId === clientId
        || !Array.isArray(projects) || projects.length > 256) deny();
    const client = route !== undefined;
    mkdirSync(shareDir(root), { mode: 0o700, recursive: true });
    const lock = `${config}.lock`;
    const fd = openSync(lock, 'wx', 0o600);
    try {
      const state = local();
      const previous = state.grants.find(g => g.hostId === hostId && g.clientId === clientId);
      const others = state.grants.filter(g => g !== previous);
      // Multiple desktop windows can discover the same pair independently.
      // A stale list must not erase a newer project's route during linking or rollback.
      if (expected !== undefined) {
        const sameFolders = list => Array.isArray(list) && list.length === (previous?.projects.length ?? 0) &&
          list.every((item, i) => item.id === previous.projects[i].id && canonicalFolder(item.cwd) === previous.projects[i].cwd);
        if (!sameFolders(expected) && !sameFolders(projects)) deny();
      }
      if (!projects.length) {
        if (previous) {
          if (client !== (state.mode === 'client')) deny();
          if (others.length) writePrivate(config, { ...state, grants: others });
          else unlinkSync(config);
          if (!client) {
            // A failed second hop must not strand the work device with a stale
            // key. Keep replay receipts until their normal expiry on rollback.
            return { route: null, removed: { id: previous.id, key: previous.key } };
          }
          void rm(mailbox(root, previous.id), { recursive: true, force: true }).catch(() => {});
        }
        return { route: null, ...(expected !== undefined ? { unchanged: !previous } : {}) };
      }
      if (client) {
        if (others.length || state.mode === 'host' || !uuid.test(route?.id) || !/^[a-f0-9]{64}$/.test(route.key)
            || route.hostId !== hostId || route.clientId !== clientId || !Array.isArray(route.projects)
            || projects.length !== route.projects.length) deny();
      } else if (state.mode === 'client' || others.some(g => g.hostId !== hostId)) deny();
      const existing = state.grants.flatMap(g => g.projects);
      const companions = profiles();
      const bindings = [];
      for (const project of projects) {
        if (!validId(project?.id)) deny();
        const cwd = projectFolder(project.cwd, home, root, companions);
        if (bindings.some(p => p.id === project.id || p.cwd === cwd)) deny();
        if (client) {
          const store = route.projects.find(p => p.id === project.id)?.store;
          if (!store || !safeStore.test(store)) deny();
          const localStore = existing.find(p => p.cwd === cwd)?.localStore ?? resolveStore(cwd, path.join(root, 'agents'), home);
          if (localStore) allowedStore(root, localStore, companions);
          bindings.push({ id: project.id, cwd, store, localStore });
        } else {
          const store = allowedStore(root, projectStore(root, cwd, [...existing, ...bindings]), companions);
          bindings.push({ id: project.id, cwd, store });
        }
      }
      const same = previous && JSON.stringify(previous.projects) === JSON.stringify(bindings);
      if (restore !== undefined && (client || !uuid.test(restore?.id) || !/^[a-f0-9]{64}$/.test(restore.key)
          || others.some(g => g.id === restore.id))) deny();
      const { id, key } = route ?? previous ?? restore ?? { id: randomUUID(), key: randomBytes(32).toString('hex') };
      const next = { id, key, hostId, clientId, projects: bindings };
      const unchanged = Boolean(same && previous.id === id && previous.key === key);
      if (!unchanged)
        writePrivate(config, { version: 1, mode: client ? 'client' : 'host', grants: [...others, next] });
      return client ? {} : { ...(expected !== undefined ? { unchanged } : {}),
        route: { ...next, projects: bindings.map(({ id, store }) => ({ id, store })) } };
    } finally {
      closeSync(fd);
      unlinkSync(lock);
    }
  }

  // There can be multiple open desktop windows. Atomic rename lets just one
  // of them claim each packet. Unclaimed operations expire with the caller.
  async function poll({ hostId, clientId, projects }) {
    // The desktop can resume a saved link without holding a key or re-linking it.
    const state = local();
    const current = state.grants[0];
    if (state.mode !== 'client' || hostId !== current.hostId || clientId !== current.clientId || !Array.isArray(projects)
        || projects.length !== current.projects.length || current.projects.some(p => !projects.includes(p.id))) deny();
    const id = current.id;
    const dir = mailbox(root, id);
    const end = Date.now() + 4_000;
    do {
      const names = await readdir(dir).catch(() => []);
      for (const name of names) {
        if (!name.endsWith('.request') || !uuid.test(name.slice(0, -8))) continue;
        const file = path.join(dir, name.slice(0, -8));
        try {
          await rename(`${file}.request`, `${file}.sent`);
          const packet = JSON.parse(await readFile(`${file}.sent`, 'utf8'));
          if (unseal(clientRoute(id), packet, 'request').deadline >= Date.now()) return { packet };
          await unlink(`${file}.sent`);
        } catch { /* claimed or cancelled by another process */ }
      }
      await delay(150);
    } while (Date.now() < end);
    return { packet: null };
  }

  async function execute({ packet }) {
    const state = local();
    const grant = state.grants.find(g => g.id === packet?.grant);
    if (state.mode !== 'host' || !grant) deny();
    const { store, operation, deadline } = unseal(grant, packet, 'request');
    if (!Number.isSafeInteger(deadline) || deadline < Date.now() || deadline > Date.now() + SHARE_TIMEOUT * 2) deny();
    if (store !== null && !grant.projects.some(p => p.store === store)) deny();
    allowedStore(root, store ?? 'user', profiles());
    // Claim before executing; a captured packet can never cause a second edit,
    // even after a server restart. Beyond the window the packet itself expires.
    const dir = mailbox(root, grant.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const receipt = path.join(dir, `${packet.id}.used`);
    closeSync(openSync(receipt, 'wx', 0o600));
    setTimeout(() => void unlink(receipt).then(() => rmdir(dir)).catch(() => {}), SHARE_TIMEOUT * 3).unref();
    let result;
    try { result = { value: await dispatch(store, operation, grant) }; }
    catch { result = { error: 'The shared memory operation failed. Check the host before retrying.' }; }
    if (!local().grants.some(g => g.id === grant.id && (store === null || g.projects.some(p => p.store === store)))) deny();
    return { packet: seal(grant, packet.id, 'response', result) };
  }

  function reply({ grant: id, request, packet }) {
    const grant = clientRoute(id);
    if (!uuid.test(request)) deny();
    const file = path.join(mailbox(root, id), request);
    if (!existsSync(`${file}.sent`)) return { delivered: false };
    const response = packet ?? seal(grant, request, 'response', {
      error: 'Shared memory is unavailable. Reconnect both devices and check the host before retrying.',
    });
    if (response.id !== request) deny();
    unseal(grant, response, 'response');
    writePrivate(`${file}.reply`, response);
    return { delivered: true };
  }

  return {
    'work-link': link,
    'work-poll': poll,
    'work-pending': async ({ grant, request }) => {
      clientRoute(grant);
      if (!uuid.test(request)) deny();
      const now = new Date();
      await utimes(path.join(mailbox(root, grant), `${request}.sent`), now, now);
      return { pending: true };
    },
    'work-execute': execute,
    'work-reply': reply,
  };
}
