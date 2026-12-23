import { parentPort, workerData } from 'node:worker_threads';
import { createAppThreadStore } from './app-threads.mjs';
import { createInspector } from './session-inspect.mjs';
import { configuredClient } from './session-search.mjs';

const { input, sessions, agentDir, sessionsDir, dbPath } = workerData;
const titles = new Map(sessions.map(s => [s.sessionId, s.title]));
const inspector = createInspector({ agentDir, sessionsDir,
  cwds: () => sessions.map(s => s.cwd).filter(Boolean), titleOf: id => titles.get(id),
  locate: async id => titles.has(id),
  appThreads: dbPath ? createAppThreadStore({ dbPath }) : null, client: configuredClient(process.env),
});
parentPort.postMessage(await inspector.search(input));
