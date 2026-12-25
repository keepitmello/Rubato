import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// AGY inserts its environment and skill catalog between the shared contract and closing pieces.
// CODA_PIECES remains exported for lead and legacy pre-`coda=` bundles; teammates and subagents use worker-voice.md.
export const CODA_PIECES = Object.freeze(['calm.pi.md', 'voice.md']);
export const WORKER_CODA_PIECES = Object.freeze(['calm.pi.md', 'worker-voice.md']);
export const ROLE_CODA_PIECES = Object.freeze({ lead: CODA_PIECES, teammate: WORKER_CODA_PIECES, agent: WORKER_CODA_PIECES });
export const ROLE_PIECES = Object.freeze(Object.fromEntries(['lead', 'teammate', 'agent'].map(role => [
  role, Object.freeze([
    'preamble.pi.md', `core-${role}.pi.md`, 'base.pi.md', 'brief-exchange.pi.md',
    ...(role === 'lead' ? ['delivery.pi.md'] : []), ...ROLE_CODA_PIECES[role],
  ]),
])));

// The header stays out of the model input. Record the split in the same artifact as the text
// so Pi can pin both without rereading possibly newer source pieces during a session.
export async function buildPromptsInto(source, dest) {
  await mkdir(dest, { recursive: true });
  const written = [];
  for (const [role, pieces] of Object.entries(ROLE_PIECES)) {
    const chunks = await Promise.all(pieces.map(async file => `${await readFile(join(source, file), 'utf8')}\n`));
    const tail = chunks.slice(-ROLE_CODA_PIECES[role].length).join('').length;
    const text = `<!-- 생성물입니다. 정본은 harness/prompts 의 조각들이고 build.sh 로 다시 만듭니다. coda=${tail} -->\n\n${chunks.join('')}`;
    const file = join(dest, `${role}.pi.md`);
    const current = await readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (current !== text) await writeFile(file, text, 'utf8');
    written.push(file);
  }
  return written;
}
