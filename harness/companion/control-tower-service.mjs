// The control tower as a resident service of the engine (pi-server resident-services.mjs): it runs in
// its own thread, so a fault here ends that thread only and the engine starts it again.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { startControlTower } from './control-tower.mjs';

export async function start(ctx) {
  // The engine writes a conversation as `<created>_<id>.jsonl` in its sessions folder (pi-server session-files.mjs).
  const sessionExists = async (id) => (await readdir(path.join(ctx.agentDir, 'sessions')).catch(() => []))
    .some((name) => name.endsWith(`_${id}.jsonl`));
  const tower = startControlTower({ env: ctx.env, onError: ctx.onError, connect: () => ctx.connect(), sessionExists,
    notify: (to, text, what, options) => ctx.host.wake({
      to,
      what,
      text,
      ...(options?.messageId ? { messageId: options.messageId } : {}),
      ...(typeof options?.urgent === 'boolean' ? { urgent: options.urgent } : {}),
    }) });
  return {
    /** Checks now instead of at the next poll (settings were just saved). */
    poke: () => tower.poke(),
    sessionId: () => tower.sessionId ?? null,
    close: () => tower.close(),
  };
}
