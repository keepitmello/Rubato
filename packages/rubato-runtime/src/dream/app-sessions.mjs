// Only the Antigravity part of a T3 thread lives exclusively in SQLite. The current driver
// says nothing about earlier runs; reading Pi's mirrored bubbles would count its journal twice.
import { DatabaseSync } from 'node:sqlite';
import { resolveAppStateDbPath, finalTextOf } from '../../../../harness/pi-server/src/app-threads.mjs';
import { humanText } from '../../../../harness/companion/dream/journal.mjs';

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function appInput(row, data) {
  if (!data || (data.createdBy && data.createdBy !== 'user') || data.scheduledTaskId || data.idleCompaction ||
      data.workflowScript || data.notification || data.delegatedCompletion || data.senderThreadId || data.linkedSender ||
      row.message_id.startsWith('scheduled-task-message:') ||
      data.context?.records?.some?.(item => item?.kind === 'rubato-session')) return;
  return humanText({ type: 'message', message: { ...data, role: 'user', content: data.text ?? data.content } });
}

function runRows(messages, run, since) {
  const opener = parse(run.payload_json)?.userMessageId ?? null;
  const rows = messages.all(run.thread_id, run.run_id, opener);
  if (rows.some(row => row.streaming)) return [];
  let through = Date.parse(run.completed_at) || 0;
  const inputs = [];
  let answer;
  for (const row of rows) {
    const data = parse(row.payload_json);
    const at = Date.parse(row.created_at);
    if (!Number.isFinite(at)) return [];
    through = Math.max(through, Date.parse(row.updated_at) || at);
    if (row.role === 'user') {
      const text = appInput(row, data);
      if (text) inputs.push({ role: 'user', text, at });
      else if (!opener || row.message_id === opener) return [];
    } else if (row.role === 'assistant') {
      const text = finalTextOf(data?.content, data?.text ?? undefined);
      if (typeof text === 'string' && text.trim()) answer = { role: 'assistant', text: text.trim(), at };
    }
  }
  if (!inputs.length || through <= since) return [];
  if (answer) inputs.push(answer);
  return inputs.map(row => ({ ...row, through }));
}

export function* appSessions(env, sinceFor) {
  const path = resolveAppStateDbPath({ env, home: env.HOME || env.USERPROFILE });
  if (!path) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN'); // one consistent projection snapshot; no repair or checkpoint
    const table = name => !!db.prepare('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=?').get(name);
    if (!table('orchestration_v2_projection_threads')) return;
    const columns = name => new Set(db.prepare(`PRAGMA table_info(orchestration_v2_projection_${name})`).all().map(c => c.name));
    const runs = columns('runs');
    const providers = columns('provider_threads');
    // Current projections use an instance id (not a driver) in runs.provider. Older ones
    // without a provider-thread link can still be classified by instance or an unambiguous driver.
    const byThread = runs.has('provider_thread_id') ? `
      (SELECT pt.driver FROM orchestration_v2_projection_provider_threads pt
       WHERE pt.thread_id=r.thread_id AND pt.provider_thread_id=r.provider_thread_id),` : '';
    const byInstance = runs.has('provider_instance_id') && providers.has('provider_instance_id') ? `
      (SELECT pt.driver FROM orchestration_v2_projection_provider_threads pt
       WHERE pt.thread_id=r.thread_id AND pt.provider_instance_id=r.provider_instance_id LIMIT 1),` : '';
    const explicit = runs.has('provider') ? `CASE WHEN r.provider IN ('rubato-pi','antigravity') THEN r.provider END,` : '';
    const notRoom = table('rubato_companion_rooms')
      ? 'AND NOT EXISTS (SELECT 1 FROM rubato_companion_rooms c WHERE c.thread_id=t.thread_id)' : '';
    const liveProject = db.prepare('PRAGMA table_info(projection_projects)').all().some(c => c.name === 'deleted_at')
      ? 'AND p.deleted_at IS NULL' : '';
    const threads = db.prepare(`
      SELECT t.thread_id, t.created_at, t.title, t.payload_json, p.workspace_root
      FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id=t.project_id
      WHERE t.deleted_at IS NULL ${liveProject} AND t.thread_id NOT LIKE 'import:%' ${notRoom}
        AND EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_threads pt
                    WHERE pt.thread_id=t.thread_id AND pt.driver='antigravity')`).all();
    const completed = db.prepare(`
      SELECT r.thread_id, r.run_id, r.completed_at, r.payload_json
      FROM orchestration_v2_projection_runs r
      WHERE r.thread_id=? AND r.status='completed'
        AND coalesce(${byThread} ${byInstance} ${explicit}
          (SELECT CASE WHEN count(DISTINCT driver)=1 THEN min(driver) END
           FROM orchestration_v2_projection_provider_threads WHERE thread_id=r.thread_id), '')='antigravity'
        AND (r.completed_at IS NULL OR julianday(r.completed_at)>julianday(?) OR r.run_id IN (
          SELECT m.run_id FROM orchestration_v2_projection_messages m WHERE m.thread_id=?
          AND julianday(m.updated_at)>julianday(?))) ORDER BY r.ordinal`);
    const messages = db.prepare(`
      SELECT message_id, role, streaming, created_at, updated_at, payload_json
      FROM orchestration_v2_projection_messages
      WHERE thread_id=? AND (run_id=? OR message_id=?) ORDER BY created_at, rowid`);
    for (const thread of threads) {
      const data = parse(thread.payload_json);
      if (!data || data.lineage?.relationshipToParent === 'subagent' || data.lineage?.sideChat || data.companionId) continue;
      const cwd = (typeof data.worktreePath === 'string' && data.worktreePath.trim()) || thread.workspace_root;
      if (!cwd) continue;
      const header = { id: `acp:${thread.thread_id}`, cwd, startedAt: thread.created_at };
      const since = sinceFor(header, thread.thread_id);
      if (since === undefined) continue;
      const iso = new Date(since).toISOString();
      const rows = completed.all(thread.thread_id, iso, thread.thread_id, iso).flatMap(run => runRows(messages, run, since));
      if (rows.length) yield { path, header, rows, name: thread.title };
    }
  } finally {
    // Bun can defer close while prepared statements survive. Release the reader lock now.
    try { db.exec('ROLLBACK'); } finally { db.close(); }
  }
}
