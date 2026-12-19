import { fork } from 'node:child_process';
import { PayloadTooLargeError } from './wire.mjs';

// A JSONL row can be much larger than the whole reply. Keep its parse (and
// legacy migration) outside the router. Serialize cold reads across clients,
// not across the live sessions, and release the heap at the end of each page.
let tail = Promise.resolve();
const reads = new Map();
export function isolatedHistory(query) {
  const key = JSON.stringify(query);
  if (reads.has(key)) return reads.get(key);
  const read = tail.then(() => new Promise((resolve, reject) => {
    const child = fork(new URL('./history-child.mjs', import.meta.url), [], {
      execArgv: ['--max-old-space-size=768'], serialization: 'advanced', windowsHide: true,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 25_000,
    });
    let answer;
    child.once('error', reject);
    child.once('message', message => { answer = message; });
    child.once('close', (code, signal) => {
      if (answer?.error) reject(answer.budget ? new PayloadTooLargeError(answer.bytes, answer.budget) : new Error(answer.error));
      else if (!answer || code !== 0) reject(new Error(`History reader exited (${signal ?? code})`));
      else resolve(answer.value);
    });
    child.send(query);
  })).finally(() => reads.delete(key));
  tail = read.then(() => {}, () => {});
  reads.set(key, read);
  return read;
}
