// Ephemeral fast voice-call front for companion calls ("Option A", intent companion-call-voice-front).
//
// Keeps the main companion session's model, effort, and prompt cache completely untouched during a
// voice call. Opens a short-lived voice-front runner (supporting both official AGY ACP and native
// Pi models) armed with the companion's persona, current `now.md`, recent conversation turns,
// read-only memory/history lookup tools, and `delegate_to_companion` for any write/external/lead
// action or substantive judgment.
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_VOICE_MODEL_EFFORT,
  normalizeVoiceModel,
  readPieces,
  readProfile,
  renderProfile,
} from '../../companion/companion.mjs';
import { canonicalDirectory } from '../../companion/canonicals.mjs';
import { DEFAULT_COMPANION_ID, usesGardener, usesProductTexts } from '../../companion/registry.mjs';
import { stripTerminalT3Context } from '../../rubato-pi/src/context-notes/continuity.mjs';
import { companionDefaultsDir } from '../../rubato-pi/src/system-prompt.mjs';
import { openSessionMcpEndpoint } from '../../pi-runtime/features/provider-execution/session-mcp.mjs';
import { resolvePlainNodeExecutable } from '../../t3-integration/agy-lead.mjs';
import {
  isContextNotesReminderMessage,
  openCompanionAgy,
  resolveCompanionAgy,
} from './companion-agy.mjs';
import { scheduledAgy } from './scheduled-agy.mjs';
import { notesDatabasePath } from './session-inspect.mjs';

/** Event emitted by call.mjs on the session eventBus to open a voice front for a live call. */
export const VOICE_FRONT_OPEN_EVENT = 'rubato.call.voice-front.open';
export const CALL_SAY_TOOL = 'call_say';
export const CALL_PASS_TOOL = 'call_pass';
export const DELEGATE_TO_COMPANION_TOOL = 'delegate_to_companion';
export const VOICE_FRONT_READONLY_TOOLS = Object.freeze([
  'memory_search',
  'memory_read',
  'companion_search',
]);
export const VOICE_FRONT_ALLOWED_TOOLS = Object.freeze([
  CALL_SAY_TOOL,
  CALL_PASS_TOOL,
  DELEGATE_TO_COMPANION_TOOL,
  ...VOICE_FRONT_READONLY_TOOLS,
]);
const VOICE_FRONT_ALLOWED_SET = new Set(VOICE_FRONT_ALLOWED_TOOLS);
const VOICE_FRONT_READONLY_SET = new Set(VOICE_FRONT_READONLY_TOOLS);

/** Persona pieces carried into the voice front (excludes `companion` and `tools`, which list write/lead tools). */
const VOICE_FRONT_PERSONA_PIECES = new Set(['preamble', 'soul', 'identity', 'user', 'work', 'memory', 'coda']);
const EFFORT_SUFFIX_RE = /^(.+)-(minimal|low|medium|high|xhigh|max)$/;
const MAX_NATIVE_STEPS = 8;
const DEFAULT_RECENT_TURNS = 14;
const DEFAULT_RECENT_CHARS = 12_000;
const DEFAULT_NOW_CHARS = 4_000;
const MAX_CALL_END_TURNS = 24;
const MAX_CALL_END_LINE_CHARS = 240;
const MAX_CALL_END_CHARS = 5_000;

const textBlock = (value) => ({ type: 'text', text: String(value ?? '') });
const optionalText = (file) => {
  if (typeof file !== 'string' || !file.trim()) return '';
  try { return readFileSync(file, 'utf8').trim(); }
  catch { return ''; }
};
const clip = (value, max) => {
  const s = String(value ?? '').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

/**
 * Parses a normalized `settings.call.voiceModel` (`{ model, effort }`) into either an official
 * AGY ACP route or a native Pi provider/model pair.
 */
export function parseVoiceFrontTarget(rawVoiceModel) {
  const voiceModel = normalizeVoiceModel(rawVoiceModel);
  if (!voiceModel) return null;
  const effort = voiceModel.effort ?? DEFAULT_VOICE_MODEL_EFFORT;
  let agy = null;
  try {
    agy = scheduledAgy(voiceModel.model, effort);
  } catch {
    agy = null;
  }
  if (agy) {
    // Strip a conflicting effort suffix (e.g. `agy/gemini-helium-high` with `effort: 'medium'`)
    // so `acpModelSelection` applies the requested effort cleanly without a suffix conflict.
    const suffixMatch = EFFORT_SUFFIX_RE.exec(agy.model);
    const baseModel = suffixMatch && suffixMatch[2] !== effort ? suffixMatch[1] : agy.model;
    return {
      kind: 'agy',
      model: voiceModel.model,
      effort,
      selection: { ...agy, model: baseModel, thinking: effort },
    };
  }
  const slash = voiceModel.model.indexOf('/');
  if (slash < 1) throw new Error(`Invalid voice model: ${voiceModel.model}`);
  const provider = voiceModel.model.slice(0, slash);
  const modelId = voiceModel.model.slice(slash + 1);
  if (!modelId) throw new Error(`Invalid voice model: ${voiceModel.model}`);
  return { kind: 'pi', provider, modelId, model: voiceModel.model, effort };
}

function extractMessageText(message) {
  if (!message) return '';
  if (typeof message.rubatoAppText === 'string' && message.rubatoAppText.trim()) {
    return message.rubatoAppText.trim();
  }
  if (typeof message.content === 'string') return stripTerminalT3Context(message.content).trim();
  if (!Array.isArray(message.content)) return '';
  const parts = [];
  for (const part of message.content) {
    if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
      parts.push(part.text.trim());
    } else if (part?.type === 'toolCall' && (part.name === 'reply' || part.name === CALL_SAY_TOOL)) {
      const spoken = typeof part.arguments?.text === 'string' ? part.arguments.text.trim() : '';
      if (spoken) parts.push(spoken);
    }
  }
  return stripTerminalT3Context(parts.join('\n')).trim();
}

/** Extracts recent user/assistant conversation turns from a main session branch without mutating it. */
export function extractRecentConversationTurns(branch, { maxTurns = DEFAULT_RECENT_TURNS, maxChars = DEFAULT_RECENT_CHARS } = {}) {
  if (!Array.isArray(branch) || branch.length === 0) return [];
  const raw = [];
  for (const entry of branch) {
    if (entry?.type === 'message' && entry.message) {
      const msg = entry.message;
      if (msg.role === 'user') {
        if (isContextNotesReminderMessage(msg)) continue;
        const text = extractMessageText(msg);
        if (!text || text.startsWith('<rubato_context_window_v1>')) continue;
        raw.push({ role: 'user', text });
      } else if (msg.role === 'assistant') {
        const text = extractMessageText(msg);
        if (!text) continue;
        raw.push({ role: 'assistant', text });
      }
    } else if (entry?.type === 'custom_message' && entry.customType === 'rubato-session-message') {
      const details = entry.details;
      if (details?.kind === 'channel' && typeof details.text === 'string' && details.text.trim()) {
        raw.push({ role: details.from?.isUser ? 'user' : 'channel', text: details.text.trim() });
      } else if (details?.kind === 'wake' && details?.what === 'call' && typeof details.text === 'string' && details.text.trim()) {
        raw.push({ role: 'call-summary', text: details.text.trim() });
      }
    }
  }
  const selected = raw.slice(-Math.max(1, maxTurns));
  // Fit within character budget, keeping newest turns first.
  const fitted = [];
  let budget = Math.max(256, maxChars);
  for (let i = selected.length - 1; i >= 0; i -= 1) {
    const turn = selected[i];
    const clipped = clip(turn.text, Math.min(1400, budget));
    if (!clipped) continue;
    if (clipped.length + 16 > budget && fitted.length > 0) break;
    fitted.unshift({ role: turn.role, text: clipped });
    budget -= clipped.length + 16;
    if (budget <= 0) break;
  }
  return fitted;
}

/** Reads the active `handoff.md` (falling back to legacy `now.md`) context note for `sessionId` in read-only mode; returns '' if absent. */
export function readNowNoteFromStore({ agentDir, sessionId, maxChars = DEFAULT_NOW_CHARS } = {}) {
  if (!agentDir || !sessionId) return '';
  const file = notesDatabasePath(agentDir, sessionId);
  if (!existsSync(file)) return '';
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const hasActive = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='active_notes'").get());
    const readPath = (noteName) => hasActive
      ? db.prepare(`SELECT n.text FROM active_notes a JOIN notes n ON n.id = a.note_id WHERE a.path = ?`).get(noteName)
      : db.prepare(`SELECT text FROM notes WHERE path = ? ORDER BY ordinal DESC LIMIT 1`).get(noteName);
    const row = readPath('handoff.md') ?? readPath('now.md');
    return typeof row?.text === 'string' ? clip(row.text, maxChars) : '';
  } catch {
    return '';
  } finally {
    try { db?.close(); } catch {}
  }
}

function voiceCallRules(config = {}) {
  const ownBrief = optionalText(config.briefFile);
  const voiceTone = optionalText(config.voiceToneFile);
  const baseBrief = ownBrief || [
    '지금 사용자와 실시간 음성 통화 중이야.',
    '- `call_say`에 넣은 말만 사용자의 스피커로 나가. 평문은 혼잣말이라 들리지 않아.',
    '- 완성된 문장부터 바로 재생되니 마크다운·목록·기호 없이 귀로 듣기 자연스러운 구어체로 짧고 명료하게 말해.',
    '- 지금 조용히 넘기는 게 맞으면 `call_pass`를 호출해.',
  ].join('\n');
  // Always retain Option A delegation, anti-speculation, and seamless-handoff rules even with a custom briefFile.
  const optionARules = [
    '- 기억이나 과거 기록 확인이 필요하면 `memory_search`, `memory_read`, `companion_search`로 바로 찾아서 답해.',
    '- 파일 수정, 명령 실행, 외부 메시지 전송, 리드/에이전트 작업 지시, 설정 변경, 깊은 코드·문서 작업처럼 실제 실행이나 묵직한 판단이 필요한 요청은 절대 결과를 추측하거나 지어내지 마.',
    '- 그런 요청은 `call_say`로 자연스럽게 잠깐 확인해 보겠다고 짧게 말하면서 `delegate_to_companion`을 호출해 맡겨.',
    '- 위임된 작업의 결과는 통화가 열려 있으면 바로 말로 이어지고, 통화가 끝나면 채팅에 남아.',
    '- 통화 중에는 평소 너 자신의 말투와 기억 그대로 자연스럽게 대화해. 내부 구조나 분리 실행 같은 기술적 표현은 절대 꺼내지 마.',
  ].join('\n');
  return [baseBrief, optionARules, voiceTone].filter(Boolean).join('\n\n');
}

/**
 * Builds the voice front's system prompt from the companion's persona, voice tone, current
 * `now.md`, and recent main-session conversation turns. Never uses meta phrasing about snapshots
 * or separate models.
 */
export function buildVoiceFrontSnapshot({
  env = process.env,
  sessionManager,
  agentDir,
  config = {},
  defaultsDir,
  readNowNote,
  maxTurns = DEFAULT_RECENT_TURNS,
  maxRecentChars = DEFAULT_RECENT_CHARS,
} = {}) {
  const resolvedDefaults = defaultsDir ?? (() => {
    try { return companionDefaultsDir(env); } catch { return undefined; }
  })();
  const profile = readProfile(env);
  let pieces = [];
  try {
    pieces = readPieces({ defaultsDir: resolvedDefaults, env, includeUpdates: false })
      .filter((piece) => VOICE_FRONT_PERSONA_PIECES.has(piece.id))
      .map((piece) => ({
        id: piece.id,
        text: renderProfile(piece.personalText ?? piece.defaultText, profile, env, piece.id).trim(),
      }))
      .filter((piece) => piece.text.length > 0);
  } catch {
    pieces = [];
  }
  const memoryPiece = pieces.find((piece) => piece.id === 'memory');
  if (memoryPiece && (usesProductTexts(env) || usesGardener(env))) {
    const dir = canonicalDirectory(env);
    if (dir) memoryPiece.text = [memoryPiece.text, dir].filter(Boolean).join('\n\n');
  }
  const codaPiece = pieces.find((piece) => piece.id === 'coda');
  const headPieces = pieces.filter((piece) => piece.id !== 'memory' && piece.id !== 'coda');

  const sessionId = sessionManager?.getSessionId?.();
  const nowText = (typeof readNowNote === 'function'
    ? readNowNote({ agentDir, sessionId })
    : readNowNoteFromStore({ agentDir, sessionId }))?.trim() || '';
  const branch = typeof sessionManager?.getBranch === 'function' ? sessionManager.getBranch() : [];
  const recentTurns = extractRecentConversationTurns(branch, { maxTurns, maxChars: maxRecentChars });

  const userLabel = config.userLabel || '사용자';
  const companionLabel = config.companionLabel || env.RUBATO_COMPANION_TITLE || profile?.facts?.name || '나';
  const sections = [];
  for (const piece of headPieces) sections.push(piece.text);
  sections.push(`## 실시간 음성 통화\n\n${voiceCallRules(config)}`);
  if (nowText) {
    sections.push(`## 지금 진행 중인 맥락\n\n${nowText}`);
  }
  if (recentTurns.length > 0) {
    const lines = recentTurns.map((turn) => {
      const who = turn.role === 'user' ? userLabel
        : turn.role === 'assistant' ? companionLabel
        : turn.role === 'call-summary' ? '이전 통화'
        : '채널';
      return `- ${who}: ${turn.text.replace(/\s+/g, ' ')}`;
    });
    sections.push(`## 방금 전까지의 대화 흐름\n\n${lines.join('\n')}`);
  }
  if (memoryPiece) sections.push(memoryPiece.text);
  if (codaPiece) sections.push(codaPiece.text);

  return {
    systemPrompt: sections.filter(Boolean).join('\n\n'),
    nowText,
    recentTurns,
  };
}

/**
 * Formats one compact append-only summary appended to the main companion session on `/call/end`
 * without mutating any earlier messages, model, or effort.
 */
export function buildCallEndMergeNote({
  durationSec = 1,
  voiceLog = [],
  delegations = [],
  userLabel = '사용자',
  companionLabel = '나',
  transcriptPath = '',
} = {}) {
  const seconds = Math.max(1, Math.round(Number(durationSec) || 1));
  const lines = [`[voice] 통화 종료 (약 ${seconds}초)`];
  const entries = Array.isArray(voiceLog) ? voiceLog.filter((item) => typeof item?.text === 'string' && item.text.trim()) : [];
  if (entries.length > 0) {
    const kept = entries.slice(-MAX_CALL_END_TURNS);
    const omitted = entries.length - kept.length;
    lines.push('통화 대화 기록:');
    if (omitted > 0) lines.push(`- (앞선 ${omitted}개 발화 생략)`);
    for (const item of kept) {
      const who = item.role === 'user' ? userLabel : companionLabel;
      const suffix = item.fromMain ? ' (본체 발화)' : '';
      lines.push(`- ${who}${suffix}: ${clip(item.text.replace(/\s+/g, ' '), MAX_CALL_END_LINE_CHARS)}`);
    }
  }
  const list = Array.isArray(delegations) ? delegations : [];
  if (list.length > 0) {
    lines.push('통화 중 위임 작업:');
    for (const item of list) {
      const state = item.spokenInCall ? '통화 중 전달 완료'
        : item.sentToChat ? '채팅 전달 완료'
        : item.status === 'failed' ? '실패'
        : '진행 중';
      lines.push(`- [${item.id}] (${state}) ${clip(item.task, 160)}`);
    }
    const stillOpen = list.some((item) => !item.spokenInCall && !item.sentToChat && item.status !== 'failed');
    if (stillOpen) {
      lines.push('진행 중인 위임 작업이 끝나면 통화가 이미 종료됐으니 결과를 채팅(`reply`)으로 자연스럽게 전해줘.');
    }
  }
  if (transcriptPath) {
    lines.push(`전체 녹취: ${transcriptPath}`);
  }
  return clip(lines.join('\n'), MAX_CALL_END_CHARS);
}

const CALL_SAY_DEF = Object.freeze({
  name: CALL_SAY_TOOL,
  description: 'Speak aloud on the live voice call. Only words passed here reach the caller; plain text stays private. Write natural spoken sentences without markdown or bullet lists.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['text'],
    properties: {
      text: { type: 'string', minLength: 1, description: 'Natural spoken words to say aloud.' },
    },
  },
});

const CALL_PASS_DEF = Object.freeze({
  name: CALL_PASS_TOOL,
  description: 'Yield this voice turn silently with no speech and end the turn.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {},
  },
});

const DELEGATE_DEF = Object.freeze({
  name: DELEGATE_TO_COMPANION_TOOL,
  description:
    'Delegate any real action, file edit, command, external message, lead/agent dispatch, settings change, or substantive judgment to your main session in the background. ' +
    'Never guess or fabricate the outcome; briefly acknowledge in voice with call_say and call this tool with a clear, self-contained task.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['task'],
    properties: {
      task: { type: 'string', minLength: 1, description: 'Clear, self-contained description of what to do or decide.' },
      context: { type: 'string', description: 'Optional extra details or constraints the caller mentioned.' },
      urgency: { type: 'string', enum: ['normal', 'urgent'], description: 'Use urgent only when the caller needs immediate interruption of other work.' },
    },
  },
});

/**
 * Builds the strict Option A voice-front tool set and guarded executor.
 * Only `call_say`, `call_pass`, `delegate_to_companion`, and read-only memory lookup tools
 * (`memory_search`, `memory_read`, `companion_search`) are ever exposed or executable.
 */
export function createVoiceFrontToolSet({
  session,
  readOnlyTools,
  onSay,
  onPass,
  onDelegate,
  onToolStart = () => {},
  onToolEnd = () => {},
} = {}) {
  const roTools = new Map();
  if (Array.isArray(readOnlyTools)) {
    for (const tool of readOnlyTools) {
      if (!tool || !VOICE_FRONT_READONLY_SET.has(tool.name) || typeof tool.execute !== 'function') continue;
      roTools.set(tool.name, {
        name: tool.name,
        description: tool.description || `Read-only lookup tool ${tool.name}.`,
        parameters: tool.parameters ?? { type: 'object', properties: {} },
        execute: tool.execute,
      });
    }
  } else if (session && typeof session.getAllTools === 'function') {
    const activeNames = new Set(typeof session.getActiveToolNames === 'function' ? session.getActiveToolNames() : []);
    for (const tool of session.getAllTools()) {
      if (!tool || !VOICE_FRONT_READONLY_SET.has(tool.name)) continue;
      // Read-only execution without activating inactive tools on the main session (preserves main tool prefix).
      const def = typeof session.getToolDefinition === 'function' ? session.getToolDefinition(tool.name) : null;
      const exec = activeNames.has(tool.name) && typeof session.executeTool === 'function'
        ? (args, signal) => session.executeTool(tool.name, args, { signal })
        : typeof def?.execute === 'function'
          ? (args, signal) => def.execute(`vf-${randomUUID().slice(0, 8)}`, args, signal)
          : typeof session.executeTool === 'function'
            ? (args, signal) => session.executeTool(tool.name, args, { signal })
            : null;
      if (!exec) continue;
      roTools.set(tool.name, {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        execute: exec,
      });
    }
  }

  const tools = [
    CALL_SAY_DEF,
    CALL_PASS_DEF,
    DELEGATE_DEF,
    ...[...roTools.values()].map(({ name, description, parameters }) => ({ name, description, parameters })),
  ];
  const toolNames = tools.map((tool) => tool.name);

  async function executeTool(name, args = {}, { signal, toolCallId = `vf-${randomUUID().slice(0, 8)}` } = {}) {
    if (!VOICE_FRONT_ALLOWED_SET.has(name)) {
      return { isError: true, content: [textBlock(`Tool not available on voice call front: ${name}`)] };
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return { isError: true, content: [textBlock('Tool arguments must be an object.')] };
    }
    if (name === CALL_SAY_TOOL) {
      const spoken = typeof args.text === 'string' ? args.text.trim() : '';
      if (!spoken) return { isError: true, content: [textBlock('Nothing to say.')] };
      const answer = await onSay?.({ text: spoken, id: toolCallId });
      return answer ?? { content: [textBlock('Delivered on the call.')] };
    }
    if (name === CALL_PASS_TOOL) {
      const answer = await onPass?.({ id: toolCallId });
      return answer ?? { content: [textBlock('Passed silently on the call.')] };
    }
    if (name === DELEGATE_TO_COMPANION_TOOL) {
      const task = typeof args.task === 'string' ? args.task.trim() : '';
      if (!task) return { isError: true, content: [textBlock('task is required.')] };
      const context = typeof args.context === 'string' ? args.context.trim() : '';
      const urgency = args.urgency === 'urgent' ? 'urgent' : 'normal';
      onToolStart(name, toolCallId);
      let isError = false;
      try {
        const outcome = await onDelegate({ task, context, urgency, toolCallId });
        return {
          content: [textBlock(JSON.stringify({
            delegated: true,
            delegationId: outcome?.id ?? null,
            status: outcome?.status ?? 'dispatched',
            note: 'Delegated to main companion session. Do not guess the outcome; briefly acknowledge if you have not already spoken.',
          }))],
        };
      } catch (error) {
        isError = true;
        return { isError: true, content: [textBlock(`Delegation failed: ${error?.message ?? error}`)] };
      } finally {
        onToolEnd(name, toolCallId, isError);
      }
    }
    const ro = roTools.get(name);
    if (!ro) {
      return { isError: true, content: [textBlock(`Read-only tool not available: ${name}`)] };
    }
    onToolStart(name, toolCallId);
    let isError = false;
    try {
      const result = await ro.execute(args, signal);
      isError = result?.isError === true;
      const content = Array.isArray(result?.content) && result.content.length > 0
        ? result.content
        : [textBlock(typeof result === 'string' ? result : JSON.stringify(result ?? ''))];
      return { content, ...(isError ? { isError: true } : {}) };
    } catch (error) {
      isError = true;
      return { isError: true, content: [textBlock(error?.message ?? 'Lookup failed')] };
    } finally {
      onToolEnd(name, toolCallId, isError);
    }
  }

  return { tools, toolNames, executeTool };
}

function formatTurnPrompt({ prompt, cutNote, mainUpdates }) {
  const parts = [];
  if (Array.isArray(mainUpdates) && mainUpdates.length > 0) {
    parts.push(...mainUpdates.map((line) => `[voice] 방금 네가 통화로 전한 업데이트: "${line}"`));
  }
  if (cutNote) parts.push(cutNote);
  parts.push(prompt);
  return parts.join('\n\n');
}

/**
 * Opens an ephemeral Option A voice-front runner for either an AGY ACP or Native Pi `voiceModel`.
 * Never modifies the main companion session's model, effort, or history.
 */
export async function openCompanionVoiceFront({
  voiceModel: rawVoiceModel,
  callId = randomUUID(),
  env = process.env,
  runtime,
  session = runtime?.session,
  modelRuntime = runtime?.services?.modelRuntime,
  sessionManager = session?.sessionManager,
  cwd = sessionManager?.getCwd?.() || process.cwd(),
  agentDir,
  config = {},
  defaultsDir,
  onDelegate,
  onError = () => {},
  signal,
  openAgy = openCompanionAgy,
  resolveAgy = resolveCompanionAgy,
  readNowNote,
  readOnlyTools,
} = {}) {
  const target = parseVoiceFrontTarget(rawVoiceModel);
  if (!target) throw new Error('call.voiceModel is not configured');
  if (typeof onDelegate !== 'function') throw new TypeError('openCompanionVoiceFront requires onDelegate');
  signal?.throwIfAborted();

  const snapshot = buildVoiceFrontSnapshot({
    env,
    sessionManager,
    agentDir,
    config,
    defaultsDir,
    readNowNote,
  });
  const companionId = env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID;
  const lifetime = new AbortController();
  let disposed = false;
  let activeTurn = null;
  const pendingMainUpdates = [];
  const noteMainUpdate = (spokenText) => {
    const clean = typeof spokenText === 'string' ? spokenText.trim() : '';
    if (!clean || disposed) return;
    pendingMainUpdates.push(clip(clean, 400));
    if (pendingMainUpdates.length > 8) pendingMainUpdates.shift();
  };

  const toolSet = createVoiceFrontToolSet({
    session,
    readOnlyTools,
    onSay: async ({ text, id }) => {
      const turn = activeTurn;
      if (!turn || turn.signal?.aborted) {
        return { isError: true, content: [textBlock('Voice turn is no longer active.')] };
      }
      if (!turn.alreadyDeliveredIds.has(id)) {
        turn.alreadyDeliveredIds.add(id);
        turn.callbacks.onSayFinal?.(turn.sayIndex++, text, id);
      }
      turn.said = true;
      return {
        content: [textBlock(
          target.kind === 'agy'
            ? 'Delivered on the call. If no delegation or lookup remains for this turn, end this turn now without further text or tool calls.'
            : 'Delivered on the call.',
        )],
      };
    },
    onPass: async ({ id }) => {
      const turn = activeTurn;
      if (!turn || turn.signal?.aborted) {
        return { isError: true, content: [textBlock('Voice turn is no longer active.')] };
      }
      if (!turn.alreadyDeliveredIds.has(id)) {
        turn.alreadyDeliveredIds.add(id);
        turn.callbacks.onPass?.(id);
      }
      turn.passed = true;
      return {
        content: [textBlock(
          target.kind === 'agy'
            ? 'Passed silently on the call. End this turn now without further text or tool calls.'
            : 'Passed silently on the call.',
        )],
      };
    },
    onDelegate: async (payload) => {
      const turn = activeTurn;
      if (turn) turn.delegated = true;
      return onDelegate(payload);
    },
    onToolStart: (toolName, toolCallId) => {
      activeTurn?.callbacks.onToolStart?.(toolName, toolCallId);
    },
    onToolEnd: (toolName, toolCallId, isError) => {
      activeTurn?.callbacks.onToolEnd?.(toolName, toolCallId, isError);
    },
  });

  // ── Path 1: Official AGY ACP voice front ────────────────────────────────────
  if (target.kind === 'agy') {
    const account = await resolveAgy(target.selection, env);
    if (!account) throw new Error(`Antigravity voice model is unavailable: ${target.model}`);
    const openSignal = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
    let endpoint;
    let connection;
    try {
      endpoint = await openSessionMcpEndpoint({
        listTools: () => toolSet.tools,
        listDirectTools: () => toolSet.tools,
        executeTool: (name, args, opts) => toolSet.executeTool(name, args, {
          signal: opts?.signal ? AbortSignal.any([lifetime.signal, opts.signal]) : lifetime.signal,
        }),
        signal: lifetime.signal,
        alwaysLoad: toolSet.toolNames,
        deferredInvoker: false,
      });
      const proxyNode = (process.versions.electron ? resolvePlainNodeExecutable() : undefined) ?? process.execPath;
      const mcp = {
        name: 'rubato_voice_front',
        command: proxyNode,
        args: [fileURLToPath(new URL('./agy-stdio-proxy.mjs', import.meta.url))],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'RUBATO_SESSION_MCP_URL', value: endpoint.url },
          { name: 'RUBATO_SESSION_MCP_BEARER', value: endpoint.headers[0].value },
        ],
      };
      connection = await openAgy({
        account,
        scheduled: target.selection,
        ordinary: false,
        nativeRead: false,
        voiceFront: true,
        effort: target.effort,
        cwd,
        systemPrompt: snapshot.systemPrompt,
        mcp,
        slotId: `voice-front-${companionId}`,
        signal: openSignal,
      });
    } catch (error) {
      try { connection?.close?.(); } catch {}
      try { endpoint?.close?.(); } catch {}
      throw error;
    }

    let inFlight = Promise.resolve();
    const close = () => {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      activeTurn = null;
      try { connection?.close?.(); } catch (error) { onError(error); }
      try { endpoint?.close?.(); } catch (error) { onError(error); }
    };

    const runTurn = async ({ prompt, cutNote, signal: turnSignal, callbacks = {} }) => {
      if (disposed) throw new Error('Voice front is closed');
      await inFlight.catch(() => {});
      if (disposed) throw new Error('Voice front is closed');
      const combined = turnSignal ? AbortSignal.any([lifetime.signal, turnSignal]) : lifetime.signal;
      combined.throwIfAborted();
      const updates = pendingMainUpdates.splice(0);
      const inputText = formatTurnPrompt({ prompt, cutNote, mainUpdates: updates });
      const turnState = {
        signal: combined,
        callbacks,
        sayIndex: 0,
        alreadyDeliveredIds: new Set(),
        said: false,
        passed: false,
        delegated: false,
      };
      activeTurn = turnState;
      const run = connection.prompt({
        prompt: [{ type: 'text', text: inputText }],
        signal: combined,
        onUpdate: (update) => {
          if (activeTurn !== turnState) return;
          if (update?.sessionUpdate === 'agent_thought_chunk') {
            callbacks.onThinking?.('thinking_delta', 0);
          }
        },
      });
      inFlight = run;
      try {
        await run;
      } finally {
        if (activeTurn === turnState) activeTurn = null;
      }
    };

    return {
      kind: 'agy',
      model: target.model,
      effort: target.effort,
      callId,
      systemPrompt: snapshot.systemPrompt,
      allowedTools: toolSet.toolNames,
      runTurn,
      noteMainUpdate,
      close,
    };
  }

  // ── Path 2: Native Pi voice front (in-memory, zero main-session mutation) ───
  if (!modelRuntime || typeof modelRuntime.getModel !== 'function' || typeof modelRuntime.streamSimple !== 'function') {
    throw new Error('Native Pi model runtime is unavailable for voice front');
  }
  const piModel = modelRuntime.getModel(target.provider, target.modelId);
  if (!piModel) {
    throw new Error(`Voice model is unavailable: ${target.model}`);
  }

  const voiceSessionId = `voice-front-${companionId}-${callId}`;
  const messages = [];
  let inFlight = Promise.resolve();
  const close = () => {
    if (disposed) return;
    disposed = true;
    lifetime.abort();
    activeTurn = null;
  };

  const runTurn = async ({ prompt, cutNote, signal: turnSignal, callbacks = {} }) => {
    if (disposed) throw new Error('Voice front is closed');
    await inFlight.catch(() => {});
    if (disposed) throw new Error('Voice front is closed');
    const combined = turnSignal ? AbortSignal.any([lifetime.signal, turnSignal]) : lifetime.signal;
    combined.throwIfAborted();

    const updates = pendingMainUpdates.splice(0);
    const inputText = formatTurnPrompt({ prompt, cutNote, mainUpdates: updates });
    const turnState = {
      signal: combined,
      callbacks,
      sayIndex: 0,
      alreadyDeliveredIds: new Set(),
      said: false,
      passed: false,
      delegated: false,
    };
    activeTurn = turnState;

    const baseMessageCount = messages.length;
    messages.push({ role: 'user', content: [textBlock(inputText)], timestamp: Date.now() });

    const executeLoop = async () => {
      for (let step = 0; step < MAX_NATIVE_STEPS; step += 1) {
        combined.throwIfAborted();
        const stream = modelRuntime.streamSimple(
          piModel,
          { systemPrompt: snapshot.systemPrompt, messages, tools: toolSet.tools },
          { reasoning: target.effort, signal: combined, sessionId: voiceSessionId },
        );
        let finalMessage = null;
        const streamedSayIds = new Set();
        for await (const ev of stream) {
          if (combined.aborted) break;
          if (!ev || typeof ev !== 'object') continue;
          const saySlot = step * 100 + (ev.contentIndex ?? 0);
          if (typeof ev.type === 'string' && ev.type.startsWith('thinking_')) {
            callbacks.onThinking?.(ev.type, ev.contentIndex ?? 0);
          } else if (ev.type === 'toolcall_delta') {
            const block = ev.partial?.content?.[ev.contentIndex];
            if (block?.name === CALL_SAY_TOOL && typeof block.arguments?.text === 'string') {
              callbacks.onSayDelta?.(saySlot, block.arguments.text);
            }
          } else if (ev.type === 'toolcall_end') {
            const tc = ev.toolCall;
            if (tc?.name === CALL_SAY_TOOL && typeof tc.arguments?.text === 'string' && tc.arguments.text.trim()) {
              streamedSayIds.add(tc.id);
              turnState.alreadyDeliveredIds.add(tc.id);
              callbacks.onSayFinal?.(saySlot, tc.arguments.text, tc.id);
              turnState.said = true;
            } else if (tc?.name === CALL_PASS_TOOL) {
              turnState.alreadyDeliveredIds.add(tc.id);
              callbacks.onPass?.(tc.id);
              turnState.passed = true;
            }
          } else if (ev.type === 'done' && ev.message) {
            finalMessage = ev.message;
          } else if (ev.type === 'error') {
            const errMsg = ev.error?.errorMessage || ev.error?.message || 'Voice front model error';
            throw new Error(errMsg);
          }
        }
        if (!finalMessage && typeof stream.result === 'function') {
          finalMessage = await stream.result();
        }
        if (combined.aborted) {
          // Roll back unspoken ghost generation so history never holds dangling tool calls.
          if (!turnState.said && !turnState.delegated) {
            messages.length = baseMessageCount;
          }
          return;
        }
        if (!finalMessage || typeof finalMessage !== 'object') break;
        if (finalMessage.stopReason === 'error') {
          throw new Error(finalMessage.errorMessage || 'Voice front model returned an error');
        }
        const toolCalls = Array.isArray(finalMessage.content)
          ? finalMessage.content.filter((block) => block?.type === 'toolCall')
          : [];
        if (toolCalls.length === 0) {
          messages.push(finalMessage);
          break;
        }
        const toolResults = [];
        let needsFollowup = false;
        for (const tc of toolCalls) {
          const tcId = tc.id || `vf-${randomUUID().slice(0, 8)}`;
          if (tc.name === CALL_SAY_TOOL && streamedSayIds.has(tcId)) {
            toolResults.push({
              role: 'toolResult',
              toolCallId: tcId,
              toolName: tc.name,
              content: [textBlock('Delivered on the call.')],
              isError: false,
              timestamp: Date.now(),
            });
            continue;
          }
          const result = await toolSet.executeTool(tc.name, tc.arguments, { signal: combined, toolCallId: tcId });
          toolResults.push({
            role: 'toolResult',
            toolCallId: tcId,
            toolName: tc.name,
            content: result.content,
            isError: Boolean(result.isError),
            timestamp: Date.now(),
          });
          if (VOICE_FRONT_READONLY_SET.has(tc.name) || result.isError) {
            needsFollowup = true;
          }
        }
        // Append assistant + matching toolResults atomically so provider history stays valid.
        messages.push(finalMessage, ...toolResults);
        const terminalSpeech = turnState.said || turnState.passed;
        if (terminalSpeech && !needsFollowup) break;
        // If delegate_to_companion ran without call_say/call_pass yet, continue one step so the voice front speaks.
        if (!terminalSpeech && !needsFollowup && !turnState.delegated) break;
      }
    };

    const run = executeLoop();
    inFlight = run;
    try {
      await run;
    } finally {
      if (activeTurn === turnState) activeTurn = null;
    }
  };

  return {
    kind: 'pi',
    model: target.model,
    effort: target.effort,
    callId,
    systemPrompt: snapshot.systemPrompt,
    allowedTools: toolSet.toolNames,
    runTurn,
    noteMainUpdate,
    close,
  };
}
