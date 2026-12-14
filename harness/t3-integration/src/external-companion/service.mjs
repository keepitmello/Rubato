import { listExternalCompanions, mutateExternalCompanion } from '../../../companion/registry.mjs';
import { engineSessions } from '../companion/service.mjs';
import { body, fail, json, machine } from './protocol.mjs';
import { setup } from './setup.mjs';
export { search } from './search.mjs';

// Never infer a missing room mark from a failed inventory read.
export async function excludedSessions() {
  return (await engineSessions()).filter(row => row.companion || row.sideChatOf || row.sessionId.startsWith('st_')).map(row => row.sessionId);
}

export function gateway(environmentId, env = process.env) {
  const profiles = () => listExternalCompanions(environmentId, env);
  const seen = new Map();
  let changes = Promise.resolve();
  async function change(input, io) {
    const { action, id, watching, leadId } = input ?? {};
    const existing = profiles().find(p => p.id === id);
    if (action !== 'create' && !existing) return fail(404, 'Unknown companion');
    if (action === 'follow') {
      if (typeof watching !== 'boolean' || typeof leadId !== 'string' || !leadId || leadId.length > 256) return fail(400, 'Invalid follow request');
      await io.call(id, watching ? 'follow_lead' : 'unfollow_lead', { leadId });
      return json({ ok: true, id });
    }
    if (action === 'update' && input.enabled === true && !existing.enabled) await io.resume(id);
    const result = await mutateExternalCompanion(environmentId, input, env);
    if (action === 'delete') {
      seen.delete(id);
      await io.remove(id);
    }
    return json({ ok: true, id: result.id, tokens: result.tokens });
  }
  return {
    enabledIds: () => profiles().filter(p => p.enabled).map(p => p.id),
    async handle(request, io, management) {
      const { pathname } = new URL(request.url);
      if (!management) {
        const match = /^\/rubato\/external-companion\/([^/]+)\/(signal|mcp)$/.exec(pathname);
        if (!match) return fail(404, 'Not found');
        const [, id, action] = match;
        const response = await machine(request, profiles().find(p => p.id === id), action === 'signal', io);
        if (response.ok) seen.set(id, { ...seen.get(id), [action === 'signal' ? 'lastSignalAt' : 'lastMcpAt']: new Date().toISOString() });
        return response;
      }
      if (pathname === '/rubato/external-companions') {
        if (request.method === 'GET') {
          const companions = [];
          for (const { id, title, preset, enabled, createdAt } of profiles()) {
            companions.push({ id, title, preset, enabled, createdAt, lastSignalAt: null, lastMcpAt: null,
              ...seen.get(id), followedLeads: await io.followed(id) });
          }
          return json({ companions });
        }
        if (request.method === 'POST') {
          const input = await body(request);
          if (input instanceof Response) return input;
          // Queue mutations only. Neither a slow search nor a Hook poll delays revocation.
          const changed = changes.then(() => change(input, io));
          changes = changed.catch(() => {});
          return changed.catch(() => fail(400, 'Could not apply companion change'));
        }
      }
      const match = /^\/rubato\/external-companions\/([^/]+)\/setup$/.exec(pathname);
      if (match && request.method === 'GET') {
        const profile = profiles().find(p => p.id === match[1]);
        if (!profile) return fail(404, 'Unknown companion');
        return json(await setup(profile.id, profile.preset, io.serverPort, io.httpsPort));
      }
      return fail(405, 'Method not allowed');
    },
  };
}
