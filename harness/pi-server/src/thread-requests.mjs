import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * What the app should do with the thread that shows a conversation: the app's own Archive, Delete
 * or rename, or a background report to an external lead. The app's inventory pass (T3 bridge.mjs
 * applyThreadRequests) takes these from the engine, applies them to its threads and settles them.
 */
export const THREAD_ACTIONS = Object.freeze(['archive', 'delete', 'rename', 'notify']);

const valid = (item) => item && typeof item.id === 'string' && typeof item.sessionId === 'string'
  && THREAD_ACTIONS.includes(item.action) && (item.action !== 'rename' || typeof item.title === 'string')
  && (item.action !== 'notify' || ['threadId', 'runId', 'text', 'outcome'].every(key => typeof item[key] === 'string' && item[key]));

/**
 * Requests wait until the app settles them, across engine restarts when `file` is given: an app that
 * is closed applies them when it next runs. A newer request of the same action for the same
 * conversation replaces the older one. Notifications instead keep each stable event id.
 */
export function createThreadRequests({ file, now = Date.now, onError = () => {} } = {}) {
  let items = [];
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
  return {
    async add({ sessionId, action, title, id, threadId, runId, text, outcome }) {
      if (typeof sessionId !== 'string' || !sessionId) throw new TypeError('A thread request needs a session id');
      if (!THREAD_ACTIONS.includes(action)) throw new TypeError(`A thread request is one of ${THREAD_ACTIONS.join(', ')}`);
      if (action === 'rename' && (typeof title !== 'string' || !title.trim())) throw new TypeError('A rename needs a title');
      if (action === 'notify' && ![id, threadId, runId, text, outcome].every(value => typeof value === 'string' && value))
        throw new TypeError('A notice needs a stable id, origin thread/run, text and outcome');
      await loaded;
      const request = action === 'notify'
        ? items.find(item => item.id === id) ?? { id, sessionId, action, threadId, runId, text, outcome, at: now() }
        : { id: randomUUID(), sessionId, action, ...(action === 'rename' ? { title: title.trim() } : {}), at: now() };
      items = [...items.filter((item) => action === 'notify' ? item.id !== id
        : !(item.sessionId === sessionId && item.action === action)), request];
      await save();
      return { ...request };
    },
    async pending() {
      await loaded;
      return items.map((item) => ({ ...item }));
    },
    async settle(ids) {
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new TypeError('settle takes a list of request ids');
      await loaded;
      const before = items.length;
      items = items.filter((item) => !ids.includes(item.id));
      if (items.length !== before) await save();
      return before - items.length;
    },
  };
}
