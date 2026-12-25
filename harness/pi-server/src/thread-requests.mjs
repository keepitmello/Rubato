import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * What the app should do with the thread that shows a conversation: the app's own Archive, Delete,
 * rename, stop or message delivery, or a background report to an external lead. The app's bridge
 * (T3 bridge.mjs applyThreadRequests) takes these from the engine, applies them to its threads and
 * settles them.
 */
export const THREAD_ACTIONS = Object.freeze(['archive', 'delete', 'rename', 'notify', 'cancel-notice', 'send', 'stop']);
const LIVE_ACTIONS = new Set(['send', 'stop']);

const valid = (item) => item && typeof item.id === 'string' && typeof item.sessionId === 'string'
  && THREAD_ACTIONS.includes(item.action) && !LIVE_ACTIONS.has(item.action)
  && (item.action !== 'rename' || typeof item.title === 'string')
  && (item.action !== 'notify' || (['threadId', 'runId', 'text', 'outcome'].every(key => typeof item[key] === 'string' && item[key])
    && (item.summary === undefined || (typeof item.summary === 'string' && item.summary.trim().length > 0))))
  && (item.action !== 'cancel-notice' || ['targetId', 'threadId', 'runId'].every(key => typeof item[key] === 'string' && item[key]));

const validSettlement = (entry) => typeof entry === 'string'
  || (entry !== null && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.id === 'string' && entry.id.length > 0);

/**
 * Durable requests wait until the app settles them, across engine restarts when `file` is given: an
 * app that is closed applies them when it next runs. A newer durable request of the same action for
 * the same conversation replaces the older one; notifications keep each stable event id.
 * Interactive `send` and `stop` requests are live in-memory handoffs awaited by the caller (`dispatch`),
 * so an unacknowledged send never fires unexpectedly on a later app launch.
 */
export function createThreadRequests({ file, now = Date.now, onError = () => {}, onAdded } = {}) {
  let items = [];
  let liveItems = [];
  const waiters = new Map();
  const loaded = !file ? Promise.resolve() : readFile(file, 'utf8')
    .then((text) => { const parsed = JSON.parse(text); if (Array.isArray(parsed)) items = parsed.filter(valid); })
    .catch((error) => { if (error?.code !== 'ENOENT') onError(error); });
  let writing = Promise.resolve();
  const save = () => {
    if (!file) return writing;
    const text = JSON.stringify(items);
    const saved = writing.then(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, text);
      await rename(temporary, file);
    });
    writing = saved.catch(onError);
    return saved;
  };
  const notifyAdded = () => {
    try { onAdded?.(); } catch (error) { onError(error); }
  };
  return {
    async add({ sessionId, action, title, id, targetId, threadId, runId, text, outcome, summary, data, mode, requireActiveRun }) {
      if (typeof sessionId !== 'string' || !sessionId) throw new TypeError('A thread request needs a session id');
      if (!THREAD_ACTIONS.includes(action)) throw new TypeError(`A thread request is one of ${THREAD_ACTIONS.join(', ')}`);
      if (action === 'rename' && (typeof title !== 'string' || !title.trim())) throw new TypeError('A rename needs a title');
      if (action === 'notify' && ![id, threadId, runId, text, outcome].every(value => typeof value === 'string' && value))
        throw new TypeError('A notice needs a stable id, origin thread/run, text and outcome');
      if (action === 'notify' && summary !== undefined && (typeof summary !== 'string' || !summary.trim()))
        throw new TypeError('A notice summary must be a non-empty string');
      if (action === 'cancel-notice' && ![id, targetId, threadId, runId].every(value => typeof value === 'string' && value))
        throw new TypeError('A cancel-notice needs a stable id, targetId, and origin thread/run');
      if (action === 'send' && (!data || typeof data !== 'object'))
        throw new TypeError('A send request needs delivery data');
      await loaded;
      if (LIVE_ACTIONS.has(action)) {
        const request = {
          id: typeof id === 'string' && id ? id : randomUUID(),
          sessionId,
          action,
          ...(typeof threadId === 'string' && threadId ? { threadId } : {}),
          ...(action === 'send' ? { data, ...(mode ? { mode } : {}), ...(requireActiveRun === true ? { requireActiveRun: true } : {}) } : {}),
          at: now(),
        };
        liveItems = [...liveItems.filter((item) => item.id !== request.id), request];
        notifyAdded();
        return { ...request };
      }
      if (action === 'cancel-notice') {
        const request = items.find(item => item.id === id) ?? {
          id, sessionId, action, targetId, threadId, runId, at: now(),
        };
        // Drop any still-unsettled matching notify immediately so it never reaches the app,
        // while still forwarding cancel-notice in case the app already pulled and queued it.
        items = [
          ...items.filter((item) => item.id !== id && !(item.action === 'notify' && item.id === targetId)),
          request,
        ];
        await save();
        notifyAdded();
        return { ...request };
      }
      const request = action === 'notify'
        ? items.find(item => item.id === id) ?? {
          id, sessionId, action, threadId, runId, text, outcome,
          ...(typeof summary === 'string' && summary.trim() ? { summary: summary.trim() } : {}),
          at: now(),
        }
        : { id: randomUUID(), sessionId, action, ...(action === 'rename' ? { title: title.trim() } : {}), at: now() };
      items = [...items.filter((item) => action === 'notify' ? item.id !== id
        : !(item.sessionId === sessionId && item.action === action)), request];
      await save();
      notifyAdded();
      return { ...request };
    },
    async dispatch(input, { timeoutMs = 15000, signal } = {}) {
      const request = await this.add(input);
      return await new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          waiters.delete(request.id);
          liveItems = liveItems.filter((item) => item.id !== request.id);
        };
        const onAbort = () => {
          cleanup();
          reject(Object.assign(new Error('session tool aborted'), { code: 'unavailable' }));
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(Object.assign(
            new Error(`The Rubato app did not answer for conversation ${input.sessionId}; make sure the app is open`),
            { code: 'unavailable' },
          ));
        }, timeoutMs);
        timer.unref?.();
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort, { once: true });
        waiters.set(request.id, {
          resolve: (value) => { cleanup(); resolve(value); },
          reject: (error) => { cleanup(); reject(error); },
        });
      });
    },
    async pending() {
      await loaded;
      return [...items.map((item) => ({ ...item })), ...liveItems.map((item) => ({ ...item }))];
    },
    async settle(entries) {
      if (!Array.isArray(entries) || entries.some((entry) => !validSettlement(entry)))
        throw new TypeError('settle takes a list of request ids');
      await loaded;
      const byId = new Map(entries.map((entry) => (typeof entry === 'string' ? [entry, { id: entry, ok: true }] : [entry.id, entry])));
      const before = items.length;
      const beforeLive = liveItems.length;
      items = items.filter((item) => !byId.has(item.id));
      liveItems = liveItems.filter((item) => !byId.has(item.id));
      if (items.length !== before) await save();
      for (const [id, outcome] of byId) {
        const waiter = waiters.get(id);
        if (!waiter) continue;
        if (outcome.ok === false) {
          waiter.reject(Object.assign(new Error(outcome.error || 'App thread request failed'), { code: outcome.code || 'delivery_failed' }));
        } else {
          waiter.resolve(outcome.result ?? {});
        }
      }
      return (before - items.length) + (beforeLive - liveItems.length);
    },
  };
}
