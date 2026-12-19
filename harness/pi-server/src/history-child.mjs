import './worker-parent.mjs';
import { threadPage } from './thread-history.mjs';
import { wire } from './wire.mjs';

process.once('message', async query => {
  let result;
  try {
    const page = query.view === 'thread' ? await threadPage(query) : null;
    result = { value: page ?? wire(await (await import('./session-files.mjs')).readHistory(query)) };
  } catch (error) {
    result = { error: error.message, bytes: error.bytes, budget: error.budget };
  }
  process.send(result, error => process.exit(error ? 1 : 0));
});
