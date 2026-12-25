// Reusable companion call transport, adapted from the existing Pi call bridge.
// Audio capture, STT, synthesis and playback remain the caller's capability. This bridge runs
// on the companion's own Pi conversation and emits ONLY explicit call tools, never monologue.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { companionHomeFor, landsInside, localDate, localTime, renewCapability, clearCapability, noteCompanionActivity } from "./home.mjs";
import { listCompanions } from "./registry.mjs";
import { buildEnvelope, SESSION_MESSAGE_TYPE } from "../session-link/message.mjs";

export const CALL_SAY_TOOL = "call_say";
export const CALL_PASS_TOOL = "call_pass";
export const CALL_TOOLS = Object.freeze([CALL_SAY_TOOL, CALL_PASS_TOOL]);
export const DELEGATE_TO_COMPANION_TOOL = "delegate_to_companion";
export const VOICE_FRONT_OPEN_EVENT = "rubato.call.voice-front.open";
/**
 * Tools that hand work to another session or agent. When one succeeds during a call, the call
 * hears a `handoff` event and plays its cue (harness/companion/call-agent/cues.mjs).
 */
export const CALL_HANDOFF_TOOLS = Object.freeze(["session_create", "session_send", "Agent", "AgentSend", "team_create",
  "browser_agent", "computer_use", "deep_research", "gemini_task", DELEGATE_TO_COMPANION_TOOL]);
/** Rings the person; it is not a move inside a call turn, so it is not one of CALL_TOOLS. */
export const CALL_USER_TOOL = "call_user";
/** The call service (harness/companion/call-agent/control.mjs) that rings the person's devices. */
const CALL_CONTROL = "http://127.0.0.1:18790";
export const CALL_BODY_BYTES = 256 * 1024;
/** Spoken characters per second when the call has no fully played reply to measure the voice by. */
export const DEFAULT_SPOKEN_PER_SECOND = 6;
/** How many reported cut-off call_say ids are remembered so the same cut is not noted twice. */
const NOTED_CUTS_KEPT = 200;
/**
 * The conversation's effort while a call is open, from `call.effort` in the companion's
 * settings.json. The same list and default as CALL_EFFORTS / DEFAULT_SETTINGS in
 * harness/companion/companion.mjs, its canonical home; repeated because this file also runs where
 * companion.mjs is not staged (as companionHomeFor is). `conversation` leaves the level alone.
 */
export const CALL_EFFORTS = Object.freeze(["conversation", "low", "medium", "high"]);
export const DEFAULT_CALL_EFFORT = "medium";
/**
 * Optional dedicated fast voice-call front model, from `call.voiceModel` in settings.json.
 * Mirrors VOICE_MODEL_EFFORTS / normalizeVoiceModel in harness/companion/companion.mjs.
 */
export const VOICE_MODEL_EFFORTS = Object.freeze(["low", "medium", "high"]);
export const DEFAULT_VOICE_MODEL_EFFORT = "medium";
const VOICE_MODEL_ID = /^[A-Za-z0-9][\w.-]*\/[^\s]{1,200}$/;
const INTERNAL_AGY_PREFIX = "rubato-companion-acp";
const MAX_MERGE_TURNS = 24;
const MAX_MERGE_LINE_CHARS = 240;
const MAX_MERGE_CHARS = 5000;

export function normalizeCallVoiceModel(value) {
  if (value == null || value === "" || value === "off") return null;
  const parseId = raw => {
    const model = typeof raw === "string" ? raw.trim() : "";
    if (!VOICE_MODEL_ID.test(model)) return null;
    if (model.slice(0, model.indexOf("/")).startsWith(INTERNAL_AGY_PREFIX)) return null;
    return model;
  };
  if (typeof value === "string") {
    const model = parseId(value);
    return model ? { model, effort: DEFAULT_VOICE_MODEL_EFFORT } : null;
  }
  if (typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.keys(value).some(key => key !== "model" && key !== "effort")) return null;
  const model = parseId(value.model);
  if (!model) return null;
  if (value.effort !== undefined && !VOICE_MODEL_EFFORTS.includes(value.effort)) return null;
  return { model, effort: value.effort ?? DEFAULT_VOICE_MODEL_EFFORT };
}

const clipText = (value, max) => {
  const s = String(value ?? "").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const text = value => ({ type: "text", text: value });
const voice = value => `[voice] ${value}`;
/** Characters that take time to say: not spaces, punctuation or [performance tags] the voice acts out. */
export function spokenLength(value) {
  return String(value).replace(/\[[^\]]*\]/gu, "").replace(/[\s\p{P}\p{S}]/gu, "").length;
}
/** Spoken characters per second of this voice, from replies that played to the end. */
export function spokenPerSecond(pace = []) {
  let spoken = 0, seconds = 0;
  for (const item of Array.isArray(pace) ? pace : []) {
    if (typeof item?.text !== "string" || !(item.seconds > 0)) continue;
    spoken += spokenLength(item.text); seconds += item.seconds;
  }
  return seconds >= 2 && spoken > 0 ? spoken / seconds : DEFAULT_SPOKEN_PER_SECOND;
}
/**
 * The words of `value` heard in `seconds` at `perSecond`, ending on a word boundary, or null when it
 * was heard to the end. A word the voice had not finished is not heard.
 */
export function heardPrefix(value, seconds, perSecond) {
  const budget = Math.max(0, seconds) * perSecond;
  let spoken = 0, boundary = 0, tag = false;
  for (let at = 0; at < value.length; at++) {
    const char = value[at];
    if (char === "[") tag = true;
    if (tag) { if (char === "]") tag = false; continue; }
    if (/\s/u.test(char)) { boundary = at; continue; }
    if (/[\p{P}\p{S}]/u.test(char)) continue;
    // A tag right before the unheard word was never acted out; it goes with that word.
    if (++spoken > budget) return value.slice(0, boundary).replace(/(?:\s*\[[^\]]*\])+\s*$/u, "").trimEnd();
  }
  return null;
}
/** Short tail of a heard prefix so an append-only cut note locates the cut point without repeating a long reply. */
export function cutAnchor(heard, maxChars = 48) {
  const clean = String(heard ?? "").trim();
  if (clean.length <= maxChars) return clean;
  const tail = clean.slice(-maxChars);
  const space = tail.search(/\s/u);
  return `…${(space >= 0 && space < tail.length - 4 ? tail.slice(space + 1) : tail).trimStart()}`;
}
const sameWords = value => String(value).replace(/\s+/g, " ").trim();
const optionalText = file => { try { return readFileSync(file, "utf8").trim(); } catch { return ""; } };
const messageText = message => typeof message?.content === "string" ? message.content.trim()
  : (message?.content ?? []).filter(part => part.type === "text").map(part => part.text).join("").trim();
export function samePath(left, right, platform = process.platform) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const resolver = platform === "win32" ? path.win32 : path;
  const a = resolver.resolve(left), b = resolver.resolve(right);
  return platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Only stable sentences leave a replaceable partial-JSON snapshot; decimals are not sentences. */
export function stableSentenceCut(value) {
  for (let at = 0; at < value.length; at++) {
    const char = value[at];
    if (char === "\n") return at + 1;
    if (!".!?…。！？".includes(char)) continue;
    const next = value[at + 1];
    if (next === undefined) return -1;
    if (char === "." && /\d/u.test(value[at - 1] ?? "") && /\d/u.test(next)) continue;
    if (/[\s"'”’)\]}】」』]/u.test(next)) {
      let end = at + 2;
      while (end < value.length && /[\s"'”’)\]}】」』]/u.test(value[end])) end++;
      return end;
    }
  }
  return -1;
}

export function callConfig(env = process.env) {
  return normalizeCall(JSON.parse(env.RUBATO_COMPANION_CALL || "{}"));
}

function normalizeCall(config = {}) {
  if (!config.enabled) return { enabled: false };
  const host = config.host ?? "127.0.0.1";
  const port = config.port;
  if (!LOOPBACK.has(host) || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new TypeError("A companion call needs a loopback host and a port");
  return { ...config, host, port };
}

/** Every stateful object lives in this factory, never in a shared module-global singleton. */
export function createCompanionCall(pi, { env = process.env, config = callConfig(env), onError = () => {}, registry, createVoiceFront } = {}) {
  // Direct transport callers historically supply just host and port.
  if (config.enabled === undefined) config = { ...config, enabled: true };
  const home = companionHomeFor(env);
  const bootId = randomUUID();
  let stateDir, transcriptDir, timeoutMs, effortFile;
  function configure(next) {
    config = next;
    stateDir = path.join(home, config.stateDir ?? "call");
    transcriptDir = path.join(home, config.transcriptDir ?? "call/transcripts");
    timeoutMs = Math.max(1000, config.turnTimeoutMs ?? 180_000);
    effortFile = path.join(stateDir, "effort.json");
  }
  configure(config);
  let server, ctx, active, activeVoiceTurn = null, call, starting, closed = false, briefed = false, admission = Promise.resolve();
  let briefTransport = null;
  // Delegations dispatched from a voice front to the main companion session; survives hangup so
  // late results route cleanly to chat (`reply`) when the call has already ended.
  const pendingDelegations = new Map();
  let hadPostCallReply = false;
  const isAgy = () => ctx?.model?.api === "rubato-companion-acp";
  // MCP can't terminate ACP's prompt. Its final acknowledgement isn't work, but
  // the next call input must wait for a new run rather than steer that acknowledgement.
  let closingReply = false;
  const working = () => !closingReply && ctx?.isIdle?.() === false;
  let aborting = Promise.resolve();
  let abortingGhost = false;
  let pendingGhost = null;
  let sawBeforeAgentStart = false;
  let settleWaiters = [];
  const completed = new Map();
  // Non-call tools currently executing; never abort a turn while real tool work is in flight.
  const activeTools = new Set();
  // call_say written while no heard line holds the call: after the first words of an answer, while
  // the companion keeps working. Keyed by content index; each goes out on the open call's stream.
  const between = new Map();
  // The companion's recent call_say words that played, newest last, to find the one a cut stopped.
  const spoken = [];
  // Cut-off call_say ids already reported via append-only system note, so a retried turn does not repeat it.
  const notedCuts = new Set();
  const timers = new Set();
  const safe = file => {
    if (!landsInside(home, file)) throw new Error("Call state must stay inside its companion home");
    return file;
  };
  function writeJson(file, value, exclusive = false) {
    safe(file); mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    if (exclusive) return writeFileSync(file, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
    const temporary = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(value) + "\n", { mode: 0o600 });
    renameSync(temporary, file);
  }
  const ledgerFile = id => path.join(stateDir, "turns", `${createHash("sha256").update(id).digest("hex")}.json`);
  // The level the conversation had before a call lowered it. It is on disk so an engine that stops
  // mid-call puts the level back when this conversation starts again.
  function callEffort() {
    try {
      const effort = JSON.parse(readFileSync(path.join(home, "settings.json"), "utf8"))?.call?.effort;
      return CALL_EFFORTS.includes(effort) ? effort : DEFAULT_CALL_EFFORT;
    } catch { return DEFAULT_CALL_EFFORT; }
  }
  function callVoiceModel() {
    try {
      const raw = JSON.parse(readFileSync(path.join(home, "settings.json"), "utf8"))?.call?.voiceModel;
      return normalizeCallVoiceModel(raw);
    } catch { return null; }
  }
  function openDelegations(callId) {
    return [...pendingDelegations.values()].filter(item =>
      (!callId || item.callId === callId) && !item.spokenInCall && !item.sentToChat && item.status !== "failed");
  }
  function buildVoiceCallEndSummary(current) {
    const seconds = Math.max(1, Math.round((Date.now() - current.startedAt) / 1000));
    const userLabel = config.userLabel || "user";
    const companionLabel = config.companionLabel || env.RUBATO_COMPANION_TITLE || "companion";
    const lines = [`[voice] 통화 종료 (약 ${seconds}초)`];
    const log = current.voiceLog.filter(item => typeof item?.text === "string" && item.text.trim());
    if (log.length > 0) {
      const kept = log.slice(-MAX_MERGE_TURNS);
      const omitted = log.length - kept.length;
      lines.push("통화 대화 기록:");
      if (omitted > 0) lines.push(`- (앞선 ${omitted}개 발화 생략)`);
      for (const item of kept) {
        const who = item.role === "user" ? userLabel : companionLabel;
        const tag = item.fromMain ? " (본체 발화)" : "";
        lines.push(`- ${who}${tag}: ${clipText(item.text.replace(/\s+/g, " "), MAX_MERGE_LINE_CHARS)}`);
      }
    }
    if (current.delegations.length > 0) {
      lines.push("통화 중 위임 작업:");
      for (const item of current.delegations) {
        const state = item.spokenInCall ? "통화 중 전달 완료"
          : item.sentToChat ? "채팅 전달 완료"
          : item.status === "failed" ? "실패"
          : "진행 중";
        lines.push(`- [${item.id}] (${state}) ${clipText(item.task, 160)}`);
      }
      if (current.delegations.some(item => !item.spokenInCall && !item.sentToChat && item.status !== "failed")) {
        lines.push("진행 중인 위임 작업이 끝나면 통화가 이미 종료됐으니 결과를 채팅(`reply`)으로 자연스럽게 전해줘.");
      }
    }
    if (config.recordTranscripts !== false) {
      lines.push(`전체 녹취: ${path.join(transcriptDir, `${localDate()}.md`)}`);
    }
    return clipText(lines.join("\n"), MAX_MERGE_CHARS);
  }
  function handleDelegation(originCall, { task, context, urgency } = {}) {
    const trimmedTask = typeof task === "string" ? task.trim() : "";
    if (!trimmedTask) throw new Error("task is required");
    const id = `del-${randomUUID().slice(0, 8)}`;
    const delegation = {
      id,
      callId: originCall.id,
      task: trimmedTask,
      context: typeof context === "string" ? context.trim() : "",
      urgency: urgency === "urgent" ? "urgent" : "normal",
      createdAt: Date.now(),
      status: "dispatched",
      spokenInCall: false,
      sentToChat: false,
    };
    originCall.delegations.push(delegation);
    pendingDelegations.set(id, delegation);
    while (pendingDelegations.size > 20) pendingDelegations.delete(pendingDelegations.keys().next().value);
    if (call === originCall) callEvent({ t: "handoff", tool: DELEGATE_TO_COMPANION_TOOL });

    const userLabel = config.userLabel || "user";
    const companionLabel = config.companionLabel || env.RUBATO_COMPANION_TITLE || "companion";
    const recent = originCall.voiceLog.slice(-6).map(item =>
      `- ${item.role === "user" ? userLabel : companionLabel}: ${clipText(item.text.replace(/\s+/g, " "), 200)}`);
    const promptLines = [
      `[voice] 실시간 통화 중 위임된 요청 (${id})`,
      `요청: ${trimmedTask}`,
      ...(delegation.context ? [`추가 맥락: ${delegation.context}`] : []),
      ...(recent.length ? ["방금 통화 흐름:", ...recent] : []),
      "통화가 아직 열려 있을 때 결과나 중요한 진행이 나오면 `call_say`로 자연스럽게 짧게 말해줘.",
      "통화가 이미 끝났거나 링크·상세 정리가 필요하면 `reply`로 채팅에 자연스럽게 남겨줘.",
    ];
    const delegationText = promptLines.join("\n");
    const messageId = randomUUID();
    const busy = ctx?.isIdle?.() === false;
    let status = "started";
    if (busy) {
      if (isAgy()) {
        const liveSteer = { text: delegationText, messageId, accepted: false };
        pi.events?.emit?.("rubato.acp.steer", liveSteer);
        if (liveSteer.accepted) {
          system(delegationText, { triggerTurn: false, messageId });
          status = "steered";
        } else {
          // `deliverAs: "followUp"` runs right after the active turn settles (`agent.followUp`),
          // whereas `deliverAs: "nextTurn"` would stall until an unrelated future user prompt().
          system(delegationText, { triggerTurn: true, deliverAs: "followUp", messageId });
          status = "queued";
        }
      } else {
        system(delegationText, { triggerTurn: true, deliverAs: "steer", messageId });
        status = "steered";
      }
    } else {
      system(delegationText, { triggerTurn: true, messageId });
    }
    return { id, status };
  }
  function startVoiceFront(current) {
    const abort = new AbortController();
    current.voiceFrontAbort = abort;
    const req = {
      callId: current.id,
      voiceModel: current.voiceModel,
      config,
      env,
      onDelegate: payload => handleDelegation(current, payload),
      onError,
      signal: abort.signal,
    };
    let promise = null;
    if (typeof createVoiceFront === "function") {
      promise = Promise.resolve().then(() => createVoiceFront(req));
    } else if (typeof pi.events?.emit === "function") {
      pi.events.emit(VOICE_FRONT_OPEN_EVENT, req);
      if (req.promise) promise = Promise.resolve(req.promise);
    }
    if (!promise) {
      current.voiceFrontFailed = true;
      return;
    }
    current.voiceFrontPromise = promise.then(front => {
      if (!front || typeof front.runTurn !== "function") {
        current.voiceFrontFailed = true;
        return null;
      }
      if (call !== current || closed || abort.signal.aborted) {
        try { front.close?.(); } catch (error) { onError(error); }
        return null;
      }
      current.voiceFront = front;
      current.usedVoiceFront = true;
      return front;
    }, error => {
      if (call === current && !abort.signal.aborted) {
        current.voiceFrontFailed = true;
        onError(error);
      }
      return null;
    });
  }
  async function resolveVoiceFront(current) {
    if (!current || !current.voiceModel || current.voiceFrontFailed) return null;
    if (current.voiceFront) return current.voiceFront;
    if (!current.voiceFrontPromise) return null;
    const front = await current.voiceFrontPromise;
    if (call !== current || closed) return null;
    return front;
  }
  function restoreEffort() {
    if (isAgy()) return;
    let saved;
    try { saved = JSON.parse(readFileSync(safe(effortFile), "utf8")); } catch { return; }
    try {
      // A level the person picked during the call stays; only the call's own level is undone.
      if (typeof saved?.restoreTo === "string" && (!saved.during || pi.getThinkingLevel() === saved.during))
        pi.setThinkingLevel(saved.restoreTo);
    } catch (error) { onError(error); }
    rmSync(effortFile, { force: true });
  }
  function enterCallEffort() {
    // Changing Gemini's thought level in either direction invalidates its cached prefix.
    if (isAgy()) return;
    const level = callEffort();
    if (level === "conversation") return;
    try {
      const before = pi.getThinkingLevel();
      if (!before || before === level) return;
      writeJson(effortFile, { restoreTo: before });
      pi.setThinkingLevel(level);
      writeJson(effortFile, { restoreTo: before, during: pi.getThinkingLevel() });
    } catch (error) { onError(error); }
  }
  function transcript(role, value) {
    if (config.recordTranscripts === false || !value.trim()) return;
    try {
      const file = safe(path.join(transcriptDir, `${localDate()}.md`));
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      appendFileSync(file, `- ${localTime()} ${role}: ${value.replace(/\n+/g, " ").trim()}\n`, { mode: 0o600 });
    } catch (error) { onError(error); }
  }
  function system(value, { triggerTurn = false, messageId = randomUUID(), deliverAs } = {}) {
    const details = { v: 1, messageId, kind: "wake", what: "call",
      from: { sessionId: "rubato", title: "Rubato", cwd: "" }, text: value };
    pi.sendMessage({ customType: SESSION_MESSAGE_TYPE, content: buildEnvelope(details), details, display: false },
      { triggerTurn, ...(deliverAs ? { deliverAs } : {}) });
    return messageId;
  }
  function event(turn, value) {
    try { if (!turn.closed && !turn.response.destroyed) turn.response.write(JSON.stringify(value) + "\n"); }
    catch (error) { onError(error); }
  }
  function finish(turn, reason, status = "completed") {
    if (turn.closed) return;
    if (active === turn) active = undefined;
    if (activeVoiceTurn === turn) activeVoiceTurn = null;
    clearTimeout(turn.timer);
    const result = reason ? { t: "error", message: reason }
      : { t: "done", text: turn.said.trim(), source: turn.said.trim() ? CALL_SAY_TOOL
        : turn.passed ? CALL_PASS_TOOL : "none",
        toolsBeforeSay: turn.toolsBeforeSay };
    event(turn, result);
    turn.closed = true;
    if (turn.said.trim() && turn.sayId) noteSpoken(turn.sayId, turn.said);
    if (turn.said.trim()) transcript(config.companionLabel || env.RUBATO_COMPANION_TITLE || "companion", turn.said.trim());
    if (turn.said.trim() && turn.voiceFrontCall) {
      turn.voiceFrontCall.voiceLog.push({ role: "companion", text: turn.said.trim(), at: Date.now() });
    }
    try { writeJson(turn.file, { ...turn.receipt, status, result, endedAt: Date.now() }); } catch (error) { onError(error); }
    turn.response.end();
  }
  /**
   * Only a pure, unspoken reply turn that started a fresh idle run (ownsRun) and has not finished
   * its assistant message or started any non-call tool may be aborted when the call client cancels
   * it (e.g. a late STT fragment superseded 250ms after commit). Steered turns inside ongoing work,
   * active tools, already-spoken replies and post-message teardown are never aborted.
   */
  function canAbortGhost(turn) {
    return Boolean(
      turn && (turn.kind === "reply" || turn.kind === "opportunity") && turn.ownsRun && !turn.assistantDone && !turn.said.trim()
      && turn.toolsBeforeSay.length === 0 && activeTools.size === 0
      && typeof ctx?.abort === "function"
      && (!turn.armed || ctx?.isIdle?.() === false)
    );
  }
  function waitForAgentSettle(limitMs = timeoutMs) {
    let releaseWait;
    const settled = new Promise(resolve => { releaseWait = resolve; });
    const finishWait = () => { clearTimeout(timer); releaseWait(); };
    const timer = setTimeout(() => {
      settleWaiters = settleWaiters.filter(fn => fn !== finishWait);
      releaseWait();
    }, limitMs);
    timer.unref?.();
    settleWaiters.push(finishWait);
    return { settled, finishWait };
  }
  function triggerAbortNow(wait) {
    return Promise.resolve().then(() => ctx.abort("system")).then(() => {
      if (ctx?.isIdle?.() !== false) {
        settleWaiters = settleWaiters.filter(fn => fn !== wait.finishWait);
        wait.finishWait();
        abortingGhost = false;
      }
      return wait.settled;
    }).catch(onError);
  }
  function abortGhost(turn) {
    if (!canAbortGhost(turn)) return false;
    abortingGhost = true;
    if (!turn.armed) {
      // Cancelled while before_agent_start hooks are still running: hold the next turn until this
      // prompt enters message_start (where it is aborted immediately) and the run settles.
      let releaseOuter;
      const outer = new Promise(resolve => { releaseOuter = resolve; });
      const entryWaitMs = Math.min(timeoutMs, config.pendingGhostTimeoutMs ?? 5_000);
      const finishEntry = () => { clearTimeout(entryTimer); releaseOuter(); };
      const entryTimer = setTimeout(() => {
        if (pendingGhost?.messageId !== turn.messageId) return;
        pendingGhost = null;
        abortingGhost = false;
        releaseOuter();
      }, entryWaitMs);
      entryTimer.unref?.();
      pendingGhost = { kind: turn.kind, prompt: turn.prompt, messageId: turn.messageId, entryTimer, releaseOuter, finishEntry };
      aborting = aborting.then(() => outer);
      return true;
    }
    const wait = waitForAgentSettle(timeoutMs);
    const run = triggerAbortNow(wait);
    aborting = aborting.then(() => run);
    return true;
  }
  function endCall() {
    if (!call) return false;
    const current = call; call = undefined; briefed = false; briefTransport = null;
    clearInterval(current.timer);
    try { clearCapability("call", current.owner, env); } catch (error) { onError(error); }
    try { current.voiceFrontAbort?.abort(); } catch (error) { onError(error); }
    try { current.voiceFront?.close?.(); } catch (error) { onError(error); }
    current.voiceFront = null;
    // Hanging up ends what the call hears, not what the companion is doing.
    if (activeVoiceTurn) {
      const vt = activeVoiceTurn;
      finish(vt, "call ended", "interrupted");
      try { vt.abortController?.abort(); } catch (error) { onError(error); }
    }
    if (active) finish(active, "call ended", "interrupted");
    between.clear();
    if (current.enteredEffort) restoreEffort();
    try {
      if (current.usedVoiceFront) {
        // Persist append-only call summary without `deliverAs: "nextTurn"` so Pi flushes it to
        // sessionManager cleanly at turn end (`_pendingCustomMessages`) even mid-delegation.
        system(buildVoiceCallEndSummary(current));
      } else {
        system(`[voice] 통화 종료 (약 ${Math.max(1, Math.round((Date.now() - current.startedAt) / 1000))}초)`,
          ctx?.isIdle?.() === false ? { deliverAs: "nextTurn" } : {});
      }
    } catch (error) { onError(error); }
    current.response.end();
    // Finish the HTTP acknowledgement before closing the old port.
    if (registry && !closed) setImmediate(refresh);
    return true;
  }
  /** The sentences of a growing call_say text that are new and stable; all the rest when final. */
  function newSentences(held, value, final) {
    held.latest = value;
    const sentences = [];
    if (!value.startsWith(held.committed)) return sentences;
    for (;;) {
      const pending = value.slice(held.committed.length);
      const cut = final ? pending.length : stableSentenceCut(pending);
      if (cut <= 0) return sentences;
      const sentence = pending.slice(0, cut);
      held.committed += sentence; sentences.push(sentence);
      if (final) return sentences;
    }
  }
  function commit(turn, index, value, final) {
    const held = turn.seen.get(index) ?? { committed: "", latest: "" };
    turn.seen.set(index, held);
    for (const sentence of newSentences(held, value, final)) {
      turn.said += sentence;
      event(turn, { t: "delta", text: sentence });
    }
  }
  function noteSpoken(id, value) {
    spoken.push({ id, text: value });
    if (spoken.length > 20) spoken.shift();
  }
  /**
   * The person cut in: returns an append-only system note describing how far the companion's last
   * call_say was heard, without mutating past messages (preserving the prompt cache).
   */
  function cutNoteFor(cut) {
    const said = sameWords(cut?.said ?? "");
    if (!said || !(cut.heardSeconds >= 0)) return null;
    const head = said.slice(0, 24);
    const words = [...spoken].reverse().find(item => sameWords(item.text).startsWith(head));
    if (!words || notedCuts.has(words.id)) return null;
    const heard = heardPrefix(words.text.trim(), cut.heardSeconds, spokenPerSecond(cut.pace));
    if (heard === null) return null;
    notedCuts.add(words.id);
    while (notedCuts.size > NOTED_CUTS_KEPT) notedCuts.delete(notedCuts.values().next().value);
    if (!heard) return "[voice] 직전 네 말은 거의 들리기 전에 사용자가 끼어들어 끊겼어.";
    return `[voice] 직전 네 말은 "${cutAnchor(heard)}"까지 들린 시점에 사용자가 끼어들어 끊겼어.`;
  }
  function callEvent(value) {
    try { if (call && !call.response.destroyed) call.response.write(JSON.stringify(value) + "\n"); }
    catch (error) { onError(error); }
  }
  /**
   * Words between heard lines go out on the open call's stream as `say` sentences and a `say_end`,
   * the call client plays them as they come. Returns whether a call was open to carry them.
   */
  function sayBetween(index, value, final, id) {
    if (!call) return false;
    let held = between.get(index);
    if (!held) { held = { sayId: randomUUID(), committed: "", latest: "" }; between.set(index, held); }
    for (const text of newSentences(held, value, final)) callEvent({ t: "say", sayId: held.sayId, text });
    if (!final) return true;
    between.delete(index);
    callEvent({ t: "say_end", sayId: held.sayId });
    if (held.committed.trim() && id) noteSpoken(id, held.committed);
    if (held.committed.trim()) transcript(config.companionLabel || env.RUBATO_COMPANION_TITLE || "companion", held.committed.trim());
    if (held.committed.trim() && call?.usedVoiceFront) {
      const spokenText = held.committed.trim();
      call.voiceLog.push({ role: "companion", text: spokenText, at: Date.now(), fromMain: true });
      try { call.voiceFront?.noteMainUpdate?.(spokenText); } catch (error) { onError(error); }
      call.hadMainSpeech = true;
      if (!working()) {
        for (const item of openDelegations(call.id)) {
          item.spokenInCall = true;
          item.status = "completed";
        }
      }
    }
    authorize(id, CALL_SAY_TOOL);
    return true;
  }
  function authorize(id, name) {
    if (!id) return;
    completed.set(id, name);
    const timer = setTimeout(() => { completed.delete(id); timers.delete(timer); }, 30_000);
    timer.unref?.(); timers.add(timer);
  }
  function completeTool(turn, name, args, id, index = 0) {
    if (name === CALL_SAY_TOOL) {
      if (typeof args?.text !== "string" || !args.text.trim()) return false;
      commit(turn, index, args.text, true);
      turn.sayId = id;
    } else if (name === CALL_PASS_TOOL) {
      turn.passed = true;
    } else {
      return false;
    }
    authorize(id, name); finish(turn); return true;
  }
  function brief(transport) {
    const own = optionalText(config.briefFile);
    const tone = optionalText(config.voiceToneFile);
    return [own || [
      "[통화 시작] 사용자가 목소리로 이 대화에 말을 걸고 있어.",
      "`call_say`에 넣은 말만 통화로 나가. 평문은 혼잣말이고 앱·텔레그램 답장과 통화는 별개야.",
      "통화가 열려 있는 동안 말하고, 도구로 일하다가, 또 말해도 돼. 일하는 중에 들어온 사용자 말은 채팅처럼 하던 일 사이에 끼어 와.",
      transport === "qwen" ? "음성 계층이 말차례와 끼어들기를 맡아. 네 말은 안전한 차례에 재생돼."
        : "완성한 문장부터 사용자의 스피커로 나가. 소리로 자연스럽게 들릴 문장으로 말해.",
      "사용자가 네 말 중간에 끼어들면 다음 말 위에 어디까지 들렸는지 표시돼.",
      // How a companion keeps a call going and what it does with a quiet line is its own, in its
      // voice tone file (config.voiceToneFile) or its prompt; said here too, it pushed twice.
    ].join("\n"), tone].filter(Boolean).join("\n\n");
  }
  async function body(request) {
    const parts = []; let size = 0;
    for await (const part of request) {
      size += part.length;
      if (size > CALL_BODY_BYTES) throw Object.assign(new Error("request body too large"), { status: 413 });
      parts.push(part);
    }
    try { return JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"); }
    catch { throw Object.assign(new Error("invalid JSON"), { status: 400 }); }
  }
  const json = (response, status, value) => {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(value));
  };
  const stream = response => {
    response.socket?.setNoDelay(true);
    response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
    response.flushHeaders();
  };
  async function handle(request, response) {
    try {
      if (config.token && request.headers.authorization !== `Bearer ${config.token}`) return json(response, 401, { error: "unauthorized" });
      const url = new URL(request.url, "http://local");
      if (request.method === "GET" && url.pathname === "/call/health") {
        const health = { ok: true, runtime: "pi", sessionId: ctx?.sessionManager?.getSessionId?.(),
          model: ctx?.model?.id, contextTokens: ctx?.getContextUsage?.()?.tokens,
          busy: Boolean(active || activeVoiceTurn) || working(), briefed, briefTransport,
          ...(call?.voiceModel ? { voiceModel: call.voiceModel } : {}) };
        if (url.searchParams.get("watch") !== "1") return json(response, 200, health);
        const id = url.searchParams.get("callId")?.trim();
        if (!id) return json(response, 422, { error: "callId is required" });
        endCall(); stream(response);
        const vm = callVoiceModel();
        call = {
          id, owner: randomUUID(), response, startedAt: Date.now(),
          voiceModel: vm, usedVoiceFront: false, voiceFront: null, voiceFrontPromise: null,
          voiceFrontAbort: null, voiceFrontFailed: false, voiceLog: [], delegations: [], enteredEffort: false,
          hadMainSpeech: false,
        };
        renewCapability("call", call.owner, { env });
        if (vm) {
          startVoiceFront(call);
        } else {
          enterCallEffort();
          call.enteredEffort = true;
        }
        response.write(JSON.stringify({ ...health, callId: id, ...(vm ? { voiceModel: vm } : {}) }) + "\n");
        const current = call;
        current.timer = setInterval(() => {
          try {
            renewCapability("call", current.owner, { env });
            if (!current.response.destroyed) current.response.write(JSON.stringify({ t: "heartbeat", at: Date.now() }) + "\n");
          }
          catch (error) { onError(error); if (call === current) endCall(); }
        }, 45_000);
        current.timer.unref?.();
        response.on("close", () => { if (call === current) endCall(); });
        return;
      }
      if (request.method !== "POST") return json(response, 404, { error: "not found" });
      const input = await body(request);
      if (url.pathname === "/call/end") return json(response, 200,
        { ok: true, ended: !input.callId || input.callId === call?.id ? endCall() : false });
      if (url.pathname === "/call/cancel") {
        if (activeVoiceTurn && input.turnId && activeVoiceTurn.clientId === input.turnId) {
          const vt = activeVoiceTurn;
          const shouldAbort = !vt.said.trim() && vt.toolsBeforeSay.length === 0;
          finish(vt, "cancelled by call client", "interrupted");
          if (shouldAbort) try { vt.abortController?.abort(); } catch (error) { onError(error); }
          return json(response, 200, { ok: true, cancelled: true });
        }
        const turn = active;
        const cancelled = Boolean(turn && input.turnId && turn.clientId === input.turnId);
        if (cancelled) {
          const shouldAbort = canAbortGhost(turn);
          finish(turn, "cancelled by call client", "interrupted");
          if (shouldAbort) abortGhost(turn);
        }
        return json(response, 200, { ok: true, cancelled });
      }
      const opportunity = url.pathname === "/call/opportunity";
      if (!opportunity && !["/call/turn", "/call/qwen-turn"].includes(url.pathname)) return json(response, 404, { error: "not found" });
      const heard = typeof input.text === "string" ? input.text.trim() : "";
      const cut = !opportunity && input.cut && typeof input.cut === "object" ? input.cut : null;
      if (!opportunity && !heard) return json(response, 422, { error: "text is required" });
      await aborting;
      const front = await resolveVoiceFront(call);
      if (opportunity && (!call || (front ? Boolean(activeVoiceTurn) : (Boolean(active) || working()))))
        return json(response, 409, { error: "no idle active call for an opportunity" });
      const clientId = typeof input.turnId === "string" && input.turnId.trim() ? input.turnId.trim() : randomUUID();
      const file = safe(ledgerFile(clientId));
      let receipt;
      try { receipt = JSON.parse(readFileSync(file, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
      const digest = createHash("sha256").update(`${opportunity}:${heard}:${JSON.stringify(cut)}`).digest("hex");
      if (receipt) {
        if (receipt.digest !== digest) return json(response, 409, { error: "turnId was already used for different input" });
        // Speech already emitted cannot be unspoken. Reconnection never repeats that human turn
        // or replays its audible text, even if the process ended before the last receipt.
        stream(response);
        response.end(JSON.stringify({ t: "done", text: "", source: "none", duplicate: true,
          previousStatus: receipt.bootId === bootId ? receipt.status : "interrupted" }) + "\n");
        return;
      }
      // Cancel the superseded turn; abort only if it is still a pure, unspoken ghost generation.
      if (activeVoiceTurn) {
        const prevVoice = activeVoiceTurn;
        const shouldAbort = !prevVoice.said.trim() && prevVoice.toolsBeforeSay.length === 0;
        finish(prevVoice, "superseded by a new call turn", "interrupted");
        if (shouldAbort) try { prevVoice.abortController?.abort(); } catch (error) { onError(error); }
      }
      if (active) {
        const previous = active;
        const shouldAbort = canAbortGhost(previous);
        finish(previous, "superseded by a new call turn", "interrupted");
        if (shouldAbort) { abortGhost(previous); await aborting; }
      }
      const transport = url.pathname === "/call/qwen-turn" ? "qwen" : "standard";
      const messageId = randomUUID();
      const prompt = opportunity ? [
        "[voice] 통화는 열려 있고 사용자는 조용해.",
        typeof input.reason === "string" && input.reason.trim() ? `상황: ${input.reason.slice(0, 500)}` : "",
        "할 말이 있으면 call_say, 지금은 조용히 두는 게 맞으면 call_pass. 평문은 소리로 나가지 않아.",
      ].filter(Boolean).join("\n") : voice(heard);
      receipt = { clientId, digest, bootId, status: "running", sessionId: ctx?.sessionManager?.getSessionId?.(), startedAt: Date.now() };
      writeJson(file, receipt, true);
      stream(response);
      if (front) {
        const currentCall = call;
        const abortController = new AbortController();
        const turn = {
          clientId, file, receipt, messageId, prompt, kind: opportunity ? "opportunity" : "reply",
          ownsRun: false, startedOwnRun: false, assistantDone: false, response, closed: false, armed: true,
          said: "", seen: new Map(), toolsBeforeSay: [], abortController, voiceFrontCall: currentCall,
        };
        activeVoiceTurn = turn;
        turn.timer = setTimeout(() => {
          if (activeVoiceTurn === turn) {
            finish(turn, "call turn timed out", "interrupted");
            try { abortController.abort(); } catch (error) { onError(error); }
          }
        }, timeoutMs);
        response.on("close", () => {
          if (activeVoiceTurn !== turn) return;
          const shouldAbort = !turn.said.trim() && turn.toolsBeforeSay.length === 0;
          finish(turn, undefined, "interrupted");
          if (shouldAbort) try { abortController.abort(); } catch (error) { onError(error); }
        });
        const cutNote = !opportunity && cut ? cutNoteFor(cut) : null;
        if (!opportunity) {
          noteCompanionActivity({ env });
          transcript(config.userLabel || "user", heard);
          currentCall.voiceLog.push({ role: "user", text: heard, at: Date.now() });
        }
        void front.runTurn({
          prompt,
          cutNote,
          opportunity,
          transport,
          turnId: clientId,
          signal: abortController.signal,
          callbacks: {
            onThinking: (kind, contentIndex) => {
              if (activeVoiceTurn === turn && !turn.closed) eventTiming(turn, kind, { contentIndex });
            },
            onSayDelta: (index, value) => {
              if (activeVoiceTurn !== turn || turn.closed) return;
              if (!turn.firstChar) { turn.firstChar = true; eventTiming(turn, "call_say_first_char"); }
              commit(turn, index, value, false);
            },
            onSayFinal: (index, value, id) => {
              if (activeVoiceTurn !== turn || turn.closed) return;
              if (!turn.firstChar) { turn.firstChar = true; eventTiming(turn, "call_say_first_char"); }
              commit(turn, index, value, true);
              turn.sayId = id;
            },
            onPass: () => {
              if (activeVoiceTurn === turn && !turn.closed) turn.passed = true;
            },
            onToolStart: (toolName, toolCallId) => {
              if (activeVoiceTurn !== turn || turn.closed) return;
              turn.toolsBeforeSay.push(toolName);
              callEvent({ t: "work", busy: true });
              eventTiming(turn, "tool_execution_start", { toolName, toolCallId });
            },
            onToolEnd: (toolName, toolCallId, isError) => {
              if (activeVoiceTurn !== turn || turn.closed) return;
              eventTiming(turn, "tool_execution_end", { toolName, toolCallId, ...(isError ? { isError: true } : {}) });
            },
          },
        }).then(() => {
          if (activeVoiceTurn === turn && !working()) callEvent({ t: "work", busy: false });
          if (activeVoiceTurn === turn && !turn.closed) {
            for (const [index, held] of turn.seen) commit(turn, index, held.latest, true);
            finish(turn);
          }
        }, error => {
          if (activeVoiceTurn === turn && !working()) callEvent({ t: "work", busy: false });
          if (activeVoiceTurn === turn && !turn.closed) {
            onError(error);
            finish(turn, error?.message || "voice front turn failed", "interrupted");
          }
        });
        return;
      }
      const turn = { clientId, file, receipt, messageId, prompt, kind: opportunity ? "opportunity" : "reply",
        ownsRun: false, startedOwnRun: false, assistantDone: false, response, closed: false, armed: false, said: "", seen: new Map(), toolsBeforeSay: [] };
      active = turn;
      turn.timer = setTimeout(() => { if (active === turn) finish(turn, "call turn timed out", "interrupted"); }, timeoutMs);
      response.on("close", () => {
        if (active !== turn) return;
        const shouldAbort = canAbortGhost(turn);
        finish(turn, undefined, "interrupted");
        if (shouldAbort) abortGhost(turn);
      });
      const dispatch = () => {
        const busy = ctx?.isIdle?.() === false;
        const live = isAgy() && busy;
        turn.ownsRun = !busy;
        const note = (value, steer = false) => {
          const id = system(value, steer && busy && !live ? { triggerTurn: true, deliverAs: "steer" } : {});
          if (live) (turn.notes ??= []).push({ text: value, messageId: id });
        };
        if (!briefed) { note(brief(transport)); briefed = true; }
        briefTransport = transport;
        if (opportunity) system(prompt, { messageId, triggerTurn: true, deliverAs: "steer" });
        else {
          const cutNote = cut ? cutNoteFor(cut) : null;
          if (cutNote) note(cutNote, true);
          noteCompanionActivity({ env });
          transcript(config.userLabel || "user", heard);
          pi.sendUserMessage(prompt, { deliverAs: "steer" });
        }
      };
      if (closingReply) turn.dispatch = dispatch;
      else dispatch();
    } catch (error) {
      onError(error);
      if (active?.response === response) finish(active, error.message, "interrupted");
      else if (activeVoiceTurn?.response === response) finish(activeVoiceTurn, error.message, "interrupted");
      else if (!response.headersSent) json(response, error.status ?? 500, { error: error.message });
      else response.end();
    }
  }
  pi.events?.on("rubato.acp.user-steer", live => {
    const turn = active;
    if (turn?.kind !== "reply" || live.text !== turn.prompt || !isAgy()) return;
    live.notes = turn.notes;
    live.accepted = async absorbed => {
      turn.ownsRun = false;
      const accepted = await absorbed.catch(() => false);
      if (active !== turn) return;
      if (accepted) turn.armed = true;
      else finish(turn, "Call input was not accepted by Antigravity", "interrupted");
    };
  });
  function delivered(name) {
    const result = name === CALL_PASS_TOOL ? "Passed silently on the call." : "Delivered on the call.";
    if (isAgy() && !activeTools.size && !call?.usedVoiceFront) {
      closingReply = true;
      callEvent({ t: "work", busy: false });
      return { terminate: true, content: [text(`${result} End this turn now without further text or tool calls.`)] };
    }
    return { terminate: true, content: [text(result)] };
  }
  const tools = [];
  function register(name, properties, required, description) {
    tools.push({ name, label: name === CALL_SAY_TOOL ? "Speak on the call" : "Yield the call",
      exposure: "direct", description,
      parameters: { type: "object", additionalProperties: false, properties, required },
      async execute(id, args) {
        if (closingReply) return { isError: true, content: [text("Call turn already complete. End this turn now.")] };
        if (completed.get(id) === name) {
          completed.delete(id);
          return delivered(name);
        }
        const turn = active;
        // The person spoke again while another step was running: their newer line is queued behind
        // this step and its turn listens once that line enters. Words written before it answer only
        // the older line, which the call client already cancelled, so they stay unspoken.
        if (turn?.kind === "reply" && !turn.armed) {
          if (name === CALL_PASS_TOOL)
            return { content: [text("Passed silently; the person's newer line comes in right after this.")] };
          return { isError: true, content: [text("Not spoken: the person kept talking, and their newer line comes in right after this. Answer that line with call_say; it can carry what you meant to say here.")] };
        }
        // Between heard lines a call_say goes straight out while the call is open. The stream
        // usually carried it already; this covers a model whose stream showed no tool call.
        if (!turn && name === CALL_SAY_TOOL) {
          if (abortingGhost) return { isError: true, content: [text("Not spoken: this voice turn was cancelled.")] };
          if (typeof args?.text !== "string" || !args.text.trim()) return { isError: true, content: [text("Nothing to say.")] };
          if (!sayBetween(`run:${id}`, args.text, true, null)) {
            const hadDelegation = openDelegations().length > 0;
            return { isError: true, content: [text(hadDelegation
              ? "The call has already ended, so nothing was spoken. Deliver this update to the user in chat with reply instead."
              : "No call is open, so nothing was spoken.")] };
          }
          return delivered(name);
        }
        if (!turn && name === CALL_PASS_TOOL) {
          if (!call) return { isError: true, content: [text("No call is open.")] };
          return delivered(name);
        }
        if (!turn || !turn.armed || !completeTool(turn, name, args, id))
          return { isError: true, content: [text("No matching call turn is listening for this action.")] };
        completed.delete(id);
        return delivered(name);
      } });
  }
  register(CALL_SAY_TOOL, { text: { type: "string", minLength: 1 } }, ["text"],
    "Speak on this conversation's live call. Only words passed here reach the speaker; plain text stays private. Complete sentences stream as you write—no markdown or lists. Ends the turn when called alone; pair with other tools to speak and keep working.");
  register(CALL_PASS_TOOL, {}, [],
    "Yield this call turn silently with no speech and end the turn.");
  const RING_RESULTS = {
    active: "They picked up. The call is open, and you get the first turn to speak in a moment.",
    declined: "They declined the call.",
    missed: "No answer. The call was missed.",
  };
  tools.push({ name: CALL_USER_TOOL, label: "Call the person",
    searchKeywords: ["call", "phone", "ring", "voice", "전화", "통화", "걸기"],
    description: "Ring the person for a live voice call, on their phone and desktop at once. Call whenever a voice call is what you want; the timing is yours. Waits while it rings and returns whether they picked up, declined or missed it. When they pick up you speak first.",
    parameters: { type: "object", additionalProperties: false, required: ["reason"],
      properties: { reason: { type: "string", minLength: 1, description: "Why you are calling, for your own opening line." } } },
    async execute(_id, args, signal) {
      if (!config.enabled || closed) return { isError: true, content: [text("Calls are disabled.")] };
      const companion = env.RUBATO_COMPANION_ID || "segno";
      let answer;
      try {
        const response = await fetch(`${env.RUBATO_CALL_CONTROL || CALL_CONTROL}/ring`, { method: "POST", signal,
          headers: { "content-type": "application/json" }, body: JSON.stringify({ companion, reason: String(args?.reason ?? "") }) });
        answer = await response.json();
        if (!response.ok) return { isError: true, content: [text(`Could not ring: ${answer.error ?? response.status}`)] };
      } catch (error) {
        return { isError: true, content: [text(`Could not ring: the call service is not running (${error.message})`)] };
      }
      const result = RING_RESULTS[answer.status] ?? `The call ended as ${answer.status}.`;
      // Ending the turn on a pickup frees the conversation for the opening the call worker asks for.
      return { ...(answer.status === "active" ? { terminate: true } : {}), content: [text(result)] };
    } });
  let registered = false;
  function installTools() {
    if (registered) return;
    for (const tool of tools) pi.registerTool(tool);
    registered = true;
  }
  if (config.enabled) installTools();
  let polling, revision, bindError, admitting = 0;
  function listen() {
    if (!config.enabled || server?.listening || starting || closed) return starting;
    starting = new Promise(resolve => {
      server = createServer((request, response) => {
        response.on("error", onError);
        if (request.method === "POST") {
          admitting++;
          admission = admission.then(() => handle(request, response)).catch(onError).finally(() => { admitting--; });
        }
        else void handle(request, response);
      });
      server.on("error", error => {
        // Another listener may still be finishing a call on this port. Retry without repeating alerts.
        if (bindError !== error.message) {
          bindError = error.message;
          onError(error);
          ctx?.ui?.notify?.(`Call bridge: ${error.message}`, "error");
        }
        resolve();
      });
      server.listen(config.port, config.host, () => { bindError = undefined; resolve(); });
    }).finally(() => { starting = undefined; });
    return starting;
  }
  async function dropListener() {
    if (server?.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  // A registry write replaces the file. Keep a call on its original port and credentials until
  // its watch stream and the last in-flight turn are both done. Never restart its Pi conversation.
  let updating;
  async function reconcile() {
    if (!registry || !ctx || closed || starting || call || active || admitting || abortingGhost) return;
    const stat = statSync(registry, { throwIfNoEntry: false });
    const stamp = stat ? `${stat.ino}:${stat.ctimeMs}:${stat.size}` : "missing";
    if (stamp !== revision) {
      const profile = listCompanions(env).find(p => p.id === env.RUBATO_COMPANION_ID && samePath(p.home, home));
      const next = normalizeCall(profile?.call);
      if (next.host !== config.host || next.port !== config.port) await dropListener();
      if (closed) return;
      const toggle = next.enabled !== config.enabled;
      configure(next);
      if (toggle) {
        if (config.enabled) installTools();
        // Registration refreshes Pi's tool registry. Keep the user's other tools untouched.
        if (pi.getActiveTools && pi.setActiveTools) {
          const others = pi.getActiveTools().filter(name => !tools.some(tool => tool.name === name));
          pi.setActiveTools(config.enabled ? [...others, ...CALL_TOOLS] : others);
        }
      }
      revision = stamp;
    }
    await listen();
  }
  function refresh() {
    return updating ??= reconcile().catch(() => {
      // A JSON parse error can quote a token. Leave the last valid config intact and retry.
      onError(new Error("Cannot refresh companion call settings."));
    }).finally(() => { updating = undefined; });
  }
  async function start(context) {
    ctx = context; briefed = false; briefTransport = null;
    if (pendingGhost) { const ghost = pendingGhost; pendingGhost = null; ghost.finishEntry(); }
    abortingGhost = false; sawBeforeAgentStart = false; closingReply = false;
    activeTools.clear();
    // A call that was open when the engine stopped left its lowered level behind.
    if (!call && config.enabled) restoreEffort();
    if (!registry || closed) return listen();
    polling ??= setInterval(refresh, 1500);
    polling.unref();
    return refresh();
  }
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(polling);
    if (activeVoiceTurn) {
      const vt = activeVoiceTurn;
      finish(vt, "companion session is closing", "interrupted");
      try { vt.abortController?.abort(); } catch (error) { onError(error); }
    }
    if (active) finish(active, "companion session is closing", "interrupted");
    if (pendingGhost) { const ghost = pendingGhost; pendingGhost = null; ghost.finishEntry(); }
    abortingGhost = false;
    const waiters = settleWaiters; settleWaiters = [];
    for (const resolve of waiters) resolve();
    endCall();
    for (const timer of timers) clearTimeout(timer);
    timers.clear(); completed.clear();
    await updating;
    await starting;
    await dropListener();
  }
  pi.on("session_start", (_event, context) => start(context));
  pi.on("session_shutdown", close);
  pi.on("session_compact", (_event, context) => { ctx = context; briefed = false; briefTransport = null; });
  pi.on("before_agent_start", (event, context) => {
    ctx = context;
    sawBeforeAgentStart = true;
    if (active?.kind === "reply" && typeof event?.prompt === "string" && event.prompt.trim() === active.prompt)
      active.startedOwnRun = true;
  });
  pi.on("message_start", (event, context) => {
    ctx = context;
    if (event.message?.role === "assistant") between.clear();
    const isGhostCandidate = pendingGhost && (
      event.message?.role === "user"
      || (pendingGhost.kind === "opportunity" && event.message?.customType === SESSION_MESSAGE_TYPE)
    );
    if (isGhostCandidate) {
      const ghost = pendingGhost;
      pendingGhost = null;
      clearTimeout(ghost.entryTimer);
      const matches = ghost.kind === "opportunity"
        ? event.message?.customType === SESSION_MESSAGE_TYPE && event.message.details?.messageId === ghost.messageId
        : event.message?.role === "user" && messageText(event.message) === ghost.prompt;
      if (matches) {
        const wait = waitForAgentSettle(timeoutMs);
        void triggerAbortNow(wait).finally(ghost.releaseOuter);
        return;
      }
      abortingGhost = false;
      ghost.finishEntry();
    }
    const turn = active;
    if (!turn) return;
    if (event.message?.role === "user") {
      if (turn.kind === "reply" && messageText(event.message) === turn.prompt) {
        turn.armed = true;
        if (sawBeforeAgentStart && !turn.startedOwnRun) turn.ownsRun = false;
      }
      else if (turn.armed) finish(turn, "another user message owns the conversation", "interrupted");
    } else if (event.message?.customType === SESSION_MESSAGE_TYPE && turn.kind === "opportunity"
      && event.message.details?.messageId === turn.messageId) turn.armed = true;
  });
  pi.on("message_end", (event, context) => {
    ctx = context;
    if (active?.armed && event.message?.role === "assistant") active.assistantDone = true;
  });
  pi.on("message_update", (event, context) => {
    ctx = context;
    const turn = active, stream = event.assistantMessageEvent;
    if (!stream) return;
    // No heard line holds the call: words go out between turns. A newer line that has not entered
    // yet holds it (turn not armed), and words written before it answer only the older line.
    if (!turn) {
      if (abortingGhost) return;
      if (stream.type === "toolcall_delta") {
        const block = stream.partial?.content?.[stream.contentIndex];
        if (block?.name === CALL_SAY_TOOL && typeof block.arguments?.text === "string")
          sayBetween(stream.contentIndex, block.arguments.text, false);
      } else if (stream.type === "toolcall_end" && stream.toolCall?.name === CALL_SAY_TOOL
        && typeof stream.toolCall.arguments?.text === "string" && stream.toolCall.arguments.text.trim())
        sayBetween(stream.contentIndex, stream.toolCall.arguments.text, true, stream.toolCall.id);
      return;
    }
    if (!turn.armed || turn.closed) return;
    if (stream.type.startsWith("thinking_")) {
      eventTiming(turn, stream.type, { contentIndex: stream.contentIndex }); return;
    }
    if (stream.type === "toolcall_delta") {
      const block = stream.partial?.content?.[stream.contentIndex];
      if (block?.name !== CALL_SAY_TOOL || typeof block.arguments?.text !== "string") return;
      if (!turn.firstChar) { turn.firstChar = true; eventTiming(turn, "call_say_first_char"); }
      commit(turn, stream.contentIndex, block.arguments.text, false);
    } else if (stream.type === "toolcall_end" && CALL_TOOLS.includes(stream.toolCall?.name))
      completeTool(turn, stream.toolCall.name, stream.toolCall.arguments, stream.toolCall.id, stream.contentIndex);
  });
  function eventTiming(turn, kind, more = {}) { event(turn, { t: "timing", kind, at: Date.now(), ...more }); }
  // Whether the companion is working, for the call's "still working" cue.
  function resumeAfterReply() {
    closingReply = false;
    const turn = active;
    if (!turn?.dispatch) return;
    const dispatch = turn.dispatch;
    delete turn.dispatch;
    try { dispatch(); }
    catch (error) { onError(error); finish(turn, error.message, "interrupted"); }
  }
  pi.on("agent_start", () => callEvent({ t: "work", busy: true }));
  for (const kind of ["tool_execution_start", "tool_execution_end"]) pi.on(kind, event => {
    if (!CALL_TOOLS.includes(event.toolName)) {
      if (kind === "tool_execution_start") {
        activeTools.add(event.toolCallId);
        if (closingReply) {
          callEvent({ t: "work", busy: true });
          resumeAfterReply();
        }
      }
      else activeTools.delete(event.toolCallId);
    }
    if (kind === "tool_execution_end" && !event.isError && CALL_HANDOFF_TOOLS.includes(event.toolName))
      callEvent({ t: "handoff", tool: event.toolName });
    if (kind === "tool_execution_end" && !event.isError && event.toolName === "reply") {
      const closedOpen = openDelegations().filter(item => !call || call.id !== item.callId);
      if (closedOpen.length > 0) {
        hadPostCallReply = true;
        if (!working()) {
          for (const item of closedOpen) {
            item.sentToChat = true;
            item.status = "completed";
          }
          hadPostCallReply = false;
        }
      }
    }
    if (!active?.armed || CALL_TOOLS.includes(event.toolName)) return;
    if (kind === "tool_execution_start") active.toolsBeforeSay.push(event.toolName);
    eventTiming(active, kind, { toolName: event.toolName, toolCallId: event.toolCallId, ...(event.isError ? { isError: true } : {}) });
  });
  pi.on("agent_settled", () => {
    activeTools.clear();
    abortingGhost = false;
    if (!activeVoiceTurn) callEvent({ t: "work", busy: false });
    if (call?.usedVoiceFront && call.hadMainSpeech) {
      for (const item of openDelegations(call.id)) {
        item.spokenInCall = true;
        item.status = "completed";
      }
      call.hadMainSpeech = false;
    }
    if (hadPostCallReply) {
      for (const item of openDelegations()) {
        if (!call || call.id !== item.callId) {
          item.sentToChat = true;
          item.status = "completed";
        }
      }
      hadPostCallReply = false;
    }
    if (pendingGhost) { const ghost = pendingGhost; pendingGhost = null; ghost.finishEntry(); }
    const waiters = settleWaiters; settleWaiters = [];
    for (const resolve of waiters) resolve();
    if (closingReply) { resumeAfterReply(); return; }
    const turn = active;
    if (!turn?.armed) return;
    for (const [index, held] of turn.seen) commit(turn, index, held.latest, true);
    finish(turn);
  });
  return { start, close, refresh, address: () => server?.address(), get active() { return active; } };
}

export function createCompanionCallFactories({ env = process.env } = {}) {
  const config = callConfig(env);
  const registry = env.RUBATO_COMPANION_ID && env.RUBATO_COMPANIONS_FILE;
  return config.enabled || registry ? [{ name: "companion-call", factory: pi => { createCompanionCall(pi, { env, config, registry }); } }] : [];
}
