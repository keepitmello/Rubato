import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { readLeadRole } from '../../rubato-pi/src/prompt-sources.mjs';
import { callPeerBridge, defaultBridgePath } from '../../t3-integration/src/device-client.mjs';
import { externalFollowStore } from './external-follow.mjs';
import { scheduledAgy } from './scheduled-agy.mjs';

const unavailable = message => Object.assign(new Error(message), { code: 'unavailable' });
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back', 'idle']);
const statusOf = task => task.hasPendingQuestion || task.pendingApproval ? 'waiting'
  : task.status === 'queued' ? 'starting' : task.status ?? 'running';
const same = (a, b) => a.environmentId === b.environmentId && a.projectId === b.projectId;

// The closest registered checkout owns a subfolder, even if that checkout is unlinked.
async function checkout(directory, cwd) {
  const roots = (directory.projects ?? []).filter(p => p.environmentId === directory.primaryEnvironmentId
    && !p.archived && path.isAbsolute(p.workspaceRoot ?? ''));
  const canonical = file => realpath(file).catch(() => path.resolve(file));
  const folder = await canonical(cwd);
  const matches = await Promise.all(roots.map(async project => {
    const root = await canonical(project.workspaceRoot);
    const relative = path.relative(root, folder);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return;
    return { project, relative, root };
  }));
  return matches.filter(Boolean).sort((a, b) => b.root.length - a.root.length)[0];
}

function remoteModel(providers = [], models) {
  // T3 inherits the *parent* model when omitted, and requires an explicit model
  // when switching providers. Use the first advertised peer model as fallback.
  const choices = providers.slice().sort((a, b) =>
    Number(b.providerInstanceId === 'rubato') - Number(a.providerInstanceId === 'rubato'))
    .flatMap(p => (p.models ?? []).map(model => ({ providerInstanceId: p.providerInstanceId, model })));
  for (const model of models) {
    const agy = scheduledAgy(model);
    const slot = agy && (['default', 'main'].includes(agy.instanceId) ? 'agy-rubato-lead'
      : /^sub\d*$/.test(agy.instanceId) ? `agy-rubato-lead-${agy.instanceId}` : agy.instanceId);
    const wanted = agy ? `agy/${slot}/${agy.model}` : model;
    const match = choices.find(c => c.model.toLowerCase() === wanted.toLowerCase()
      || c.model === model || (agy && c.providerInstanceId === slot && c.model === agy.model)
      || (!model.includes('/') && c.model.toLowerCase().endsWith(`/${model.toLowerCase()}`)));
    if (match) return match;
  }
  return choices[0] ?? {};
}

export function remoteLeads({ agentDir, env, now, peerBridge = callPeerBridge, slicePagedText }) {
  const store = externalFollowStore(path.join(agentDir, 'server', 'remote-leads.json'));
  const records = new Map(Object.entries(store.load()));
  function save(record) {
    records.set(record.sessionId, record);
    store.save(Object.fromEntries(records));
  }
  const call = (action, body, signal) => peerBridge(action, body, { bridgePath: defaultBridgePath(env), signal });
  async function request(action, body, signal) {
    const result = await call(action, body, signal);
    signal?.throwIfAborted();
    if (!result.ok) throw unavailable(`Peer ${action}: ${result.error}`);
    return result.data;
  }
  async function target(cwd) {
    const result = await call('projects', {}, AbortSignal.timeout(30000));
    if (!result.ok) {
      // No GUI bridge (including a stale descriptor) is normal for the CLI.
      if (!result.status && /not running|fetch failed|ECONNREFUSED/i.test(result.error)) return;
      throw unavailable(`Cannot check work locations: ${result.error}. Pass local: true to run here.`);
    }
    const directory = result.data;
    if (directory.workLocationsError) throw unavailable(`Cannot check work locations: ${directory.workLocationsError}. Pass local: true to run here.`);
    if (!directory.workLocations?.length) return;
    const match = await checkout(directory, cwd);
    if (!match) return;
    const preferred = directory.workLocations.find(w => w.members.some(m => same(m, match.project)))?.preferred;
    if (!preferred || preferred.environmentId === directory.primaryEnvironmentId) return;
    const peer = directory.environments?.find(e => e.environmentId === preferred.environmentId);
    const machine = peer?.label ?? preferred.environmentId;
    const project = directory.projects.find(p => same(p, preferred) && !p.archived);
    if (!project || peer?.canDelegate !== true || (peer.status && peer.status !== 'reachable')) {
      throw unavailable(`Preferred work location ${machine} cannot accept this delegation. Check the connection, access and project, or pass local: true to run on this machine.`);
    }
    return { project, peer, machine, relative: match.relative.split(path.sep).join('/') };
  }

  const info = ({ parent, taskId, ...session }) => ({ ...session, live: !terminal.has(session.status) });
  const thread = r => ({ environmentId: r.environmentId, remoteThreadId: r.remoteThreadId });
  const task = r => ({ sessionId: r.parent, taskId: r.taskId });
  async function create({ project, peer, machine, relative }, { from, cwd, text, title, role, companionId, goal, models }) {
    const { environmentId, projectId } = project;
    const selection = remoteModel(peer.providers, models);
    const brief = [];
    if (role !== undefined) brief.push((await readLeadRole({ name: role, companionId }, env)).value);
    if (goal) brief.push('Work autonomously until the objective is complete and verified or genuinely blocked. Report the outcome and evidence or the precise blocker in your final reply; it wakes the caller.');
    if (relative) brief.push(`Work in the project subfolder ${JSON.stringify(relative)}.`);
    brief.push(text);
    title = title?.trim() ?? text.trim().split('\n')[0].slice(0, 100);
    const started = await request('delegate', { sessionId: from, environmentId, projectId,
      task: brief.join('\n\n'), title, ...selection, background: true });
    const remoteThreadId = started.remoteChild?.threadId;
    if (!remoteThreadId || !started.taskId) throw unavailable(`Delegation to ${machine} returned no thread or task ID. Check the peer before retrying.`);
    const record = { sessionId: `peer:${randomUUID()}`, parent: from, environmentId, projectId, machine,
      remoteThreadId, taskId: started.taskId, cwd: path.resolve(cwd), title, status: statusOf(started),
      model: started.model ?? selection.model, updatedAt: now() };
    save(record);
    return { ...info(record), background: true };
  }

  async function snapshot(id, signal) {
    const r = records.get(id);
    const result = await request('status', task(r), signal);
    if (records.get(id).taskId !== r.taskId) return snapshot(id, signal);
    const status = statusOf(result);
    if (status !== r.status) save({ ...r, status, updatedAt: now() });
    const final = terminal.has(status) ? { entryId: r.taskId, role: 'assistant',
      text: (result.summary ?? result.latestTerminalSummary ?? status).slice(0, 1200) } : undefined;
    return { status, leaf: r.taskId, final, latestAssistant: final,
      ui: result.pendingApproval ? [String(result.pendingApproval.requestId)] : [] };
  }
  // T3 task status acknowledges completion on behalf of the parent. A passive
  // list/read must never consume that wake, so inspect the thread instead.
  async function timeline(r, limit, signal) {
    const data = await request('read_thread', { ...thread(r), limit }, signal);
    if (records.get(r.sessionId) === r && data.thread?.status && data.thread.status !== r.status) {
      save({ ...r, status: statusOf(data.thread), updatedAt: Date.parse(data.thread.updatedAt) || r.updatedAt });
    }
    return data;
  }
  async function list(cwds, needle, limit) {
    const matches = [...records.values()].filter(r => (!cwds || cwds.has(r.cwd))
      && (!needle || [r.title, r.cwd, r.sessionId, r.machine].some(s => s.toLowerCase().includes(needle))));
    const active = matches.filter(r => !terminal.has(r.status)).sort((a, b) => b.updatedAt - a.updatedAt);
    await Promise.allSettled(active.slice(0, limit).map(r => timeline(r, 1, AbortSignal.timeout(5000))));
    return matches.map(r => info(records.get(r.sessionId)));
  }
  async function read(id, { count, chars, entryId, beforeEntryId, offset, tools }) {
    const r = records.get(id);
    const data = await timeline(r, entryId || beforeEntryId ? 100 : count);
    let items = data.items;
    if (entryId || beforeEntryId) {
      const index = items.findIndex(i => i.itemId === (entryId ?? beforeEntryId));
      if (index < 0) throw unavailable('That entry is outside the recent peer timeline.');
      items = entryId ? items.filter(i => i === items[index] || (items[index].runId && i.runId === items[index].runId)) : items.slice(0, index);
    }
    const messages = items.flatMap(item => {
      const role = item.type === 'user_message' ? 'user' : item.type === 'assistant_message' ? 'assistant' : 'tool';
      if (!tools && role === 'tool') return [];
      return [{ entryId: item.itemId, role, at: item.updatedAt,
        ...slicePagedText(item.text ?? item.title ?? '', chars, entryId === item.itemId ? offset : 0, !!entryId) }];
    });
    return { session: info(records.get(id)), messages: messages.slice(-count), truncated: !!(data.hasMore || data.earlierPosition != null || messages.length > count) };
  }
  async function send(id, text) {
    const r = records.get(id);
    const sent = await request('send_thread', { sessionId: r.parent, ...thread(r), message: text });
    // Steers keep their task. An idle thread starts a new delegation under the same handle.
    const next = { ...r, taskId: sent.taskId ?? r.taskId, updatedAt: now(), status: statusOf(sent) };
    save(next);
    return { to: info(next), delivery: sent.delivery, messageId: sent.messageId, background: true };
  }
  async function stop(id) {
    const r = records.get(id);
    const { status } = await request('cancel', task(r));
    if (records.get(id) === r) save({ ...r, status, updatedAt: now() });
    return { sessionId: id, title: r.title, stopped: status === 'cancel_requested' || status === 'cancelled', status, unread: [] };
  }
  return { has: id => records.has(id), target, create, snapshot, list, read, send, stop };
}
