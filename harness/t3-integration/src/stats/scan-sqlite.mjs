// Reads Antigravity (AGY ACP) session metrics from T3's statev2.sqlite in read-only mode
// and returns summaries in the exact same shape as scan.mjs (createSessionSummarizer),
// keyed by `acp:<thread_id>` so they never collide with Pi JSONL session files.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SUMMARY_VERSION, dayKey, isTypedUserText } from './scan.mjs';

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function parseJson(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function extractEffort(modelSelection) {
  const options = modelSelection?.options;
  if (!Array.isArray(options)) return null;
  for (const opt of options) {
    if (!opt || typeof opt !== 'object') continue;
    if (opt.id === 'thought_level' || opt.id === 'effort' || opt.id === 'reasoningEffort') {
      if (typeof opt.value === 'string' && opt.value) return opt.value;
    }
  }
  return null;
}

function extractModel(modelSelection) {
  const model = modelSelection?.model;
  return typeof model === 'string' && model.trim() ? model.trim() : null;
}

/**
 * @param {string | null | undefined} dbPath  Path to T3's statev2.sqlite
 * @returns {Record<string, object>}          Map of `acp:<threadId>` -> session summary
 */
export function scanAntigravitySessions(dbPath) {
  if (!dbPath || !existsSync(dbPath)) return {};
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return {};
  }
  try {
    const hasTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_projection_provider_sessions'")
      .get();
    if (!hasTable) return {};

    const threads = db.prepare(`
      SELECT
        t.thread_id,
        t.title,
        t.created_at,
        t.updated_at,
        t.payload_json,
        p.workspace_root
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.deleted_at IS NULL
        AND t.thread_id IN (
          SELECT DISTINCT thread_id
          FROM orchestration_v2_projection_provider_sessions
          WHERE driver = 'antigravity' AND thread_id IS NOT NULL
        )
    `).all();

    if (threads.length === 0) return {};

    const runsStmt = db.prepare(`
      SELECT payload_json
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ?
    `);
    const turnsStmt = db.prepare(`
      SELECT node_id, status, started_at, completed_at, payload_json
      FROM orchestration_v2_projection_provider_turns
      WHERE thread_id = ?
      ORDER BY ordinal ASC
    `);
    const msgsStmt = db.prepare(`
      SELECT created_at, payload_json
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'user'
      ORDER BY created_at ASC
    `);

    const out = {};

    for (const thread of threads) {
      const tp = parseJson(thread.payload_json) ?? {};
      const cwd = (typeof tp.worktreePath === 'string' && tp.worktreePath) || thread.workspace_root || null;
      const threadModel = extractModel(tp.modelSelection);
      const threadLevel = extractEffort(tp.modelSelection);
      const createdMs = Date.parse(thread.created_at ?? '');
      const updatedMs = Date.parse(thread.updated_at ?? '');

      const summary = {
        v: SUMMARY_VERSION,
        cwd,
        title: typeof thread.title === 'string' && thread.title.trim() ? thread.title.trim() : null,
        start: Number.isFinite(createdMs) ? createdMs : null,
        end: Number.isFinite(updatedMs) ? updatedMs : (Number.isFinite(createdMs) ? createdMs : null),
        turns: [],
        levels: [],
        usage: {},
        agents: [],
        teams: [],
        minds: {},
        costs: {},
        outages: {},
        runs: {},
        firstText: null,
        work: [],
      };

      const touch = (ms) => {
        if (!Number.isFinite(ms)) return;
        if (summary.start === null || ms < summary.start) summary.start = ms;
        if (summary.end === null || ms > summary.end) summary.end = ms;
      };

      // Map rootNodeId and runId -> { model, level } from runs
      const byNodeId = new Map();
      const byRunId = new Map();
      for (const r of runsStmt.all(thread.thread_id)) {
        const rp = parseJson(r.payload_json);
        if (!rp) continue;
        const info = {
          model: extractModel(rp.modelSelection) ?? threadModel ?? 'unknown',
          level: extractEffort(rp.modelSelection) ?? threadLevel,
        };
        if (typeof rp.rootNodeId === 'string') byNodeId.set(rp.rootNodeId, info);
        if (typeof rp.id === 'string') byRunId.set(rp.id, info);
      }

      // Typed user messages -> turns & thinking levels
      for (const m of msgsStmt.all(thread.thread_id)) {
        const mp = parseJson(m.payload_json);
        if (!mp) continue;
        if (mp.createdBy && mp.createdBy !== 'user') continue;
        const text = typeof mp.text === 'string' ? mp.text : '';
        if (!isTypedUserText(text)) continue;
        const at = Date.parse(m.created_at ?? mp.createdAt ?? '');
        if (!Number.isFinite(at)) continue;
        touch(at);
        summary.turns.push(at);
        const runInfo = (typeof mp.runId === 'string' && byRunId.get(mp.runId))
          || (typeof mp.nodeId === 'string' && byNodeId.get(mp.nodeId))
          || null;
        summary.levels.push(runInfo?.level ?? threadLevel);
        summary.firstText ??= text.trim().slice(0, 200);
      }

      // Provider turns -> model usage & work intervals
      for (const pt of turnsStmt.all(thread.thread_id)) {
        const pp = parseJson(pt.payload_json) ?? {};
        const startMs = Date.parse(pt.started_at ?? pp.startedAt ?? '');
        const endMs = Date.parse(pt.completed_at ?? pp.completedAt ?? '');
        const at = Number.isFinite(endMs) ? endMs : startMs;
        touch(startMs);
        touch(endMs);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
          summary.work.push([startMs, endMs]);
        }
        const usage = pp.turnTokenUsage;
        if (usage && Number.isFinite(at)) {
          const runInfo = (typeof pt.node_id === 'string' && byNodeId.get(pt.node_id)) || null;
          const model = runInfo?.model ?? threadModel ?? 'unknown';
          const cacheRead = num(usage.cachedInputTokens);
          const cacheWrite = num(usage.cacheCreationTokens);
          const rawInput = num(usage.inputTokens);
          const input = Math.max(0, rawInput - cacheRead);
          const output = num(usage.outputTokens);
          if (input > 0 || cacheRead > 0 || cacheWrite > 0 || output > 0) {
            const key = `${dayKey(at)}|${model}`;
            const row = (summary.usage[key] ??= [0, 0, 0, 0, 0]);
            row[0] += 1;
            row[1] += input;
            row[2] += cacheRead;
            row[3] += cacheWrite;
            row[4] += output;
          }
        }
      }

      if (summary.start !== null && (summary.turns.length > 0 || Object.keys(summary.usage).length > 0)) {
        out[`acp:${thread.thread_id}`] = summary;
      }
    }

    return out;
  } catch {
    return {};
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}
