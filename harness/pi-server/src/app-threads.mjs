import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { windowTurn } from './session-inspect.mjs';
import { LEAD_ACK } from '../../pi-runtime/features/session-link/message.mjs';
import { FOLLOW_PREVIEW_CHARS } from './companion-follow.mjs';

const RUBATO_DRIVER = 'rubato-pi';
const SESSION_CONTEXT_KIND = 'rubato-session';
const BUSY_RUNS = new Set(['preparing', 'queued', 'starting', 'running']);
const ABORTED_RUNS = new Set(['interrupted', 'cancelled']);
const LIVE_SESSIONS = new Set(['ready', 'running', 'starting']);

const threadStatus = (waiting, busy, provider) => waiting ? 'waiting' : busy ? 'running' : provider ? 'idle' : 'stored';

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);
export const textOf = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('\n') : '';

/** ACP can put progress, tools and the reply in one assistant message. */
export function finalTextOf(content, fallback = textOf(content)) {
  const lastTool = Array.isArray(content) ? content.findLastIndex((part) => part?.type === 'toolCall') : -1;
  const reply = lastTool >= 0 ? textOf(content.slice(lastTool + 1)) : '';
  return reply.trim() ? reply : fallback;
}

const ms = (value) => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
};
const parseJson = (raw) => {
  if (typeof raw !== 'string' || !raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
};
const withoutAppContext = (text) =>
  String(text ?? '').replace(/<t3_context\b[\s\S]*?<\/t3_context>/g, '').replace(/\[Image: [^\]]*\]/g, '').trim();

/**
 * Resolves the T3 V2 SQLite database holding non-Pi app threads (such as official `agy acp` threads).
 * `RUBATO_T3_STATE_DB=""` disables lookup so isolated unit tests never read the host machine's app DB.
 */
export function resolveAppStateDbPath({ env = process.env, home } = {}) {
  if (env?.RUBATO_T3_STATE_DB !== undefined) {
    const explicit = String(env.RUBATO_T3_STATE_DB).trim();
    if (!explicit) return null;
    const resolved = path.resolve(explicit);
    return existsSync(resolved) ? resolved : null;
  }
  const homeDir = home || env.HOME || homedir();
  const root = env.RUBATO_T3_HOME || env.T3CODE_HOME || env.RUBATO_GUI_T3_HOME || path.join(homeDir, '.rubato', 't3-home');
  const dirs = env.RUBATO_T3_STATE_DIR ? [env.RUBATO_T3_STATE_DIR] : [path.join(root, 'userdata'), path.join(root, 'dev'), root];
  for (const dir of dirs) {
    for (const name of ['statev2.sqlite', 'state.sqlite']) {
      const file = path.join(dir, name);
      if (existsSync(file)) return file;
    }
  }
  return null;
}

function sessionContextOf(payload) {
  const records = payload?.context?.records;
  if (!Array.isArray(records)) return null;
  for (const item of records) {
    if (item?.kind !== SESSION_CONTEXT_KIND) continue;
    const details = item.payload && typeof item.payload === 'object' ? item.payload : {};
    return {
      kind: typeof details.kind === 'string' ? details.kind : 'message',
      messageId: typeof details.messageId === 'string' ? details.messageId : null,
      from: details.from && typeof details.from === 'object' ? details.from : {},
    };
  }
  return null;
}

function isListedLineage(payload) {
  const lineage = payload?.lineage;
  if (!lineage || typeof lineage !== 'object') return true;
  return lineage.relationshipToParent !== 'subagent' && lineage.sideChat !== true;
}

function modelFromThreadPayload(payload, fallbackProvider) {
  const sel = payload?.modelSelection;
  if (sel && typeof sel === 'object') {
    const instance = typeof sel.instanceId === 'string' ? sel.instanceId.trim() : '';
    const model = typeof sel.model === 'string' ? sel.model.trim() : '';
    if (instance && model) return `${instance}/${model}`;
    if (model) return model;
  }
  return typeof fallbackProvider === 'string' && fallbackProvider ? fallbackProvider : null;
}

function summarizeToolItem(row) {
  const p = parseJson(row.payload_json) ?? {};
  const failed = row.status === 'failed';
  const at = ms(row.updated_at);
  switch (row.type) {
    case 'command_execution': {
      const command = typeof p.input === 'string' ? p.input : '';
      const output = typeof p.output === 'string' ? p.output : '';
      const exitFailed = p.outputIndicatesFailure === true || (typeof p.exitCode === 'number' && p.exitCode !== 0);
      return {
        entryId: row.turn_item_id,
        runId: row.run_id,
        ordinal: row.ordinal,
        name: 'bash',
        input: { command },
        text: [command, output].filter(Boolean).join('\n'),
        isError: failed || exitFailed,
        at,
      };
    }
    case 'dynamic_tool': {
      const name = typeof p.toolName === 'string' && p.toolName.trim() ? p.toolName.trim() : 'tool';
      const output = typeof p.output === 'string'
        ? p.output
        : p.output !== undefined && p.output !== null ? JSON.stringify(p.output) : '';
      return {
        entryId: row.turn_item_id,
        runId: row.run_id,
        ordinal: row.ordinal,
        name,
        input: p.input && typeof p.input === 'object' ? p.input : { input: p.input },
        text: output,
        isError: failed,
        at,
      };
    }
    case 'file_change': {
      const fileName = typeof p.fileName === 'string' ? p.fileName : '';
      const body = typeof p.diffStr === 'string' && p.diffStr
        ? p.diffStr
        : typeof p.newStr === 'string' ? p.newStr : fileName;
      return {
        entryId: row.turn_item_id,
        runId: row.run_id,
        ordinal: row.ordinal,
        name: 'edit',
        input: { fileName },
        text: body,
        isError: failed,
        at,
      };
    }
    case 'file_search':
      return {
        entryId: row.turn_item_id,
        runId: row.run_id,
        ordinal: row.ordinal,
        name: 'file_search',
        input: { pattern: p.pattern ?? '' },
        text: p.results ? JSON.stringify(p.results) : String(p.pattern ?? ''),
        isError: failed,
        at,
      };
    case 'web_search':
      return {
        entryId: row.turn_item_id,
        runId: row.run_id,
        ordinal: row.ordinal,
        name: 'web_search',
        input: { patterns: p.patterns ?? [] },
        text: p.results ? JSON.stringify(p.results) : '',
        isError: failed,
        at,
      };
    case 'subagent':
      return {
        entryId: row.turn_item_id,
        runId: row.run_id,
        ordinal: row.ordinal,
        name: 'subagent',
        input: { prompt: p.prompt ?? '' },
        text: typeof p.result === 'string' ? p.result : typeof p.progress === 'string' ? p.progress : '',
        isError: failed,
        at,
      };
    default:
      return null;
  }
}

export function createAppThreadStore({ dbPath, env = process.env, home } = {}) {
  const resolveDb = () => (dbPath !== undefined ? (dbPath && existsSync(dbPath) ? dbPath : null) : resolveAppStateDbPath({ env, home }));

  async function withDb(work) {
    const file = resolveDb();
    if (!file) return null;
    const { DatabaseSync } = await import('node:sqlite');
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      return work(db);
    } catch {
      return null;
    } finally {
      try { db?.close(); } catch {}
    }
  }

  function hasV2Tables(db) {
    const row = db.prepare(
      "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_projection_threads' LIMIT 1",
    ).get();
    return Boolean(row?.ok);
  }

  function findThreadRow(db, idOrNativeId) {
    if (!hasV2Tables(db) || typeof idOrNativeId !== 'string' || !idOrNativeId) return null;
    const sql = `
      SELECT
        t.thread_id,
        t.project_id,
        t.title,
        t.default_provider,
        t.provider_instance_id,
        t.active_provider_thread_id,
        t.created_at,
        t.updated_at,
        t.archived_at,
        t.payload_json,
        p.workspace_root AS project_cwd,
        pt.driver AS active_driver
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      LEFT JOIN orchestration_v2_projection_provider_threads pt
        ON pt.provider_thread_id = t.active_provider_thread_id
      WHERE t.deleted_at IS NULL
        AND t.thread_id NOT LIKE 'import:%'
        AND t.thread_id = ?
      LIMIT 1
    `;
    let row = db.prepare(sql).get(idOrNativeId) ?? null;
    if (!row) {
      const alias = db.prepare(`
        SELECT t.thread_id
        FROM orchestration_v2_projection_provider_threads pt
        JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
        WHERE t.deleted_at IS NULL
          AND pt.driver != ?
          AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') = ?
        ORDER BY pt.updated_at DESC
        LIMIT 1
      `).get(RUBATO_DRIVER, idOrNativeId);
      if (alias?.thread_id) row = db.prepare(sql).get(alias.thread_id) ?? null;
    }
    if (!row) return null;
    if (row.active_driver === RUBATO_DRIVER || row.default_provider === RUBATO_DRIVER) return null;
    if (!row.active_driver) {
      const piThread = db.prepare(`
        SELECT 1 AS ok FROM orchestration_v2_projection_provider_threads
        WHERE thread_id = ? AND driver = ? LIMIT 1
      `).get(row.thread_id, RUBATO_DRIVER);
      if (piThread?.ok) return null;
    }
    return row;
  }

  function threadCwd(row, payload) {
    const worktree = typeof payload.worktreePath === 'string' && payload.worktreePath.trim() ? payload.worktreePath.trim() : '';
    return worktree || (typeof row.project_cwd === 'string' ? row.project_cwd : '');
  }

  function buildThreadSummary(db, row) {
    const payload = parseJson(row.payload_json) ?? {};
    const cwd = threadCwd(row, payload);
    const runs = db.prepare(`
      SELECT run_id, ordinal, status, completed_at, payload_json
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ? AND status != 'rolled_back'
      ORDER BY ordinal DESC
    `).all(row.thread_id);
    const latestRun = runs[0] ?? null;
    const hasWaitingRun = runs.some((r) => r.status === 'waiting');
    const hasBusyRun = runs.some((r) => BUSY_RUNS.has(r.status));
    const pendingRows = db.prepare(`
      SELECT runtime_request_id
      FROM orchestration_v2_projection_runtime_requests
      WHERE thread_id = ? AND status = 'pending'
      ORDER BY created_at ASC
    `).all(row.thread_id);
    const pending = pendingRows.map((r) => String(r.runtime_request_id));
    const liveProvider = db.prepare(`
      SELECT 1 AS ok
      FROM orchestration_v2_projection_provider_sessions
      WHERE thread_id = ? AND status IN ('ready', 'running', 'starting')
      LIMIT 1
    `).get(row.thread_id);
    const msgCountRow = db.prepare(`
      SELECT COUNT(*) AS count
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ?
    `).get(row.thread_id);

    const status = threadStatus(pending.length || hasWaitingRun, hasBusyRun, liveProvider?.ok);

    return {
      sessionId: row.thread_id,
      title: row.title ?? '',
      cwd,
      status,
      live: status !== 'stored',
      archived: row.archived_at !== null && row.archived_at !== undefined,
      listed: isListedLineage(payload),
      updatedAt: ms(row.updated_at),
      createdAt: ms(row.created_at),
      messageCount: Number(msgCountRow?.count ?? 0),
      model: modelFromThreadPayload(payload, row.default_provider),
      pending,
      latestRun,
    };
  }

  function buildThreadTimeline(db, threadId, withTools = true) {
    const messageRows = db.prepare(`
      SELECT message_id, run_id, role, streaming, created_at, updated_at, payload_json
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(threadId);

    const itemRows = !withTools ? [] : db.prepare(`
      SELECT turn_item_id, run_id, ordinal, type, status, updated_at, payload_json
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ?
        AND type IN ('command_execution', 'dynamic_tool', 'file_change', 'file_search', 'web_search', 'subagent', 'error')
      ORDER BY ordinal ASC, turn_item_id ASC
    `).all(threadId);

    const runRows = !withTools ? [] : db.prepare(`
      SELECT run_id, ordinal, status, payload_json
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ? AND status != 'rolled_back'
      ORDER BY ordinal ASC
    `).all(threadId);
    const runsById = new Map(runRows.map((r) => [r.run_id, r]));

    const toolsByRun = new Map();
    const errorsByRun = new Map();
    for (const row of itemRows) {
      if (row.type === 'error') {
        const p = parseJson(row.payload_json) ?? {};
        const message = p?.failure?.message || p?.failure?.detail || p?.message || '';
        if (typeof message === 'string' && message.trim() && row.run_id) {
          errorsByRun.set(row.run_id, message.trim());
        }
        continue;
      }
      const tool = summarizeToolItem(row);
      if (!tool) continue;
      const key = row.run_id ?? '__unscoped__';
      const list = toolsByRun.get(key) ?? [];
      list.push(tool);
      toolsByRun.set(key, list);
    }

    // Group messages by run_id while preserving chronological order.
    const assistantCountByRun = new Map();
    const seenAssistantByRun = new Map();
    for (const row of messageRows) {
      if (row.role === 'assistant' && row.run_id) {
        assistantCountByRun.set(row.run_id, (assistantCountRun(assistantCountByRun, row.run_id)) + 1);
      }
    }
    function assistantCountRun(map, runId) { return map.get(runId) ?? 0; }

    const timeline = [];
    const emittedToolRuns = new Set();

    for (const row of messageRows) {
      const p = parseJson(row.payload_json) ?? {};
      const rawText = typeof p.text === 'string' ? p.text : textOf(p.content);
      const at = ms(row.created_at) ?? ms(row.updated_at);
      const run = row.run_id ? runsById.get(row.run_id) : undefined;

      if (row.role === 'user') {
        const sessionCtx = sessionContextOf(p);
        if (sessionCtx?.kind === 'wake') continue;
        timeline.push({
          entryId: row.message_id,
          runId: row.run_id ?? null,
          role: sessionCtx ? 'session-message' : 'user',
          text: rawText,
          searchableText: sessionCtx ? rawText : withoutAppContext(rawText),
          at,
          toolCalls: [],
          isFinal: false,
          ...(sessionCtx ? {
            sessionMessageId: sessionCtx.messageId,
            sessionMessageKind: sessionCtx.kind,
            from: sessionCtx.from,
          } : {}),
        });
        continue;
      }

      if (row.role === 'assistant') {
        const runId = row.run_id ?? null;
        const seenCount = runId ? (seenAssistantByRun.get(runId) ?? 0) + 1 : 1;
        if (runId) seenAssistantByRun.set(runId, seenCount);
        const totalForRun = runId ? (assistantCountByRun.get(runId) ?? 1) : 1;
        const isLastAssistantOfRun = seenCount === totalForRun;
        const runTools = runId && !emittedToolRuns.has(runId) ? (toolsByRun.get(runId) ?? []) : [];

        // Attach toolCalls onto the first assistant message of the run (or the last if only one),
        // and place tool output entries right before the final answer so turns read naturally.
        const attachToolsHere = runTools.length > 0 && (seenCount === 1 || isLastAssistantOfRun);
        if (attachToolsHere && totalForRun === 1) {
          // Single assistant message in run: emit assistant tool-call header only on itself, plus tool rows before or after?
          // Keep assistant entry carrying toolCalls and final text, and emit tool result entries right before it when tools=true.
          emittedToolRuns.add(runId);
          for (const tool of runTools) {
            timeline.push({
              entryId: tool.entryId,
              runId,
              role: 'tool',
              name: tool.name,
              text: tool.text,
              searchableText: `${tool.name} ${JSON.stringify(tool.input)}\n${tool.text}`,
              at: tool.at ?? at,
              toolCalls: [],
              isFinal: false,
              ...(tool.isError ? { isError: true } : {}),
            });
          }
        }

        const runSettled = !run || !BUSY_RUNS.has(run.status);
        const isFinal = Boolean(!row.streaming && isLastAssistantOfRun && runSettled);
        const stopReason = !isFinal ? undefined
          : run?.status === 'failed' ? 'error'
          : run && ABORTED_RUNS.has(run.status) ? 'aborted'
          : 'stop';
        const errorText = runId ? errorsByRun.get(runId) : undefined;

        timeline.push({
          entryId: row.message_id,
          runId,
          role: 'assistant',
          text: rawText,
          searchableText: rawText,
          at: ms(row.updated_at) ?? at,
          toolCalls: attachToolsHere ? runTools : [],
          // Some ACP replies carry inline calls without a separate turn-item row.
          inlineCalls: withTools && Array.isArray(p.content)
            ? p.content.filter(part => part?.type === 'toolCall').map(part => ({ name: part.name, input: part.arguments ?? part.input })) : [],
          isFinal,
          ...(isFinal && Array.isArray(p.content) && p.content.some((part) => part?.type === 'toolCall')
            ? { finalText: finalTextOf(p.content, rawText), hasInlineTool: true } : {}),
          ...(stopReason ? { stopReason } : {}),
          ...(errorText ? { error: errorText } : {}),
        });

        if (attachToolsHere && totalForRun > 1) {
          emittedToolRuns.add(runId);
          for (const tool of runTools) {
            timeline.push({
              entryId: tool.entryId,
              runId,
              role: 'tool',
              name: tool.name,
              text: tool.text,
              searchableText: `${tool.name} ${JSON.stringify(tool.input)}\n${tool.text}`,
              at: tool.at ?? at,
              toolCalls: [],
              isFinal: false,
              ...(tool.isError ? { isError: true } : {}),
            });
          }
        }
      }
    }

    // Runs that executed tools or failed before writing any assistant message still expose tool/error state.
    for (const run of runRows) {
      if (!emittedToolRuns.has(run.run_id) && toolsByRun.has(run.run_id)) {
        for (const tool of toolsByRun.get(run.run_id)) {
          timeline.push({
            entryId: tool.entryId,
            runId: run.run_id,
            role: 'tool',
            name: tool.name,
            text: tool.text,
            searchableText: `${tool.name} ${JSON.stringify(tool.input)}\n${tool.text}`,
            at: tool.at,
            toolCalls: [],
            isFinal: false,
            ...(tool.isError ? { isError: true } : {}),
          });
        }
      }
      if ((run.status === 'completed' || run.status === 'failed' || ABORTED_RUNS.has(run.status)) && !(assistantCountByRun.get(run.run_id) > 0)) {
        const errorText = run.status === 'completed'
          ? undefined
          : (errorsByRun.get(run.run_id) ?? (run.status === 'failed' ? 'Run failed.' : ''));
        timeline.push({
          entryId: `run-end:${run.run_id}`,
          runId: run.run_id,
          role: 'assistant',
          text: '',
          searchableText: errorText ?? '',
          at: null,
          toolCalls: [],
          isFinal: true,
          stopReason: run.status === 'completed' ? 'stop' : run.status === 'failed' ? 'error' : 'aborted',
          ...(errorText ? { error: errorText } : {}),
          syntheticTerminal: true,
        });
      }
    }

    return { timeline, toolsByRun };
  }

  function formatSummaryEntry(item, chars, { tools = false } = {}) {
    if (item.syntheticTerminal) return null;
    if (item.role === 'tool') {
      if (!tools) return null;
      return {
        entryId: item.entryId,
        role: 'tool',
        name: item.name ?? null,
        text: clip(item.text, chars),
        at: item.at,
        toolCalls: [],
        isFinal: false,
        ...(item.isError ? { isError: true } : {}),
      };
    }
    if (item.role === 'user' || item.role === 'session-message') {
      return {
        entryId: item.entryId,
        role: item.role,
        text: clip(item.text, chars),
        at: item.at,
        toolCalls: [],
        isFinal: false,
      };
    }
    if (item.role === 'assistant') {
      const toolCalls = tools
        ? item.toolCalls.map((t) => ({ name: t.name, input: clip(JSON.stringify(t.input ?? {}), chars) }))
        : item.toolCalls.map((t) => t.name);
      if (!item.text && !toolCalls.length) return null;
      return {
        entryId: item.entryId,
        role: 'assistant',
        text: clip(item.text, chars),
        at: item.at,
        toolCalls,
        isFinal: item.isFinal,
      };
    }
    return null;
  }

  return {
    available() {
      return resolveDb() !== null;
    },

    async resolveId(id) {
      return await withDb((db) => findThreadRow(db, id)?.thread_id ?? null);
    },

    async describe(id) {
      return await withDb((db) => {
        const row = findThreadRow(db, id);
        return row ? buildThreadSummary(db, row) : null;
      });
    },

    async cwds() {
      const found = await withDb((db) => {
        if (!hasV2Tables(db)) return [];
        const rows = db.prepare(`
          SELECT t.thread_id, t.default_provider, t.active_provider_thread_id, t.payload_json,
                 p.workspace_root AS project_cwd, pt.driver AS active_driver
          FROM orchestration_v2_projection_threads t
          LEFT JOIN projection_projects p ON p.project_id = t.project_id
          LEFT JOIN orchestration_v2_projection_provider_threads pt
            ON pt.provider_thread_id = t.active_provider_thread_id
          WHERE t.deleted_at IS NULL AND t.thread_id NOT LIKE 'import:%'
        `).all();
        const dirs = [];
        for (const row of rows) {
          if (row.active_driver === RUBATO_DRIVER || row.default_provider === RUBATO_DRIVER) continue;
          const payload = parseJson(row.payload_json) ?? {};
          const worktree = typeof payload.worktreePath === 'string' && payload.worktreePath.trim() ? payload.worktreePath.trim() : '';
          const cwd = worktree || (typeof row.project_cwd === 'string' ? row.project_cwd : '');
          if (cwd) dirs.push(cwd);
        }
        return dirs;
      });
      return found ?? [];
    },

    async list({ cwd, query } = {}) {
      let cwds = null;
      if (cwd !== undefined) {
        cwds = new Set([path.resolve(cwd), await realpath(cwd).catch(() => path.resolve(cwd))]);
      }
      const needle = query?.trim().toLowerCase();
      const listed = await withDb((db) => {
        if (!hasV2Tables(db)) return [];
        const rows = db.prepare(`
          SELECT
            t.thread_id,
            t.project_id,
            t.title,
            t.default_provider,
            t.provider_instance_id,
            t.active_provider_thread_id,
            t.created_at,
            t.updated_at,
            t.archived_at,
            t.payload_json,
            p.workspace_root AS project_cwd,
            pt.driver AS active_driver
          FROM orchestration_v2_projection_threads t
          LEFT JOIN projection_projects p ON p.project_id = t.project_id
          LEFT JOIN orchestration_v2_projection_provider_threads pt
            ON pt.provider_thread_id = t.active_provider_thread_id
          WHERE t.deleted_at IS NULL
            AND t.archived_at IS NULL
            AND t.thread_id NOT LIKE 'import:%'
          ORDER BY t.updated_at DESC
        `).all();
        // A directory row needs live status and a count, not every previous turn's payload.
        // Reuse the statements and run them only for visible rows that match the requested folder/name.
        const priorPi = db.prepare(`
          SELECT 1 AS ok FROM orchestration_v2_projection_provider_threads
          WHERE thread_id = ? AND driver = ? LIMIT 1
        `);
        const facts = db.prepare(`
          SELECT
            EXISTS(SELECT 1 FROM orchestration_v2_projection_runtime_requests
              WHERE thread_id = $id AND status = 'pending') AS pending,
            EXISTS(SELECT 1 FROM orchestration_v2_projection_runs
              WHERE thread_id = $id AND status = 'waiting') AS waiting,
            EXISTS(SELECT 1 FROM orchestration_v2_projection_runs
              WHERE thread_id = $id AND status IN (${[...BUSY_RUNS].map(s => `'${s}'`).join(',')})) AS busy,
            EXISTS(SELECT 1 FROM orchestration_v2_projection_provider_sessions
              WHERE thread_id = $id AND status IN (${[...LIVE_SESSIONS].map(s => `'${s}'`).join(',')})) AS provider,
            (SELECT COUNT(*) FROM orchestration_v2_projection_messages WHERE thread_id = $id) AS messageCount
        `);
        const items = [];
        for (const row of rows) {
          if (row.active_driver === RUBATO_DRIVER || row.default_provider === RUBATO_DRIVER) continue;
          const payload = parseJson(row.payload_json) ?? {};
          const cwd = threadCwd(row, payload);
          if (!isListedLineage(payload) || (cwds && !cwds.has(cwd))) continue;
          if (needle && ![row.title, cwd, row.thread_id].some(v => String(v ?? '').toLowerCase().includes(needle))) continue;
          if (!row.active_driver && priorPi.get(row.thread_id, RUBATO_DRIVER)) continue;
          const state = facts.get({ id: row.thread_id });
          const status = threadStatus(state.pending || state.waiting, state.busy, state.provider);
          items.push({
            sessionId: row.thread_id,
            title: row.title ?? '',
            cwd,
            status,
            live: status !== 'stored',
            updatedAt: ms(row.updated_at),
            messageCount: state.messageCount,
            cache: { state: 'unknown' },
            contextTokens: null,
          });
        }
        return items;
      });
      return listed ?? [];
    },

    async read(id, { count, chars, tools = false, entryId, beforeEntryId, offsetChars = 0 } = {}) {
      return await withDb((db) => {
        const row = findThreadRow(db, id);
        if (!row) return null;
        const summary = buildThreadSummary(db, row);
        const { timeline } = buildThreadTimeline(db, row.thread_id);

        if (entryId !== undefined) {
          const targetIdx = timeline.findIndex((item) => item.entryId === entryId && !item.syntheticTerminal);
          if (targetIdx < 0) {
            const err = new Error(`No entry ${entryId} in ${summary.sessionId}; pass an entryId that session_read or session_search returned for it`);
            err.code = 'invalid';
            throw err;
          }
          const targetRunId = timeline[targetIdx].runId;
          let turnSlice;
          let relTarget;
          if (targetRunId) {
            turnSlice = timeline.filter((item) => item.runId === targetRunId);
            relTarget = turnSlice.findIndex((item) => item.entryId === entryId);
          } else {
            let start = targetIdx;
            while (start > 0 && timeline[start].role !== 'user' && timeline[start].role !== 'session-message') start--;
            let end = targetIdx + 1;
            while (end < timeline.length && timeline[end].role !== 'user' && timeline[end].role !== 'session-message') end++;
            turnSlice = timeline.slice(start, end);
            relTarget = targetIdx - start;
          }
          const pairs = turnSlice
            .map((entry, index) => {
              const isTarget = entry.entryId === entryId;
              if (isTarget) {
                const raw = entry.text ?? '';
                const codepoints = Array.from(raw);
                const sliced = codepoints.slice(offsetChars, offsetChars + chars).join('');
                const hasMore = offsetChars + chars < codepoints.length;
                const base = formatSummaryEntry(entry, chars, { tools: tools || entry.role === 'tool' }) ?? {
                  entryId: entry.entryId, role: entry.role, text: '', at: entry.at, toolCalls: [], isFinal: Boolean(entry.isFinal),
                };
                return {
                  index,
                  summary: {
                    ...base,
                    text: hasMore ? `${sliced}…` : sliced,
                    ...(offsetChars > 0 || hasMore ? { offsetChars, totalChars: codepoints.length } : {}),
                    ...(hasMore ? { nextOffsetChars: offsetChars + chars } : {}),
                  },
                };
              }
              return { index, summary: formatSummaryEntry(entry, chars, { tools }) };
            })
            .filter((pair) => pair.summary);
          const pairTarget = Math.max(0, pairs.findLastIndex((pair) => pair.index <= relTarget));
          const targetSummary = pairs[pairTarget]?.summary;
          const windowed = windowTurn(pairs.map((pair) => pair.summary), pairTarget, count);
          return {
            summary,
            model: summary.model,
            messages: windowed.messages,
            around: entryId,
            ...(targetSummary?.nextOffsetChars !== undefined ? { nextOffsetChars: targetSummary.nextOffsetChars } : {}),
            truncated: windowed.truncated,
          };
        }

        if (beforeEntryId !== undefined) {
          const cursorIdx = timeline.findIndex((item) => item.entryId === beforeEntryId && !item.syntheticTerminal);
          if (cursorIdx < 0) {
            const err = new Error(`No entry ${beforeEntryId} in ${summary.sessionId}; pass an entryId that session_read or session_search returned for it`);
            err.code = 'invalid';
            throw err;
          }
          const formatted = timeline.slice(0, cursorIdx).map((entry) => formatSummaryEntry(entry, chars, { tools })).filter(Boolean);
          return {
            summary,
            model: summary.model,
            messages: formatted.slice(-count),
            before: beforeEntryId,
            truncated: formatted.length > count,
          };
        }

        const formatted = timeline.map((entry) => formatSummaryEntry(entry, chars, { tools })).filter(Boolean);
        return {
          summary,
          model: summary.model,
          messages: formatted.slice(-count),
          truncated: formatted.length > count,
        };
      });
    },

    async progress(id, { following = false, charsDefault = 1200, followPreviewChars = FOLLOW_PREVIEW_CHARS, textCharsLimit = 8000 } = {}) {
      return await withDb((db) => {
        const row = findThreadRow(db, id);
        if (!row) return null;
        const summary = buildThreadSummary(db, row);
        const { timeline } = buildThreadTimeline(db, row.thread_id);
        const previewChars = following ? followPreviewChars : charsDefault;
        const finalEntry = timeline.findLast((item) => item.role === 'assistant' && item.isFinal);
        const finalText = finalEntry?.finalText ?? finalEntry?.text ?? '';
        const latest = timeline.findLast((item) => item.role === 'assistant' && !item.syntheticTerminal && item.text);
        const latestToolEntry = timeline.findLast((item) => item.role === 'tool' || (item.role === 'assistant' && item.toolCalls.length > 0));
        const latestTool = latestToolEntry?.role === 'tool'
          ? { entryId: latestToolEntry.entryId, name: latestToolEntry.name }
          : latestToolEntry?.toolCalls?.length
            ? { entryId: latestToolEntry.entryId, name: latestToolEntry.toolCalls.at(-1).name }
            : undefined;

        let handoffAck = false;
        let repeatOf;
        if (following && finalEntry && finalEntry.stopReason === 'stop') {
          const finalIdx = timeline.indexOf(finalEntry);
          const before = timeline.slice(0, finalIdx);
          const boundary = before.findLastIndex((e) => e.isFinal || e.role === 'user' || e.role === 'session-message');
          const steps = before.slice(boundary + 1);
          const input = before[boundary];
          if (finalText.length && finalText.length <= textCharsLimit) {
            repeatOf = { text: finalText, steps: [
              ...steps.filter((e) => e.role === 'assistant').map((e) => e.entryId),
              ...(finalEntry.hasInlineTool ? [finalEntry.entryId] : []),
            ] };
          }
          handoffAck = finalText === LEAD_ACK
            && input?.role === 'session-message'
            && ['message', 'create'].includes(input.sessionMessageKind)
            && steps.length === 0 && !finalEntry.hasInlineTool && !finalEntry.toolCalls.length;
        }

        return {
          status: summary.status,
          pending: summary.pending,
          leaf: timeline.at(-1)?.entryId ?? null,
          ...(following && repeatOf ? { repeatOf } : {}),
          ...(following ? { handoffAck } : {}),
          final: finalEntry ? {
            entryId: finalEntry.entryId,
            text: clip(finalText, previewChars),
            ...(following && finalText.length > previewChars ? { fullText: finalText } : {}),
            ...(following && finalEntry.stopReason === 'error' && finalEntry.error
              ? { error: clip(finalEntry.error, charsDefault) } : {}),
            ...(finalEntry.stopReason === 'aborted' || finalEntry.stopReason === 'error'
              ? { stopReason: finalEntry.stopReason } : {}),
          } : undefined,
          latestAssistant: latest ? { entryId: latest.entryId, text: clip(latest.text, previewChars) } : undefined,
          ...(latestTool ? { latestTool } : {}),
        };
      });
    },

    async handoffOrder(id, messageId, finalId) {
      return await withDb((db) => {
        const row = findThreadRow(db, id);
        if (!row) return 'after';
        const { timeline } = buildThreadTimeline(db, row.thread_id);
        const msgIdx = timeline.findIndex((item) => item.sessionMessageId === messageId || item.entryId === messageId);
        const finalIdx = timeline.findIndex((item) => item.entryId === finalId);
        return msgIdx >= 0 && finalIdx >= 0 && msgIdx < finalIdx ? 'before' : 'after';
      }) ?? 'after';
    },

    resolveDb,

    // Search includes archives. Unlike list(), the warm path needs neither run state nor
    // message bodies. The final message row also catches appends before the thread clock ticks.
    async indexThreads(visit, tools, sessionId) {
      const file = resolveDb();
      if (!file) return;
      const { DatabaseSync } = await import('node:sqlite');
      let db, rows;
      try {
        db = new DatabaseSync(file, { readOnly: true });
        db.exec('PRAGMA busy_timeout = 3000');
        if (!hasV2Tables(db)) { db.close(); return; }
        rows = db.prepare(`
          SELECT t.thread_id, t.title, t.updated_at, t.payload_json, p.workspace_root,
            (SELECT MAX(rowid) FROM orchestration_v2_projection_messages WHERE thread_id=t.thread_id) AS last_message
          FROM orchestration_v2_projection_threads t
          LEFT JOIN projection_projects p ON p.project_id = t.project_id
          LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id=t.active_provider_thread_id
          WHERE t.deleted_at IS NULL AND t.thread_id NOT LIKE 'import:%'
            AND t.default_provider IS NOT ? AND pt.driver IS NOT ?
            AND (pt.driver IS NOT NULL OR NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_provider_threads prior
              WHERE prior.thread_id=t.thread_id AND prior.driver=?))
            ${sessionId === undefined ? '' : 'AND t.thread_id=?'}
        `).all(RUBATO_DRIVER, RUBATO_DRIVER, RUBATO_DRIVER, ...(sessionId === undefined ? [] : [sessionId]));
      } catch {
        try { db?.close(); } catch {}
        return; // Optional app store unavailable. Do not serve its stale hits.
      }
      // Only isolate errors from the app store. A failure writing the local
      // search index in visit() must still roll back the refresh transaction.
      try {
        for (const row of rows) {
          const payload = parseJson(row.payload_json);
          const cwd = (typeof payload?.worktreePath === 'string' && payload.worktreePath.trim()) || row.workspace_root || null;
          const id = row.thread_id;
          visit({ key: `app:${id}`, id, cwd, title: row.title, listed: isListedLineage(payload),
            updatedAt: ms(row.updated_at), stamp: [file, row.updated_at, row.last_message] }, () => {
            try {
              const { timeline } = buildThreadTimeline(db, id, tools);
              return timeline.filter(item => !item.syntheticTerminal).map(item => ({
                entryId: item.entryId, role: item.role, at: item.at, name: item.name,
                text: item.role === 'tool' ? '' : item.searchableText,
                calls: item.role === 'tool' ? item.searchableText : [...item.toolCalls, ...(item.inlineCalls ?? [])]
                  .map(t => `${t.name} ${JSON.stringify(t.input)}`).join(' '),
              }));
            } catch { return null; }
          });
        }
      } finally { db.close(); }
    },
  };
}
