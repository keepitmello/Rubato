import { sessionPort } from '../../src/session-process.mjs';
import { PiCommandRejected } from '../../src/contracts.mjs';

let id;
const port = sessionPort(process, {
  start({ metadata }) { id = metadata.id; return { sessionId: id }; },
  async request({ command, options }) {
    if (command.type === 'fail') process.exit(1);
    if (command.type === 'deny') throw new PiCommandRejected('not available');
    if (command.type === 'link') return port.call('link', { name: 'list', args: { id } });
    if (command.type === 'wait') {
      const controller = new AbortController();
      const result = port.call('link', { name: 'wait', args: {} }, controller.signal);
      controller.abort();
      return result;
    }
    if (command.type === 'block') return new Promise(() => {});
    if (options?.withBoundary) {
      port.send({ event: { value: { type: 'agent_start' }, bytes: 22 } });
      return { data: id, eventSequence: 1 };
    }
    return id;
  },
}, frame => {
  if (frame.drain) port.send({ quiet: true });
  if (frame.stop) process.exit(0);
}, () => process.exit(1));
