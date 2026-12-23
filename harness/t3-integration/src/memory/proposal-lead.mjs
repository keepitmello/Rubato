import { link, lstat, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { resolveAgentDir } from '../../../rubato-pi/src/runtime-paths.mjs';
import { readDescriptor } from '../../../pi-server/src/descriptor.mjs';

// The engine's create RPC generates a fresh session id on every call. Use its
// own writer out of inventory first. Only the header selected by the proposal
// transaction can ever appear in sessions/, even after a lost reply or restart.
export function proposalLead({ env, home }) {
  const profile = resolveAgentDir(env, home);
  const staging = path.join(profile, 'proposal-leads');
  const sessions = path.join(profile, 'sessions');
  return {
    async stage(cwd, title) {
      const { SessionFiles } = await import('../../../pi-server/src/session-files.mjs');
      const files = new SessionFiles(staging);
      try {
        const session = await files.create({ cwd, title });
        return { sessionId: session.id, file: path.basename(session.file) };
      } finally { await files.close(); }
    },
    async discard({ file }) {
      await unlink(path.join(staging, file));
    },
    async start({ sessionId, file }, cwd, message, beforePrompt) {
      if (!/^[a-zA-Z0-9-]+$/.test(sessionId) || !/^[a-zA-Z0-9_.-]+$/.test(file)
        || !file.endsWith(`_${sessionId}.jsonl`)) throw new Error('Invalid lead receipt');
      const { SessionClient } = await import('../../../pi-server/src/client.mjs');
      const { readSessionMetadata } = await import('../../../pi-server/src/session-metadata.mjs');
      const descriptor = await readDescriptor(path.join(profile, 'server', 'connection.json'));
      const client = new SessionClient({ ...descriptor, sessionTimeoutMs: 60_000 });
      try {
        await client.connect();
        await mkdir(sessions, { recursive: true, mode: 0o700 });
        const target = path.join(sessions, file);
        const source = path.join(staging, file);
        const verify = async name => {
          const stats = await lstat(name, { bigint: true });
          const row = stats.isFile() && await readSessionMetadata(name, stats);
          if (row?.id !== sessionId || row.cwd !== cwd || row.companion || row.sideChatOf || row.systemPrompt) {
            throw new Error('Lead does not match the approved workspace');
          }
        };
        try {
          await verify(source);
          await link(source, target);
        } catch (error) {
          if (!['EEXIST', 'ENOENT'].includes(error.code)) throw error;
        }
        await verify(target);
        await unlink(source).catch(error => { if (error.code !== 'ENOENT') throw error; });
        await client.attach(sessionId);
        // A retry after a lost prompt receipt must not send a second turn.
        const { messages } = await client.command({ type: 'get_messages' });
        const first = messages.find(m => m.role === 'user');
        if (first) {
          const text = Array.isArray(first.content) ? first.content.map(c => c.text).join('') : first.content;
          if (text !== message) throw new Error('Lead already in use');
          return;
        }
        beforePrompt();
        await client.command({ type: 'prompt', message });
      } finally { await client.close().catch(() => {}); }
    },
  };
}
