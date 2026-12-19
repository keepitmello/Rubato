import { loadHostedRuntime } from './hosted-runtime.mjs';
import { sessionPort } from './session-process.mjs';
import { SessionWorker } from './session-worker.mjs';
import { EVENT_BUDGET, measure } from './wire.mjs';
import { exitEngine, installExitGuard } from './exit-guard.mjs';

let worker, gate, draining, closing;
installExitGuard();
process.once('disconnect', () => exitEngine(1));
function finish(error) {
  if (closing) return;
  closing = true;
  if (!error || !process.connected) return exitEngine(error ? 1 : 0);
  process.send({ failure: error.message }, () => exitEngine(1));
}

function beginDrain() {
  if (draining) return;
  draining = true;
  gate?.begin();
  let last;
  const report = () => {
    const quiet = gate?.quiet ?? true;
    if (quiet !== last) port.send({ quiet });
    last = quiet;
  };
  report();
  setInterval(report, 50).unref();
}

const port = sessionPort(process, {
  async start({ metadata, runtimeRoot, agentDir, methods }) {
    const linkApi = Object.freeze(Object.fromEntries(methods.map(name => [name, ({ signal, ...args } = {}) =>
      port.call('link', { name, args }, signal)])));
    const hosted = await loadHostedRuntime({ runtimeRoot, agentDir, linkApi });
    gate = await hosted.loadDrainGate();
    const options = await hosted.createWorkerOptions();
    worker = new SessionWorker(metadata, options(metadata));
    // A fork or switch can re-key the live writer without replacing the child.
    hosted.bindHost({ getSessionWorker: id =>
      (worker.runtime?.session?.sessionManager?.getSessionId() ?? worker.metadata.id) === id ? worker : undefined });
    // Apply the router's event budget here, before the IPC copy. Responses
    // and the agent's own messages are not part of this rolling event log.
    worker.on('event', event => port.send({ event: measure(event, EVENT_BUDGET) }));
    worker.terminated.then(finish);
    return worker.start();
  },
  request: ({ command, options }) => worker.request(command, options),
}, frame => {
  if (frame.stop) {
    if (!worker) return finish();
    void worker.stop().catch(finish);
  } else if (frame.drain) beginDrain();
  else if (frame.reply) worker.reply(frame.reply);
}, () => exitEngine(1));
