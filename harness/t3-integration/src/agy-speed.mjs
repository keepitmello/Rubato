import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { SPEED_INDEX_EPOCH, SPEED_INDEX_SCHEMA_VERSION } from '../../rubato-pi/src/speed-index.mjs';

const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/;
const TERMINAL_TOOL_STATUS = new Set(['completed', 'failed', 'cancelled']);
const SESSION_OPEN_METHODS = new Set(['session/new', 'session/load', 'session/resume', 'session/fork']);
const MIN_SEGMENT_MS = 100;

export function parseAgyModelEffort(rawModelId, explicitEffort) {
  if (typeof rawModelId !== 'string' || !rawModelId.trim()) {
    return { model: undefined, effort: explicitEffort || 'unknown' };
  }
  const trimmed = rawModelId.trim();
  const match = trimmed.match(EFFORT_SUFFIX_RE);
  if (match) {
    return {
      model: trimmed.slice(0, -match[0].length),
      effort: explicitEffort || match[1],
    };
  }
  return { model: trimmed, effort: explicitEffort || 'unknown' };
}

function applyConfigOptions(state, options) {
  if (!Array.isArray(options)) return;
  let modelVal;
  let effortVal;
  for (const opt of options) {
    if (!opt || typeof opt !== 'object') continue;
    const id = opt.id ?? opt.configId;
    const category = opt.category;
    const val = opt.currentValue ?? opt.value;
    if (typeof val !== 'string' || !val.trim()) continue;
    if (id === 'model') modelVal = val.trim();
    else if (id === 'reasoning_effort' || id === 'effort' || id === 'thought_level' || category === 'thought_level') {
      effortVal = val.trim();
    }
  }
  if (modelVal) {
    const parsed = parseAgyModelEffort(modelVal, effortVal);
    state.model = parsed.model;
    state.effort = parsed.effort;
  } else if (effortVal) {
    state.effort = effortVal;
  }
}

export function defaultAgySpeedStateDir(env = process.env, home = homedir()) {
  if (typeof env.RUBATO_AGY_SPEED_DIR === 'string' && env.RUBATO_AGY_SPEED_DIR.trim()) {
    return env.RUBATO_AGY_SPEED_DIR.trim();
  }
  const t3Home = typeof env.T3CODE_HOME === 'string' && env.T3CODE_HOME.trim()
    ? env.T3CODE_HOME.trim()
    : path.join(home, '.rubato', 't3-home');
  return path.join(t3Home, 'userdata', 'rubato-session-state');
}

function safeThreadFile(stateDir, threadId) {
  if (!stateDir || typeof threadId !== 'string' || !threadId.trim()) return undefined;
  const safe = threadId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(stateDir, `agy-speed-${safe}.json`);
}

function writeAgyThreadSpeed(stateDir, threadId, speedIndex, nowMs) {
  const file = safeThreadFile(stateDir, threadId);
  if (!file) return;
  try {
    mkdirSync(stateDir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify({ speedIndex, updatedAt: nowMs }));
    renameSync(tmp, file);
  } catch {}
}

export function readAgyThreadSpeed(stateDir, threadId) {
  const file = safeThreadFile(stateDir, threadId);
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return Number.isInteger(parsed?.speedIndex) ? parsed.speedIndex : null;
  } catch {
    return null;
  }
}

/**
 * Approximate Speed Index tracker for official `agy acp` sessions.
 * Measures per-LLM-segment duration (excluding tool execution time), skips the
 * cold-cache first turn, and records samples under provider `agy-acp` so agy
 * sessions compare against their own baseline.
 */
export function createAgySpeedTracker({ store, stateDir, now = Date.now } = {}) {
  const sessions = new Map();
  const pendingOpens = new Map();
  const pendingPrompts = new Map();

  const sessionOf = (sessionId) => {
    let s = sessions.get(sessionId);
    if (!s) {
      s = {
        model: undefined,
        effort: 'unknown',
        threadId: undefined,
        turnIndex: 0,
        latestUsedTokens: 0,
        activeTurn: null,
        lastSpeedIndex: null,
      };
      sessions.set(sessionId, s);
    }
    return s;
  };

  return {
    fromClient(wire) {
      if (!wire || typeof wire !== 'object' || typeof wire.method !== 'string') return;
      const { method, id, params } = wire;
      if (SESSION_OPEN_METHODS.has(method) && id !== undefined) {
        pendingOpens.set(id, { method, sessionId: typeof params?.sessionId === 'string' ? params.sessionId : undefined });
        return;
      }
      const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : undefined;
      if (!sessionId) return;
      const s = sessionOf(sessionId);
      if (method === 'session/set_model' && typeof params?.modelId === 'string') {
        const parsed = parseAgyModelEffort(params.modelId);
        s.model = parsed.model;
        if (parsed.effort !== 'unknown') s.effort = parsed.effort;
      } else if (method === 'session/set_config_option') {
        applyConfigOptions(s, [{ id: params?.configId, value: params?.value }]);
      } else if (method === 'session/prompt') {
        const threadId = params?._meta?.rubato?.backgroundOrigin?.threadId;
        if (typeof threadId === 'string' && threadId.trim()) s.threadId = threadId.trim();
        s.turnIndex += 1;
        s.activeTurn = {
          turnIndex: s.turnIndex,
          segmentStart: now(),
          durations: [],
          segmentChars: 0,
          inFlightTools: new Set(),
          aborted: false,
        };
        if (id !== undefined) pendingPrompts.set(id, sessionId);
      } else if (method === 'session/cancel') {
        if (s.activeTurn) {
          s.activeTurn.aborted = true;
          s.activeTurn.segmentStart = null;
        }
      }
    },

    fromAgent(wire) {
      if (!wire || typeof wire !== 'object') return null;

      if (!wire.method && wire.id !== undefined && pendingOpens.has(wire.id)) {
        const open = pendingOpens.get(wire.id);
        pendingOpens.delete(wire.id);
        const result = wire.result;
        const sessionId = typeof result?.sessionId === 'string' ? result.sessionId : open.sessionId;
        if (sessionId && result && typeof result === 'object') {
          const s = sessionOf(sessionId);
          const currentModelId = result.models?.currentModelId;
          if (typeof currentModelId === 'string' && currentModelId.trim()) {
            const parsed = parseAgyModelEffort(currentModelId);
            s.model = parsed.model;
            s.effort = parsed.effort;
          }
          applyConfigOptions(s, result.configOptions);
        }
        return null;
      }

      if (wire.method === 'session/update' && typeof wire.params?.sessionId === 'string') {
        const s = sessionOf(wire.params.sessionId);
        const update = wire.params.update;
        if (!update || typeof update !== 'object') return null;
        if (update.sessionUpdate === 'config_option_update') {
          applyConfigOptions(s, update.configOptions);
        } else if (update.sessionUpdate === 'usage_update' && Number.isFinite(update.used) && update.used > 0) {
          s.latestUsedTokens = Math.trunc(update.used);
        } else if (
          (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk')
          && s.activeTurn && !s.activeTurn.aborted
          && typeof update.content?.text === 'string'
        ) {
          s.activeTurn.segmentChars += update.content.text.length;
        } else if (update.sessionUpdate === 'tool_call' && s.activeTurn && !s.activeTurn.aborted) {
          if (s.activeTurn.segmentStart !== null) {
            const elapsed = now() - s.activeTurn.segmentStart;
            if (elapsed >= MIN_SEGMENT_MS) {
              s.activeTurn.durations.push({
                durationMs: elapsed,
                outputTokens: Math.max(1, Math.ceil(s.activeTurn.segmentChars / 4)),
              });
            }
            s.activeTurn.segmentChars = 0;
            s.activeTurn.segmentStart = null;
          }
          const callId = update.toolCallId ?? update.id;
          if (typeof callId === 'string' && callId) s.activeTurn.inFlightTools.add(callId);
        } else if (update.sessionUpdate === 'tool_call_update' && s.activeTurn && !s.activeTurn.aborted) {
          const callId = update.toolCallId ?? update.id;
          if (typeof callId === 'string' && TERMINAL_TOOL_STATUS.has(update.status)) {
            s.activeTurn.inFlightTools.delete(callId);
            if (s.activeTurn.inFlightTools.size === 0 && s.activeTurn.segmentStart === null) {
              s.activeTurn.segmentStart = now();
            }
          }
        }
        return null;
      }

      if (!wire.method && wire.id !== undefined && pendingPrompts.has(wire.id)) {
        const sessionId = pendingPrompts.get(wire.id);
        pendingPrompts.delete(wire.id);
        const s = sessions.get(sessionId);
        const turn = s?.activeTurn;
        if (!s || !turn) return null;
        s.activeTurn = null;
        const endedAt = now();
        if (turn.segmentStart !== null && !turn.aborted && !wire.error) {
          const elapsed = endedAt - turn.segmentStart;
          if (elapsed >= MIN_SEGMENT_MS) {
            turn.durations.push({
              durationMs: elapsed,
              outputTokens: Math.max(1, Math.ceil(turn.segmentChars / 4)),
            });
          }
        }
        // Skip turn 1 (cold cache) so cache-miss latency does not skew the warm-cache baseline.
        if (turn.aborted || wire.error || turn.turnIndex < 2 || !s.model || s.latestUsedTokens <= 0 || !store) {
          return null;
        }
        let recorded = false;
        const at = new Date(endedAt).toISOString();
        for (const { durationMs, outputTokens } of turn.durations) {
          store.record({
            schemaVersion: SPEED_INDEX_SCHEMA_VERSION,
            epoch: SPEED_INDEX_EPOCH,
            at,
            provider: 'agy-acp',
            model: s.model,
            effort: s.effort || 'unknown',
            effortSource: 'agy-acp',
            reasoning: s.effort !== 'unknown',
            streamKind: 'main',
            networkStatus: 'unknown',
            networkSource: 'undeclared',
            clientDurationMs: durationMs,
            serverDurationMs: durationMs,
            newInputTokens: 0,
            cacheReadTokens: s.latestUsedTokens,
            cacheWriteTokens: 0,
            outputTokens,
            reasoningTokens: 0,
            fullInputTokens: s.latestUsedTokens,
            cacheHitRate: 1,
            terminalStatus: 'stop',
          });
          recorded = true;
        }
        if (!recorded) return null;
        const identity = {
          provider: 'agy-acp',
          model: s.model,
          effort: s.effort || 'unknown',
          effortSource: 'agy-acp',
        };
        store.setActiveIdentity?.(identity);
        const result = store.getCachedScore?.(identity);
        const speedIndex = result?.status === 'ready' && Number.isFinite(result.score)
          ? Math.round(result.score)
          : null;
        s.lastSpeedIndex = speedIndex;
        if (s.threadId && stateDir) {
          writeAgyThreadSpeed(stateDir, s.threadId, speedIndex, endedAt);
        }
        return speedIndex;
      }

      return null;
    },
  };
}
