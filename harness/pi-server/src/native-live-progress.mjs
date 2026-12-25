import { randomUUID } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';

const NATIVE_LIVE_PROGRESS = Symbol('rubato.hosted.native-live-progress');
const DEFAULT_DEBOUNCE_MS = 350;

function normalizeAssistantContent(content) {
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'thinking') {
      const thinking = typeof part.thinking === 'string' ? part.thinking : '';
      if (!thinking) continue;
      blocks.push({
        type: 'thinking',
        thinking,
        ...(Number.isFinite(part.timestamp) ? { timestamp: part.timestamp } : {}),
      });
    } else if (part.type === 'text') {
      const text = typeof part.text === 'string' ? part.text : '';
      if (!text) continue;
      blocks.push({
        type: 'text',
        text,
        ...(Number.isFinite(part.timestamp) ? { timestamp: part.timestamp } : {}),
      });
    } else if (part.type === 'toolCall' && typeof part.name === 'string' && part.name) {
      blocks.push({
        type: 'toolCall',
        id: typeof part.id === 'string' ? part.id : '',
        name: part.name,
        arguments: part.arguments && typeof part.arguments === 'object' ? part.arguments : {},
        ...(Number.isFinite(part.timestamp) ? { timestamp: part.timestamp } : {}),
      });
    }
  }
  return blocks;
}

/**
 * Records in-flight thinking, text, and tool execution progress for Native Pi sessions
 * to `<sessionFile>.live.json`, matching AGY ACP's sidecar schema and lifecycle
 * (`companion-agy.mjs`) so `companion/inner.mjs` and `session-link.mjs` see identical
 * live progress on both routes without double-writing when AGY ACP owns `.live.json`.
 */
export function installNativeLiveProgress(runtime, {
  isManagedExternally = () => false,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  now = Date.now,
} = {}) {
  const session = runtime?.session;
  if (!session || typeof session.subscribe !== 'function') {
    const noop = () => {};
    noop.cancelPending = () => {};
    noop.whenIdle = () => Promise.resolve();
    return noop;
  }
  if (runtime[NATIVE_LIVE_PROGRESS]) return runtime[NATIVE_LIVE_PROGRESS];

  let liveTurnId = null;
  let liveAssistant = null;
  let liveToolResults = [];
  let liveTimer;
  let liveGen = 0;
  let liveWrite = Promise.resolve();
  let writtenLiveFile = null;
  let disposed = false;

  const getLiveFile = () => {
    const file = typeof session.sessionManager?.getSessionFile === 'function'
      ? session.sessionManager.getSessionFile()
      : null;
    return typeof file === 'string' && file ? `${file}.live.json` : null;
  };

  const resetTurn = () => {
    liveTurnId = null;
    liveAssistant = null;
    liveToolResults = [];
  };

  const cancelPending = () => {
    clearTimeout(liveTimer);
    liveTimer = undefined;
    liveGen += 1;
    writtenLiveFile = null;
    resetTurn();
  };

  const buildSnapshot = () => {
    if (!liveAssistant) return null;
    const branchLeafId = typeof session.sessionManager?.getLeafId === 'function'
      ? (session.sessionManager.getLeafId() ?? null)
      : null;
    return {
      updatedAt: now(),
      branchLeafId,
      entries: [
        {
          id: `live-${liveTurnId}-a`,
          type: 'message',
          timestamp: liveAssistant.timestamp,
          message: {
            role: 'assistant',
            timestamp: liveAssistant.timestamp,
            content: liveAssistant.content.map((block) => ({ ...block })),
          },
        },
        ...liveToolResults,
      ],
    };
  };

  const flushLive = (immediate = false) => {
    if (disposed || isManagedExternally()) return;
    const file = getLiveFile();
    if (!file) return;
    const writeNow = () => {
      if (disposed || isManagedExternally()) return;
      const targetFile = getLiveFile();
      if (!targetFile) return;
      const snapshot = buildSnapshot();
      if (!snapshot) return;
      const gen = ++liveGen;
      writtenLiveFile = targetFile;
      liveWrite = liveWrite.then(async () => {
        if (gen !== liveGen || isManagedExternally()) return;
        const tmp = `${targetFile}.${randomUUID()}.tmp`;
        try {
          await writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600 });
          if (gen !== liveGen || isManagedExternally()) {
            await unlink(tmp).catch(() => {});
            return;
          }
          await rename(tmp, targetFile);
        } catch {
          await unlink(tmp).catch(() => {});
        }
      });
    };
    if (immediate) {
      clearTimeout(liveTimer);
      liveTimer = undefined;
      writeNow();
    } else if (!liveTimer) {
      liveTimer = setTimeout(() => {
        liveTimer = undefined;
        writeNow();
      }, debounceMs);
      liveTimer.unref?.();
    }
  };

  const clearLive = () => {
    clearTimeout(liveTimer);
    liveTimer = undefined;
    const targetFile = writtenLiveFile;
    writtenLiveFile = null;
    const gen = ++liveGen;
    if (!targetFile || isManagedExternally()) return liveWrite;
    liveWrite = liveWrite.then(async () => {
      if (gen !== liveGen || isManagedExternally()) return;
      await unlink(targetFile).catch(() => {});
    });
    return liveWrite;
  };

  const ensureTurn = (timestamp) => {
    if (!liveTurnId) liveTurnId = randomUUID().slice(0, 8);
    if (!liveAssistant) {
      liveAssistant = {
        timestamp: Number.isFinite(timestamp) ? timestamp : now(),
        content: [],
      };
    } else if (Number.isFinite(timestamp)) {
      liveAssistant.timestamp = timestamp;
    }
  };

  const unsubscribe = session.subscribe((event) => {
    if (!event || typeof event !== 'object' || disposed || isManagedExternally()) return;
    switch (event.type) {
      case 'agent_start':
      case 'turn_start':
        clearTimeout(liveTimer);
        liveTimer = undefined;
        resetTurn();
        break;

      case 'message_start': {
        const msg = event.message;
        if (msg?.role !== 'assistant') break;
        clearTimeout(liveTimer);
        liveTimer = undefined;
        liveTurnId = randomUUID().slice(0, 8);
        liveToolResults = [];
        liveAssistant = {
          timestamp: Number.isFinite(msg.timestamp) ? msg.timestamp : now(),
          content: normalizeAssistantContent(msg.content),
        };
        if (liveAssistant.content.length > 0) flushLive(false);
        break;
      }

      case 'message_update': {
        const msg = event.message ?? event.assistantMessageEvent?.partial;
        if (msg && msg.role !== 'assistant') break;
        ensureTurn(msg?.timestamp);
        if (Array.isArray(msg?.content)) {
          liveAssistant.content = normalizeAssistantContent(msg.content);
        } else {
          const delta = event.assistantMessageEvent;
          if (delta?.type === 'thinking_delta' && typeof delta.delta === 'string' && delta.delta) {
            const last = liveAssistant.content.at(-1);
            if (last?.type === 'thinking') last.thinking += delta.delta;
            else liveAssistant.content.push({ type: 'thinking', thinking: delta.delta });
          } else if (delta?.type === 'text_delta' && typeof delta.delta === 'string' && delta.delta) {
            const last = liveAssistant.content.at(-1);
            if (last?.type === 'text') last.text += delta.delta;
            else liveAssistant.content.push({ type: 'text', text: delta.delta });
          }
        }
        if (liveAssistant.content.length > 0) flushLive(false);
        break;
      }

      case 'message_end': {
        const msg = event.message;
        if (msg?.role !== 'assistant') break;
        clearTimeout(liveTimer);
        liveTimer = undefined;
        const content = normalizeAssistantContent(msg.content);
        const hasToolCalls = content.some((block) => block.type === 'toolCall');
        if (!hasToolCalls || msg.stopReason === 'error' || msg.stopReason === 'aborted') {
          resetTurn();
          void clearLive();
        } else {
          ensureTurn(msg.timestamp);
          liveAssistant.content = content;
        }
        break;
      }

      case 'tool_execution_start': {
        ensureTurn();
        const toolCallId = String(event.toolCallId ?? '');
        const toolName = String(event.toolName ?? '');
        const args = event.args && typeof event.args === 'object' ? event.args : {};
        const existing = toolCallId
          ? liveAssistant.content.find((block) => block.type === 'toolCall' && block.id === toolCallId)
          : undefined;
        if (existing) {
          if (toolName) existing.name = toolName;
          if (event.args && typeof event.args === 'object') existing.arguments = args;
        } else if (toolName) {
          liveAssistant.content.push({
            type: 'toolCall',
            id: toolCallId,
            name: toolName,
            arguments: args,
            timestamp: now(),
          });
        }
        flushLive(true);
        break;
      }

      case 'tool_execution_end': {
        ensureTurn();
        const toolCallId = String(event.toolCallId ?? '');
        const toolName = String(event.toolName ?? '');
        if (toolCallId && toolName && !liveAssistant.content.some((block) => block.type === 'toolCall' && block.id === toolCallId)) {
          liveAssistant.content.push({
            type: 'toolCall',
            id: toolCallId,
            name: toolName,
            arguments: {},
            timestamp: now(),
          });
        }
        const ts = now();
        const result = event.result && typeof event.result === 'object' ? event.result : {};
        const toolResult = {
          role: 'toolResult',
          toolCallId,
          toolName,
          content: Array.isArray(result.content) ? result.content : [],
          ...(result.details !== undefined ? { details: result.details } : {}),
          isError: event.isError === true,
          timestamp: ts,
        };
        const existingIdx = toolCallId
          ? liveToolResults.findIndex((entry) => entry.message?.toolCallId === toolCallId)
          : -1;
        if (existingIdx >= 0) {
          liveToolResults[existingIdx] = {
            id: liveToolResults[existingIdx].id,
            type: 'message',
            timestamp: ts,
            message: toolResult,
          };
        } else {
          liveToolResults.push({
            id: `live-${liveTurnId}-t${liveToolResults.length}`,
            type: 'message',
            timestamp: ts,
            message: toolResult,
          });
        }
        flushLive(true);
        break;
      }

      case 'turn_end':
      case 'agent_end':
      case 'agent_settled':
        resetTurn();
        void clearLive();
        break;
    }
  });

  const originalAbort = typeof session.abort === 'function' ? session.abort : null;
  if (originalAbort) {
    session.abort = async function nativeLiveAbort(...args) {
      try {
        return await originalAbort.apply(this, args);
      } finally {
        if (!disposed && !isManagedExternally()) {
          resetTurn();
          await clearLive();
        }
      }
    };
  }

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (typeof unsubscribe === 'function') unsubscribe();
    if (originalAbort) session.abort = originalAbort;
    resetTurn();
    void clearLive();
    runtime[NATIVE_LIVE_PROGRESS] = undefined;
  };
  cleanup.cancelPending = cancelPending;
  cleanup.whenIdle = () => liveWrite;

  const originalDispose = typeof runtime.dispose === 'function' ? runtime.dispose : null;
  if (originalDispose) {
    runtime.dispose = function nativeLiveDispose(...args) {
      cleanup();
      return originalDispose.apply(this, args);
    };
  }

  runtime[NATIVE_LIVE_PROGRESS] = cleanup;
  return cleanup;
}
