import { createHash, randomUUID } from "node:crypto";
import { statfsSync } from "node:fs";
import { dirname } from "node:path";
import { resolveRole } from "../role-contract.mjs";
import { BYTE_NUDGE_TEXT, findNudges, findReminder, reminderAnchor, reminderIndex, reminderMessage } from "./reminder.mjs";
import { assertCheckpointFresh, CheckpointRefreshRequired, selectReadyCheckpoint } from "./checkpoint.mjs";
import { checkpointGap, originOf } from "./continuity.mjs";
import { compileHandoff } from "./handoff.mjs";
import { readAuthoritativeBranch } from "./history-source.mjs";
import { flushSessionJournal } from "./journal.mjs";
import { contextNotesConfig, contextStrategy, windowBudget } from "./config.mjs";
import { assertEngineParts, registerSessionGate } from "./engine-gate.mjs";
import { ContextNotesStore, databasePath } from "./store.mjs";
import { messageListBytes, requestByteSize, REQUEST_BYTE_WARNING, REQUEST_BYTE_CHECKPOINT, REQUEST_BYTE_LIMIT,
  REQUEST_BYTE_REFUSAL, usesAcpHistory } from "./request-budget.mjs";
import { SOURCE, CHECKPOINT_NOTE, INIT_ENTRY, LEGACY_CHECKPOINT_NOTE, NOTE_ENTRY, NUDGE_ENTRY, PREPARE_ENTRY, REMINDER_ENTRY, initialWindow, nextWindow,
  USER_HISTORY_NOTE, branchWindow, decodeBootstrap, encodeBootstrap, isWindowCompaction, lastUserId, messageText, notePath } from "./protocol.mjs";

/**
 * Process-global hook attached to `sessionManager` by multi-step single-turn transports
 * (such as official `agy acp`) that only report official `usage_update` at turn end.
 * Using `Symbol.for` ensures `pi-server` and built `rubato-pi` candidates share the key.
 */
export const IN_FLIGHT_CONTEXT_USAGE = Symbol.for("rubato.contextNotes.inFlightUsage");
/**
 * Process-global hook invoked when `new_context` schedules a rollover inside an active
 * provider-owned turn (such as `agy acp`) so the transport ends that turn cleanly at the boundary.
 */
export const ON_WINDOW_ROLLOVER_SCHEDULED = Symbol.for("rubato.contextNotes.onRolloverScheduled");
/**
 * Process-global hook attached to `sessionManager` so `set_companion_model(freshContext: true)`
 * routes through one authoritative notes rollover instead of appending a blank `new-window` cut.
 */
export const ROLLOVER_FOR_MODEL_SWITCH = Symbol.for("rubato.contextNotes.rolloverForModelSwitch");

const NOTES_TOOLS_TEXT = `At every window rollover (automatic limit, /compact, /new-context, or new_context),
Rubato compiles ${CHECKPOINT_NOTE} from the prior handoff and closing window using a compact Dream model pass.
Do not spend mid-window turns maintaining ${LEGACY_CHECKPOINT_NOTE}. Write other virtual note paths only
when you want durable reference material. If the Dream compiler fails, the harness falls back to asking
you to save ${CHECKPOINT_NOTE} directly before switching windows.`;

const NEW_WINDOW_TEXT = `A new window continues the same session, files, jobs and pending inputs.
After a window change, read "${CHECKPOINT_NOTE}" (or legacy "${LEGACY_CHECKPOINT_NOTE}" if migrating)
with notes_read_file before answering. Do not read "${USER_HISTORY_NOTE}" automatically.
For exact earlier turns, tool outputs, permissions, or images, use session_search and session_read
(sessionId: "current") with the item IDs cited in ${CHECKPOINT_NOTE}.
If the handoff is missing or marked uncovered, read the referenced latest authoritative input with
session_read (sessionId: "current", entryId) before acting on older state.
After restoring interactive direction-shaping work (writing, strategy, open design) or when
ambiguity remains, summarize your restored understanding in 3–4 lines and confirm before editing;
for already-delegated autonomous execution (coding, tests, subagents), leave a 2–3 line
restoration note and continue without stalling. For private companion wakes or sleep turns, keep
internal notes quiet and continue without sending an unnecessary user message.
Recheck live state before relying on it to act or report.
Surface any storage, handoff, or transition failure clearly.`;

const PROACTIVE_BOUNDARY_TEXT = `At a clean handoff point when substantial context has built up and large work remains,
check get_context_remaining; if continuing risks hitting the limit mid-work or carrying
heavy earlier context, call new_context. Keep the current window when
room is ample or the next step is light to preserve prompt cache and live context.`;

// Guidance text is part of every session's cached prefix: it must be stable between requests of
// one build. Changing it in a release costs one cache miss per resumed session, not per request.
export const GUIDANCE = `# Working across context windows
This session uses history and working notes instead of conversation summarization.
${NOTES_TOOLS_TEXT}
${PROACTIVE_BOUNDARY_TEXT}
When the remaining budget warning appears, call new_context. At the 90% line stop new work
and call new_context. If the window still grows to 95%, the harness starts a new window
after compiling ${CHECKPOINT_NOTE}.
${NEW_WINDOW_TEXT}`;

const SOFT_ZONE_GUIDANCE = `# Working across context windows
This session uses history and working notes instead of conversation summarization.
${NOTES_TOOLS_TEXT}
${PROACTIVE_BOUNDARY_TEXT}
Once the window is past its soft line, finish the current subtask or tool loop, then call
new_context. When the remaining budget warning appears, stop new work and call new_context.
At the hard line the harness starts a new window after compiling ${CHECKPOINT_NOTE}.
${NEW_WINDOW_TEXT}`;

const SERVER_COMPACTION_GUIDANCE = `# Working notes and history
This session keeps working notes and the original history next to the provider's own
context compaction. Notes are your durable working memory: they survive compaction and
window changes exactly as written, while a compaction summary does not.
${NOTES_TOOLS_TEXT}
Nothing in the token budget starts a new window automatically. Request byte limits are separate:
on a byte warning, call new_context before another large read or image task.
If a request cannot safely be sent, the harness preserves it in history and starts an
explicit fresh window. At a natural boundary you may also call new_context.
${NEW_WINDOW_TEXT}`;

const HARD_SAFETY_GUIDANCE = `# Working across context windows
This session uses history and working notes instead of conversation summarization.
${NOTES_TOOLS_TEXT}
When a unit of work is done and a fresh window would help, call new_context.
Close to the physical token or serialized request-byte limit the harness compiles
${CHECKPOINT_NOTE} and starts a new window without a summary.
${NEW_WINDOW_TEXT}`;

/**
 * Periodic mid-window note-update nudges (<context_notes_nudge>) are retired: handoff.md is
 * compiled cleanly at window rollover by the Dream model ladder so main work stays uninterrupted.
 */
export function periodicNotesNudge(_env = process.env) {
  return false;
}

/**
 * System-prompt guidance for the model's context strategy. A pure function of the model:
 * a lowered window target (RUBATO_CONTEXT_WINDOW_TOKENS) moves the lines, not the model's
 * strategy, so the text is chosen from the model's own lines.
 */
export function guidanceFor(model, config = contextNotesConfig()) {
  return strategyGuidance(model, config);
}

function strategyGuidance(model, config) {
  const strategy = contextStrategy(model);
  if (strategy === "server-compaction") return SERVER_COMPACTION_GUIDANCE;
  if (strategy === "hard-safety") return HARD_SAFETY_GUIDANCE;
  let budget;
  try { budget = windowBudget(model, { ...config, windowTokens: undefined }); } catch { return GUIDANCE; }
  return budget.soft < budget.target ? SOFT_ZONE_GUIDANCE : GUIDANCE;
}

function contextSize(usage) {
  const total = (usage?.input || 0) + (usage?.output || 0) + (usage?.cacheRead || 0) + (usage?.cacheWrite || 0);
  return Number.isFinite(total) ? total : 0;
}

function identity(message) {
  return JSON.stringify([message?.role, message?.timestamp, message?.toolCallId,
    message?.toolName, message?.content]);
}

// A stored entry's message does not change once appended, and refresh keys every message of
// the branch on each new entry: in a long conversation that re-serialised all of it per tool call.
const entryIdentities = new WeakMap();
function entryIdentity(entry) {
  let key = entryIdentities.get(entry);
  if (key === undefined) { key = identity(entry.message); entryIdentities.set(entry, key); }
  return key;
}

function estimateTextBytes(message) {
  if (typeof message?.content === "string") return Buffer.byteLength(message.content);
  if (!Array.isArray(message?.content)) return 0;
  // Count visible text only, as if the parts were joined by newlines. Reasoning/tool payloads
  // stringified as JSON would inflate the experiment budget far past the engine's token meter.
  let bytes = Math.max(0, message.content.length - 1);
  for (const part of message.content) if (typeof part?.text === "string") bytes += Buffer.byteLength(part.text);
  return bytes;
}

function estimate(messages, systemPrompt = "") {
  let bytes = Buffer.byteLength(systemPrompt);
  for (const message of messages ?? []) bytes += estimateTextBytes(message) + 32;
  // Heuristic only, NOT a tokenizer or a proof of fitting the provider window.
  return Math.ceil(bytes / 3);
}

class HardLineRefusal extends Error {}
// Over the physical window no request fits. The run ends as an error, not an abort, so
// turn_end can open the next window without a model call and carry on with the request.
class FullWindowRefusal extends Error {}
class RequestByteRefusal extends Error {}

// A full disk can also surface as an extended SQLITE_IOERR (e.g. a WAL write).
// Neither is proof of corrupt session history. Retry the authoritative sync on
// the next request; corruption/identity errors must still remain fatal.
function storageFull(error) {
  if (error?.code === "ENOSPC" || error?.code === "EDQUOT") return true;
  return error?.code === "ERR_SQLITE_ERROR" && [10, 13].includes(error.errcode & 0xff); // IOERR, FULL
}

// Leave room for the journal and SQLite WAL instead of starting another model
// request on a nearly full volume. This is a safety margin, not a disk quota:
// other processes can still consume it while a turn is running.
export function assertStorageAvailable(file, statfs = statfsSync) {
  if (!file) return;
  // Pi creates the session directory lazily on first write. Probe the closest
  // existing ancestor on that volume, without creating a journal on read.
  let dir = dirname(file);
  let stats;
  for (;;) {
    try {
      stats = statfs(dir);
      break;
    } catch (error) {
      const parent = dirname(dir);
      if (error?.code !== "ENOENT" || parent === dir) throw error;
      dir = parent;
    }
  }
  const { bavail, bsize } = stats;
  const available = Number(bavail) * Number(bsize);
  if (available < 256 * 1024 * 1024) {
    throw Object.assign(new Error(`디스크 여유 공간이 ${Math.max(0, Math.floor(available / 1024 / 1024))}MB뿐이에요. ` +
      "대화 기록을 보호하려고 모델 요청을 중단했어요. 여유 공간을 확보한 뒤 같은 대화에서 다시 요청해 주세요 (최소 256MB)."), { code: "ENOSPC" });
  }
}

export class ContextNotesController {
  constructor(pi, ctx, options = {}) {
    this.pi = pi;
    this.env = options.env ?? process.env;
    this.config = options.config ?? contextNotesConfig();
    this.periodicNudge = false;
    this.handoffCompiler = options.compileHandoff ?? compileHandoff;
    this.handoffOptions = options.handoffOptions ?? {};
    this.requireEngine = options.requireEngine !== false;
    this.flushJournal = options.flushJournal ?? flushSessionJournal;
    this.checkStorage = options.checkStorage ?? assertStorageAvailable;
    if (this.requireEngine) assertEngineParts();
    this.sessionId = ctx.sessionManager.getSessionId();
    this.store = options.store ?? new ContextNotesStore(databasePath(options.agentDir ?? ctx.agentDir, this.sessionId), this.config);
    const role = resolveRole({ env: options.env });
    this.store.receiver = { companion: role === "companion", child: ["agent", "owner", "verifier"].includes(role) };
    // A fresh companion model switch changes the packet, not the notes
    // window ID. The incremental and full paths must recognize the same cuts.
    this.isRestorationBoundary = entry => isWindowCompaction(entry) ||
      (this.store.receiver.companion && entry.type === "compaction" && entry.details?.source === "new-window");
    this.ctx = baseContext(ctx);
    this.pending = null;
    this.pendingContinue = false;
    this.pendingManualCut = null;
    this.localRefusal = null;
    this.upgradedBoundaryId = null;
    this.compileInFlight = null;
    this.compileAbort = null;
    this.checkpointCompileAttempted = false;
    this.checkpointRequested = false;
    this.checkpointSaveOnly = false;
    this.checkpointRequestId = null;
    this.checkpointRetried = false;
    this.fatal = null;
    this.storageFailure = null;
    this.paused = null;
    this.leaf = undefined;
    this.indexedBranch = null;
    this.indexedWindowId = null;
    this.indexedActiveWindow = null;
    this.transitioning = false;
    this.closed = false;
    this.byteRefusal = null;
    this.lastByteRescueUser = undefined;
    try {
      let branch = this.readBranch(ctx.sessionManager);
      if (!branchWindow(branch)) {
      const window = this.store.initialWindowFromArchive() ?? initialWindow();
      pi.appendEntry(INIT_ENTRY, { window, hint: "No notes yet." });
      branch = this.readBranch(ctx.sessionManager);
      if (!branchWindow(branch)) throw new Error("문맥 창 시작 기록을 세션에 저장하지 못했어요.");
      }
      this.refresh(ctx, true);
      this.record("session_ready", { window_id: this.window.windowId, number: this.window.number });
      const gate = (messages) => {
        try { return this.admit(messages); }
        catch (error) { this.fail(error); throw error; }
      };
      // Same live meter and lifetime as admission. ACP retains media remotely;
      // only replay-based providers spend request bytes on previous pages.
      gate.mediaBudget = () => {
        const { remaining, requestBytes } = this.usage();
        return usesAcpHistory(this.ctx.model?.api) ? { remaining } :
          { remaining, remainingBytes: Math.max(0, REQUEST_BYTE_CHECKPOINT - requestBytes) };
      };
      this.disposeGate = registerSessionGate(this.sessionId, gate);
      const modelSwitchHook = async (reason = "model-switch") => {
        this.refresh(this.ctx, true);
        if (this.fatal || this.closed) throw new Error(this.fatal ?? "문맥 관리 세션이 닫혔어요.");
        try {
          return await this.roll(this.ctx, reason);
        } catch (error) {
          if (!(error instanceof CheckpointRefreshRequired)) throw error;
          return this.rescue(this.ctx, this.usage(), reason, { skipCompile: true });
        }
      };
      this.modelSwitchHook = modelSwitchHook;
      ctx.sessionManager[ROLLOVER_FOR_MODEL_SWITCH] = modelSwitchHook;
    } catch (error) { this.store.close(); throw error; }
  }

  readBranch(manager) {
    try { return readAuthoritativeBranch(manager); }
    catch (error) { this.latch(error); throw error; }
  }

  // A failure here stops every later turn at the provider gate. A full disk stops only the
  // turns until space is back: the gate syncs again first, instead of the session failing
  // with the same error until it is reopened.
  latch(error) {
    const message = error?.message ?? String(error);
    if (storageFull(error)) this.storageFailure = message;
    else this.fatal = message;
  }

  refresh(ctx = this.ctx, force = false) {
    if (this.closed) throw new Error("문맥 관리 세션이 닫혔어요.");
    if (ctx.sessionManager.getSessionId() !== this.sessionId) throw new Error("작업 중 세션이 바뀌었어요. 이전 요청을 적용하지 않았어요.");
    this.ctx = baseContext(ctx);
    const leaf = ctx.sessionManager.getLeafId?.();
    if (!force && leaf !== undefined && leaf === this.leaf) return this.window;
    let branch = this.readBranch(ctx.sessionManager);
    if (!branchWindow(branch)) {
      // A tree rewind may select an entry older than our initialization marker.
      // Reuse the archive's initial identity so old item references stay valid.
      this.pi.appendEntry(INIT_ENTRY, { window: this.store.initialWindowFromArchive() ?? initialWindow(), hint: "No notes yet." });
      branch = this.readBranch(ctx.sessionManager);
    }
    try { this.window = this.store.sync(branch); }
    catch (error) { this.latch(error); throw error; }
    this.leaf = ctx.sessionManager.getLeafId?.() ?? leaf;
    const prev = this.indexedBranch;
    let incremental = !force
      && Array.isArray(prev)
      && prev.length > 0
      && branch.length >= prev.length
      && branch[0] === prev[0]
      && branch[prev.length - 1] === prev[prev.length - 1]
      && this.indexedWindowId === this.window.windowId;
    if (incremental) {
      for (let i = prev.length; i < branch.length; i += 1) {
        const entry = branch[i];
        if (this.isRestorationBoundary(entry)
            || entry.customType === REMINDER_ENTRY
            || entry.customType === NUDGE_ENTRY) {
          incremental = false;
          break;
        }
      }
    }
    if (incremental) {
      const activeWindow = this.indexedActiveWindow;
      for (let i = prev.length; i < branch.length; i += 1) {
        const entry = branch[i];
        if (entry.type !== "message") continue;
        if (entry.message?.role === "user") this.lastUser = entry.id;
        const ref = { windowId: activeWindow, itemId: entry.id };
        this.referenceById.set(entry.id, ref);
        const key = entryIdentity(entry);
        const matches = this.references.get(key) ?? [];
        matches.push(ref); this.references.set(key, matches);
        if (activeWindow === this.window.windowId) {
          this.activeMessages.push(entry.message);
          if (entry.message.role === "assistant" && entry.message.stopReason !== "error" && entry.message.usage) this.hasSample = true;
        }
      }
      const built = ctx.sessionManager.buildSessionContext?.();
      if (Array.isArray(built?.messages)) this.activeMessages = built.messages;
    } else {
      this.lastUser = lastUserId(branch);
      let activeWindow = this.window.firstWindowId;
      this.references = new Map();
      this.referenceById = new Map();
      this.hasSample = false;
      this.activeMessages = [];
      for (const entry of branch) {
        if (entry.type === "compaction" && entry.details?.source === SOURCE) activeWindow = entry.details.window.windowId;
        if (entry.type !== "message") continue;
        const ref = { windowId: activeWindow, itemId: entry.id };
        this.referenceById.set(entry.id, ref);
        const key = entryIdentity(entry);
        const matches = this.references.get(key) ?? [];
        matches.push(ref); this.references.set(key, matches);
        if (activeWindow === this.window.windowId) {
          this.activeMessages.push(entry.message);
          if (entry.message.role === "assistant" && entry.message.stopReason !== "error" && entry.message.usage) this.hasSample = true;
        }
      }
      this.indexedActiveWindow = activeWindow;
      const boundary = branch.findLast((entry) => entry.type === "compaction" && entry.details?.source === SOURCE);
      const boundaryIndex = boundary ? branch.lastIndexOf(boundary) : -1;
      this.restorationIndex = branch.findLastIndex(this.isRestorationBoundary);
      // Admission estimates use the engine's current context, not the full
      // historical branch (which may contain earlier legacy compactions).
      const built = ctx.sessionManager.buildSessionContext?.();
      if (Array.isArray(built?.messages)) this.activeMessages = built.messages;
      // Scope reminder/nudge anchors past any legacy `new-window` restoration boundary so
      // discarded pre-switch context never breaks anchor lookup on the first post-switch turn.
      this.reminderEntry = findReminder(branch, this.window.windowId, this.restorationIndex);
      const nudges = new Set(findNudges(branch, this.window.windowId, this.restorationIndex));
      // Branch order is the order the notices were first sent; keep it for co-anchored ones.
      this.anchoredEntries = branch.filter((entry) => nudges.has(entry) || entry === this.reminderEntry);
      const hasAssistantInWindow = this.activeMessages.some((m) => m?.role === "assistant");
      const isLegacyBoundary = Boolean(
        boundary?.summary?.includes("user.md")
        && decodeBootstrap(boundary.summary)?.hint?.includes('"user.md"'),
      );
      if (isLegacyBoundary && !hasAssistantInWindow) {
        this.upgradedBoundaryId = boundary.id;
      }
      const useUpgradedBoundary = Boolean(isLegacyBoundary && this.upgradedBoundaryId === boundary?.id);
      this.bootstrap = this.restorationIndex >= 0 && this.restorationIndex > boundaryIndex
        ? encodeBootstrap(this.window, this.store.hint({ companionNewWindow: true, atOrdinal: this.restorationIndex }))
        : useUpgradedBoundary
          ? encodeBootstrap(this.window, this.store.hint({ previousWindowId: this.window.previousWindowId, atOrdinal: boundaryIndex }))
          : (boundary?.summary ?? encodeBootstrap(this.window,
            branch.find((entry) => entry.customType === INIT_ENTRY)?.data?.hint ?? "No notes yet."));
    }
    this.indexedBranch = branch;
    this.indexedWindowId = this.window.windowId;
    return this.window;
  }

  flush(manager, entryId) {
    try { this.flushJournal(manager, entryId); }
    catch (error) { this.latch(error); throw error; }
  }

  record(event, data = {}) {
    try { this.store.record(event, { ...data, model: this.ctx.model?.id ?? null, provider: this.ctx.model?.provider ?? null }); }
    catch (error) { this.latch(error); throw error; }
  }

  usage(messages = this.activeMessages) {
    let tools = [];
    if (typeof this.pi.getAllTools === "function" && typeof this.pi.getActiveTools === "function") {
      const active = new Set(this.pi.getActiveTools());
      tools = this.pi.getAllTools().filter((t) => active.has(t.name))
        .map(({ name, description, parameters }) => ({ name, description, parameters }));
    }
    const toolDefinitions = JSON.stringify(tools);
    const systemPrompt = this.ctx.getSystemPrompt?.() ?? "";
    const fixedBytes = requestByteSize([], systemPrompt, tools);
    // ACP keeps the conversation remotely. Already delivered tool results (including
    // live-steered video frames) cost context tokens, not bytes on the next prompt.
    // Bound the pending user tail here; the provider checks its final selection too.
    const acp = usesAcpHistory(this.ctx.model?.api);
    const pending = acp ? messages.slice(1 + messages.findLastIndex(m =>
      m.role === "assistant" || m.role === "toolResult")) : messages;
    const requestBytes = fixedBytes + messageListBytes(pending);
    const estimated = estimate(messages, systemPrompt + toolDefinitions);
    const live = Number(this.ctx.getContextUsage?.()?.tokens);
    const sampled = Number.isFinite(live) && live > 0 ? live : 0;
    const inFlight = typeof this.ctx.sessionManager?.[IN_FLIGHT_CONTEXT_USAGE] === "function"
      ? this.ctx.sessionManager[IN_FLIGHT_CONTEXT_USAGE]()
      : null;
    const inFlightLive = Number(inFlight?.liveUsed);
    const baseSampled = Number.isFinite(inFlightLive) && inFlightLive > 0 ? inFlightLive : sampled;
    const deltaTokens = Number.isFinite(inFlight?.deltaTokens) && inFlight.deltaTokens > 0
      ? Math.ceil(inFlight.deltaTokens)
      : 0;
    const deltaBytes = Number.isFinite(inFlight?.deltaBytes) && inFlight.deltaBytes > 0
      ? Math.ceil(inFlight.deltaBytes)
      : 0;
    // Both the experiment budget and the physical safety line follow the engine
    // meter when it exists. A byte heuristic of a different message list must not
    // declare the window full while the footer still shows it half-empty.
    const tokens = (baseSampled > 0 ? baseSampled : estimated) + deltaTokens;
    const budget = windowBudget(this.ctx.model, this.config);
    return {
      tokens,
      estimated: estimated + deltaTokens,
      ...budget,
      requestBytes: requestBytes + (acp ? 0 : deltaBytes),
      fixedBytes,
      remaining: Math.max(0, (budget.target ?? budget.full) - tokens),
      sampled: baseSampled > 0,
      ...(deltaTokens > 0 ? { inFlightEstimatedTokens: deltaTokens } : {}),
    };
  }

  /**
   * Context accumulated in this window since the latest note (or nudge, or window start).
   * Sums the increases of the provider's own context meter across responses, so a server
   * compaction that shrinks the context does not hide the work done before or after it.
   * Also counts the user messages in the same range.
   */
  noteGrowth(liveTokens) {
    const branch = this.store.branch ?? [];
    const windowId = this.window.windowId;
    let start = -1;
    let previous;
    for (let i = branch.length - 1; i >= 0; i -= 1) {
      const entry = branch[i];
      if (entry.type === "custom" && entry.data?.windowId === windowId &&
          ((entry.customType === NOTE_ENTRY && entry.data.path === CHECKPOINT_NOTE) || entry.customType === NUDGE_ENTRY)) {
        const at = entry.customType === NOTE_ENTRY ? entry.data.savedAtTokens : entry.data.atTokens;
        previous = Number.isFinite(at) && at > 0 ? at : undefined;
        start = i;
        break;
      }
      if (isWindowCompaction(entry) || (entry.type === "custom" && entry.customType === INIT_ENTRY)) { start = i; break; }
    }
    let growth = 0;
    let userTurns = 0;
    for (const entry of branch.slice(start + 1)) {
      const message = entry.type === "message" ? entry.message : undefined;
      if (message?.role === "user") userTurns += 1;
      if (message?.role !== "assistant" || ["error", "aborted"].includes(message.stopReason)) continue;
      const size = contextSize(message.usage);
      if (!(size > 0)) continue;
      if (previous !== undefined && size > previous) growth += size - previous;
      previous = size;
    }
    if (previous !== undefined && liveTokens > previous) growth += liveTokens - previous;
    return { growth, userTurns };
  }

  admit(messages) {
    if (this.fatal) throw new Error(this.fatal);
    try { this.checkStorage(this.ctx.sessionManager.getSessionFile?.()); }
    catch (error) { this.latch(error); throw error; }
    if (this.storageFailure) {
      this.refresh(this.ctx, true);
      this.storageFailure = null;
    }
    if (this.closed) throw new Error("문맥 관리 세션이 닫혔어요.");
    if (this.requireEngine) assertEngineParts();
    // The SDK owns a remote conversation we cannot reset or prevent from
    // compacting. Do not pretend this is the same experiment as direct models.
    if (this.ctx.model?.provider === "claude-sdk-oauth") {
      throw new Error("이 연결은 외부 실행기가 문맥을 관리해요. 새 문맥 실험에는 직접 모델 연결을 사용하거나 summary 모드로 다시 시작해 주세요.");
    }
    if (!messages) return;
    const usage = this.usage(messages);
    if (usage.fixedBytes >= REQUEST_BYTE_WARNING) {
      throw new Error("시스템 프롬프트와 도구 정의만으로 요청 바이트 한도에 가까워요. 기록을 줄이거나 새 창을 반복하지 않고 멈췄어요. 프롬프트나 활성 도구를 줄여 주세요.");
    }
    if (usage.requestBytes >= REQUEST_BYTE_LIMIT) {
      // A fresh window cannot repair an oversized fixed prompt/tool catalog.
      // Stop rather than scheduling an unbounded sequence of empty windows.
      this.byteRefusal = this.window.windowId;
      this.localRefusal = { kind: "bytes", windowId: this.window.windowId };
      throw new RequestByteRefusal(`${REQUEST_BYTE_REFUSAL} 요청이 ${usage.requestBytes}바이트예요. 이전 입력과 이미지는 바꾸지 않았어요. 모델을 부르지 않고 기록을 보존한 새 창에서 이어가요.`);
    }
    if (usage.tokens >= usage.full) {
      this.showStatus({ ...usage, remaining: 0 });
      this.localRefusal = { kind: "full", windowId: this.window.windowId };
      throw new FullWindowRefusal("문맥 창이 가득 찼어요. 기록은 보존했어요. 모델을 부르지 않고 새 창으로 넘어간 뒤 하던 요청을 이어가요.");
    }
    if (usage.hard !== undefined && usage.tokens >= usage.hard && !this.checkpointRequested) {
      this.localRefusal = { kind: "hard", windowId: this.window.windowId };
      throw new HardLineRefusal(`현재 문맥이 창 한도 ${usage.hard}토큰에 도달했어요. 기록은 보존했으며 요약은 실행하지 않았어요. 이어서 체크포인트 전용 턴을 요청해요. 새 창으로 넘어가지 않으면 /new-context를 실행해 주세요.`);
    }
    this.localRefusal = null;
    this.paused = null;
  }

  prepareContext(event, ctx) {
    this.refresh(ctx);
    this.admit(event.messages);
    const before = this.usage(event.messages);
    if (before.requestBytes >= REQUEST_BYTE_WARNING && event.messages.length &&
        !this.anchoredEntries.some((entry) => entry.data.text === BYTE_NUDGE_TEXT)) {
      this.pi.appendEntry(NUDGE_ENTRY, { ...reminderAnchor(event.messages, this.window.windowId, BYTE_NUDGE_TEXT),
        atTokens: before.tokens, requestBytes: before.requestBytes });
      this.refresh(ctx, true);
      const saved = this.anchoredEntries.find((entry) => entry.data.text === BYTE_NUDGE_TEXT);
      if (!saved) throw new Error("요청 크기 안내를 저장하지 못했어요.");
      this.flush(ctx.sessionManager, saved.id);
      this.record("byte_nudge_recorded", { window_id: this.window.windowId, request_bytes: before.requestBytes });
    }
    if (!this.reminderEntry && before.reminderAt !== undefined && before.tokens >= before.reminderAt && event.messages.length) {
      this.pi.appendEntry(REMINDER_ENTRY, reminderAnchor(event.messages, this.window.windowId));
      this.refresh(ctx, true);
      if (!this.reminderEntry) throw new Error("문맥 안내를 저장하지 못했어요.");
      this.flush(ctx.sessionManager, this.reminderEntry.id);
      this.record("reminder_recorded", { window_id: this.window.windowId });
    }
    const anchored = new Map();
    for (const entry of this.anchoredEntries) {
      const index = reminderIndex(event.messages, entry);
      anchored.set(index, [...(anchored.get(index) ?? []), entry]);
    }
    const carrier = this.bootstrap;
    const isCarrier = (message) => {
      if (message.role !== "user") return false;
      const text = messageText(message);
      if (text === carrier) return true;
      try {
        const parsed = decodeBootstrap(text);
        return Boolean(parsed && parsed.windowId === this.window.windowId);
      } catch {
        return false;
      }
    };
    const occurrences = new Map();
    // References and images are properties of the original message, never selected
    // again according to how much newer history happens to fit.
    const refs = event.messages.map((message) => {
      if (message.role !== "user" && message.role !== "toolResult") return undefined;
      if (isCarrier(message)) return undefined;
      const id = message.__piSessionContextEntryId;
      let ref = id ? this.referenceById.get(id) : undefined;
      if (!ref) {
        const key = identity(message);
        const at = occurrences.get(key) ?? 0;
        ref = this.references.get(key)?.[at];
        occurrences.set(key, at + 1);
      }
      return ref;
    });
    const refText = (ref) => `window_id=${JSON.stringify(ref.windowId)} item_id=${JSON.stringify(ref.itemId)}`;
    const annotated = event.messages.map((message, index) => {
      const ref = refs[index];
      if (!ref) return message; // Never manufacture a reference we cannot read.
      // Item IDs resolve on the active branch without a window ID.
      const marker = ref.windowId === this.window.windowId
        ? `[history: item_id=${JSON.stringify(ref.itemId)}]`
        : `[history: ${refText(ref)}]`;
      const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] : [...(message.content ?? [])];
      return { ...message, content: [...content, { type: "text", text: marker }] };
    });
    const messages = annotated.flatMap((message, index) =>
      [message, ...(anchored.get(index) ?? []).map(reminderMessage)]);
    const index = messages.findIndex(isCarrier);
    const content = [{ type: "text", text: carrier }];
    if (index < 0) messages.unshift({ role: "user", timestamp: 0, content });
    else if (messageText(messages[index]) !== carrier) {
      messages[index] = { ...messages[index], content };
    }
    // Include annotations, bootstrap, reminder and tool schemas in the fallback
    // estimate. Dry-run preparations are not billable provider requests.
    this.admit(messages);
    const usage = this.usage(messages);
    this.record("request_prepared", { window_id: this.window.windowId, tokens_estimated: usage.tokens,
      budget: usage.target, remaining: usage.remaining, request_bytes: usage.requestBytes, billable_request: false });
    this.showStatus(usage);
    return { messages };
  }

  showStatus(_usage) {
    this.ctx.ui?.setStatus?.("rubato-context-notes", undefined);
  }

  fail(error, fatal = false) {
    const message = error instanceof Error ? error.message : String(error);
    // turn_end reports failures as fatal because a transition may be unsafe.
    // A storage outage during its refresh is still retryable; otherwise that
    // later hook turns the same recoverable I/O error into a permanent latch.
    if (storageFull(error)) { this.storageFailure = message; this.paused = message; }
    else if (fatal) this.fatal = message;
    else this.paused = message;
    try { this.record("paused", { reason: message }); } catch { /* original failure wins */ }
    this.ctx.ui?.notify?.(message, "error");
    this.showStatus();
    // A hard-line refusal ends the run as an error, not an abort: turn_end then asks for
    // the checkpoint turn, the only way forward from past the line.
    if ((this.checkpointRequested || error instanceof HardLineRefusal || error instanceof FullWindowRefusal ||
        error instanceof RequestByteRefusal) && !fatal) return;
    this.checkpointRequested = false;
    this.checkpointSaveOnly = false;
    this.ctx.abort?.("system");
  }

  writeNote(params, ctx, { append = false, operationId, signal } = {}) {
    signal?.throwIfAborted();
    this.refresh(ctx);
    if (this.fatal) throw new Error(this.fatal);
    const assistantId = this.store.branch.findLast((e) => e.type === "message" && e.message?.role === "assistant")?.id ?? this.lastUser ?? "initial";
    operationId = operationId ? `${this.window.windowId}:${assistantId}:${operationId}` : undefined;
    const previous = this.store.noteForOperation(operationId);
    const path = notePath(params.path);
    if (path === USER_HISTORY_NOTE) {
      throw new Error(`${USER_HISTORY_NOTE}는 읽기 전용 가상 노트예요. 작업 상태와 메모는 ${CHECKPOINT_NOTE}나 다른 노트에 저장해 주세요.`);
    }
    if (typeof params.text !== "string") throw new Error("노트 내용은 문자열이어야 해요.");
    const operationFingerprint = createHash("sha256").update(JSON.stringify([path, params.text, append])).digest("hex");
    if (previous) {
      if (previous.path !== path || (previous.operationFingerprint !== undefined &&
          previous.operationFingerprint !== operationFingerprint)) {
        throw new Error("같은 도구 호출 식별자로 다른 노트 쓰기가 들어왔어요.");
      }
      this.flush(ctx.sessionManager, previous.id);
      return { path: previous.path, revision_id: previous.id, bytes: Buffer.byteLength(previous.text), repeated: true };
    }
    const text = append ? (this.store.noteText(path) ?? "") + params.text : params.text;
    if (Buffer.byteLength(text) > this.config.maxNoteBytes) throw new Error("노트 하나는 UTF-8 기준 1,000,000바이트를 넘을 수 없어요. 새 노트로 나눠 주세요.");
    const data = { path, text, windowId: this.window.windowId, throughUserId: this.lastUser,
      operationId: operationId ?? null, operationFingerprint, append,
      throughEntryId: this.store.branch.at(-1)?.id ?? null, savedAtTokens: this.usage().tokens };
    const inFlight = typeof ctx.sessionManager?.[IN_FLIGHT_CONTEXT_USAGE] === "function"
      ? ctx.sessionManager[IN_FLIGHT_CONTEXT_USAGE]()
      : null;
    if (Array.isArray(inFlight?.completedToolIds) && inFlight.completedToolIds.length > 0) {
      data.completedToolIds = [...inFlight.completedToolIds];
    }
    this.pi.appendEntry(NOTE_ENTRY, data);
    // Do not return success until the authoritative session and the durable
    // SQLite archive both contain the new revision.
    this.refresh(ctx, true);
    const saved = this.store.noteVersions.get(path);
    if (!saved || saved.text !== text || (operationId && saved.operationId !== operationId)) throw new Error("노트를 세션에 저장하지 못했어요.");
    this.flush(ctx.sessionManager, saved.id);
    this.record("note_written", { revision_id: saved.id, bytes: Buffer.byteLength(text), window_id: this.window.windowId });
    return { path, revision_id: saved.id, bytes: Buffer.byteLength(text), window_id: this.window.windowId };
  }

  requestWindow(ctx, signal) {
    signal?.throwIfAborted();
    if (this.checkpointSaveOnly) return { scheduled: false, message: "지금은 노트만 저장하고 현재 문맥 창을 유지해요." };
    this.refresh(ctx);
    const note = this.store.checkpointNote(this.window.windowId, this.lastUser);
    if (this.checkpointRequested) {
      if (!note) throw new Error(`현재 요청을 반영한 ${CHECKPOINT_NOTE}를 먼저 저장해 주세요. 다른 노트 파일은 체크포인트로 치지 않아요. 이전 문맥은 그대로 유지했어요.`);
      assertCheckpointFresh(this.store.branch, note, { allowPendingEval: true });
    } else if (note) {
      // If the model explicitly saved handoff.md in this round, keep freshness validation.
      try { assertCheckpointFresh(this.store.branch, note, { allowPendingEval: true }); }
      catch { /* rollover compiles a fresh handoff.md at the tool-round boundary */ }
    }
    this.pending = { sessionId: this.sessionId, windowId: this.window.windowId, userId: this.lastUser };
    if (!this.store.receiver.companion && usesAcpHistory(ctx.model?.api) && !this.checkpointRequested) {
      this.pendingContinue = true;
    }
    ctx.sessionManager?.[ON_WINDOW_ROLLOVER_SCHEDULED]?.();
    return { scheduled: true, message: `현재 도구 묶음이 끝나면 ${CHECKPOINT_NOTE}를 정리한 뒤 새 문맥 창으로 넘어가요. 환경 상태는 유지돼요.` };
  }

  /**
   * The opening of a window cut without a note for the latest request: that request, cut to
   * fit, and where its full text and the notes are. Fits the 4,000-byte hint with the notes list.
   */
  carryOverHint(old, requestBytes = 1500) {
    const branch = this.store.branch;
    const authOrigins = new Set(["human", "messenger", "delegated"]);
    let parent;
    for (const e of branch) {
      if (e?.type === "custom_message" && e.customType === "rubato-session-message" && e.details?.kind === "create") {
        parent ??= e.details.from?.sessionId;
      }
    }
    let latestAuth = null;
    let latestAuthOrigin = null;
    let latestExternal = null;
    let latestAny = null;
    let latestAnyOrigin = null;
    for (let i = branch.length - 1; i >= 0; i -= 1) {
      const e = branch[i];
      if (e?.type !== "message" && e?.type !== "custom_message") continue;
      if (e.type === "message" && e.message?.role !== "user") continue;
      if (e.type === "custom_message" && ["rubato-context-checkpoint-request", "rubato-context-continue"].includes(e.customType)) continue;
      const origin = originOf(e, { ...this.store.receiver, parent });
      if (!latestAny) {
        latestAny = e;
        latestAnyOrigin = origin;
      }
      if (!latestExternal && origin === "external") {
        latestExternal = e;
      }
      if (authOrigins.has(origin)) {
        latestAuth = e;
        latestAuthOrigin = origin;
        break;
      }
    }
    const prior = this.store.handoffSeedNote();
    const leafId = branch.at(-1)?.id ?? null;
    const gapNote = prior?.throughEntryId && leafId && prior.throughEntryId !== leafId
      ? ` Uncovered after item_id=${prior.throughEntryId} through item_id=${leafId}.`
      : "";
    const parts = [];
    if (latestAuth) {
      parts.push(`Latest authoritative input: item_id=${latestAuth.id} origin=${latestAuthOrigin} — call session_read {sessionId:"current", entryId:${JSON.stringify(latestAuth.id)}} before acting on older state.${gapNote}`);
      if (latestExternal) {
        parts.push(`Latest external participant message (not user): item_id=${latestExternal.id} origin=external — session_read {sessionId:"current", entryId:${JSON.stringify(latestExternal.id)}}.`);
      }
    } else if (latestAny) {
      const raw = latestAny.type === "message" ? messageText(latestAny.message) : messageText({ content: latestAny.content });
      let excerpt = "";
      for (const char of raw) {
        if (Buffer.byteLength(excerpt + char) > requestBytes) { excerpt += "…"; break; }
        excerpt += char;
      }
      parts.push(
        latestAnyOrigin === "unknown"
          ? `Unverified legacy input (item_id=${latestAny.id}):\n${excerpt}\nFull text: session_read {sessionId:"current", entryId:${JSON.stringify(latestAny.id)}}.${gapNote}`
          : `Latest input (item_id=${latestAny.id}, origin=${latestAnyOrigin}): session_read {sessionId:"current", entryId:${JSON.stringify(latestAny.id)}}.${gapNote}`,
      );
    } else {
      parts.push("The window filled before a note covered the latest work.");
    }
    const carried = parts.join("\n");
    const notes = this.store.hint({ previousWindowId: old.windowId, noCheckpoint: true, maxBytes: Math.max(200, 4000 - Buffer.byteLength(carried) - 1) });
    return `${carried}\n${notes}`;
  }

  /** After a cut that ended the run, start the next turn on the person's latest request. */
  continueInNewWindow({ reason = "rescue" } = {}) {
    this.pendingContinue = false;
    const content = reason === "tool"
      ? `새 문맥 창으로 넘어왔어요. 창 첫머리의 안내대로 ${CHECKPOINT_NOTE}를 읽고, 이어서 진행할 작업이 있으면 바로 계속하고 이미 마무리된 요청이면 짧게 확인만 남겨 주세요.`
      : `이전 창이 가득 차서 새 창으로 넘어왔어요. 창 첫머리의 안내에 적힌 ${CHECKPOINT_NOTE}와 최신 원문(session_read)을 먼저 확인하고 이어서 진행해 주세요.`;
    this.pi.sendMessage({ customType: "rubato-context-continue", display: true,
      details: { windowId: this.window.windowId },
      content },
    { triggerTurn: true, deliverAs: "steer" });
  }

  /**
   * Compile and persist an updated `handoff.md` using the Dream model ladder (falling back
   * to the session model inside `compileHandoff`). Stamps the actual input leaf read
   * (`throughEntryId = snapshot.leafId`) so entries arriving mid-compile stay honestly
   * uncovered instead of falsely certified or aborting the newer turn.
   */
  async compileHandoffForRoll(ctx, { reason = "rollover", old = this.window, throughUserId = this.lastUser, cancelPrior = false } = {}) {
    if (this.compileInFlight) {
      if (cancelPrior) {
        this.compileAbort?.abort(new Error("superseded"));
        await this.compileInFlight.catch(() => {});
      } else {
        return this.compileInFlight;
      }
    }
    const snapshotBranch = this.store.branch.slice();
    const snapshotLeafId = snapshotBranch.at(-1)?.id ?? null;
    const snapshotWindowId = old.windowId;
    const snapshotSessionId = this.sessionId;
    const priorNote = this.store.handoffSeedNote();
    const localAbort = new AbortController();
    this.compileAbort = localAbort;
    const combinedSignal = ctx.signal ? AbortSignal.any([ctx.signal, localAbort.signal]) : localAbort.signal;
    const run = (async () => {
      let compiled;
      try {
        compiled = await this.handoffCompiler({
          branch: snapshotBranch,
          boundaryIndex: snapshotBranch.length,
          priorNote,
          receiver: this.store.receiver,
          ctx,
          env: this.env,
          signal: combinedSignal,
          reason,
          maxNoteBytes: this.config.maxNoteBytes,
          ...this.handoffOptions,
        });
      } catch (error) {
        if (this.closed || localAbort.signal.aborted) {
          return { ok: false, superseded: true, reason: "superseded", attempts: [] };
        }
        if (ctx.signal?.aborted) throw error;
        compiled = { ok: false, reason: error instanceof Error ? error.message : String(error), attempts: [] };
      }
      if (this.closed || this.sessionId !== snapshotSessionId || localAbort.signal.aborted) {
        return { ok: false, superseded: true, reason: "superseded", attempts: [] };
      }
      this.refresh(ctx, true);
      const branchNow = this.store.branch;
      const leafStillOnBranch = snapshotLeafId === null || branchNow.some((e) => e.id === snapshotLeafId);
      const sameWindow = this.window.windowId === snapshotWindowId;
      if (!sameWindow || !leafStillOnBranch) {
        return { ok: false, superseded: true, reason: "branch-changed", attempts: compiled?.attempts ?? [] };
      }
      const currentTipId = branchNow.at(-1)?.id ?? null;
      const newerArrived = currentTipId !== snapshotLeafId;
      if (!compiled?.ok || typeof compiled.text !== "string" || !compiled.text.trim()) {
        this.record("handoff_compile_failed", {
          window_id: snapshotWindowId,
          reason: compiled?.reason ?? "empty-output",
          attempts: compiled?.attempts?.length ?? 0,
          superseded: newerArrived,
        });
        return {
          ok: false,
          superseded: newerArrived,
          reason: compiled?.reason ?? "empty-output",
          attempts: compiled?.attempts ?? [],
        };
      }
      // Honest-leaf stamping: preserve the compiled handoff even when newer entries arrived
      // while Dream was running, stamped with the ACTUAL leaf Dream read (`snapshotLeafId`).
      // `assertCheckpointFresh` scans after `throughEntryId`, so newer entries stay honestly uncovered.
      const data = {
        path: CHECKPOINT_NOTE,
        text: compiled.text,
        windowId: snapshotWindowId,
        throughUserId,
        operationId: null,
        operationFingerprint: createHash("sha256").update(JSON.stringify([CHECKPOINT_NOTE, compiled.text, false])).digest("hex"),
        append: false,
        throughEntryId: snapshotLeafId,
        savedAtTokens: this.usage().tokens,
        compiledBy: compiled.model ?? null,
        compiledSource: compiled.source ?? "dream",
        migratedFrom: compiled.migratedFromLegacy ? LEGACY_CHECKPOINT_NOTE : null,
        ...(compiled.omittedCount > 0 ? { omittedCount: compiled.omittedCount } : {}),
        ...(compiled.clippedIds?.length ? { clippedIds: compiled.clippedIds } : {}),
      };
      this.pi.appendEntry(NOTE_ENTRY, data);
      this.refresh(ctx, true);
      const saved = this.store.noteVersions.get(CHECKPOINT_NOTE);
      if (!saved || saved.text !== compiled.text) throw new Error(`${CHECKPOINT_NOTE}를 세션에 저장하지 못했어요.`);
      this.flush(ctx.sessionManager, saved.id);
      this.record("handoff_compiled", {
        revision_id: saved.id,
        window_id: snapshotWindowId,
        bytes: Buffer.byteLength(compiled.text),
        compiled_by: compiled.model ?? null,
        compiled_source: compiled.source ?? "dream",
        migrated_from: data.migratedFrom,
        through_entry_id: snapshotLeafId,
        superseded: newerArrived,
        duration_ms: compiled.durationMs ?? 0,
        input_chars: compiled.inputChars ?? 0,
      });
      return { ok: true, note: saved, superseded: newerArrived, ...compiled };
    })();
    this.compileInFlight = run;
    try {
      return await run;
    } finally {
      if (this.compileInFlight === run) this.compileInFlight = null;
      if (this.compileAbort === localAbort) this.compileAbort = null;
    }
  }

  /** Last resort when no checkpoint turn can run: open the next window without one. */
  async rescue(ctx, usage, reason, { skipCompile = false } = {}) {
    this.checkpointRequested = false;
    this.checkpointSaveOnly = false;
    this.record("hard_rollover_stale_note", { window_id: this.window.windowId, tokens: usage.tokens, reason });
    return this.roll(ctx, "hard", { skipCompile });
  }

  async roll(ctx, reason = "tool", { skipCompile = false } = {}) {
    if (this.transitioning) return { applied: false, reason: "busy" };
    ctx.signal?.throwIfAborted();
    this.refresh(ctx, true);
    if (this.fatal) throw new Error(this.fatal);
    const old = this.window;
    const throughUserId = this.lastUser;
    let note = this.store.checkpointNote(old.windowId, this.lastUser);
    let freshCheckpoint = false;
    if (note) {
      try { assertCheckpointFresh(this.store.branch, note); freshCheckpoint = true; }
      catch { freshCheckpoint = false; }
    }
    if (typeof ctx.applyCompaction !== "function" || typeof ctx.getMessageRevision !== "function") {
      throw new Error("설치된 엔진에 문맥 교체 인터페이스가 없어요.");
    }
    this.transitioning = true;
    try {
      const shouldCompile = !skipCompile && !(this.checkpointRequested && freshCheckpoint);
      if (shouldCompile) {
        const compiled = await this.compileHandoffForRoll(ctx, { reason, old, throughUserId, cancelPrior: true });
        if (compiled.superseded) {
          // Treat supersession as terminal for the initiating cut even on the same window:
          // preserve the honestly stamped input-leaf note, never prepare/steer/rescue/abort e3.
          return { applied: false, reason: "superseded", compiled: Boolean(compiled.ok), stale: Boolean(compiled.ok) };
        }
        if (compiled.ok) {
          note = compiled.note;
          const hasMissingAuth = Array.isArray(compiled.missingAuthIds) && compiled.missingAuthIds.length > 0;
          if (!hasMissingAuth) {
            try { assertCheckpointFresh(this.store.branch, note); freshCheckpoint = true; }
            catch { freshCheckpoint = false; }
          } else {
            freshCheckpoint = false;
          }
        }
      }
      if (!freshCheckpoint && reason !== "hard") {
        if (note) assertCheckpointFresh(this.store.branch, note);
        throw new CheckpointRefreshRequired(`새 사용자 요청을 반영한 ${CHECKPOINT_NOTE}가 없어서 문맥 전환을 중단했어요. 노트를 갱신해 주세요.`);
      }
      if (reason !== "hard") assertCheckpointFresh(this.store.branch, note);
      const window = nextWindow(old);
      const summary = encodeBootstrap(window, freshCheckpoint ? this.store.hint({ previousWindowId: old.windowId }) : this.carryOverHint(old));
      this.pi.appendEntry(PREPARE_ENTRY, { window, source: SOURCE });
      this.refresh(ctx, true);
      const marker = this.store.branch.findLast((e) => e.customType === PREPARE_ENTRY && e.data?.window?.windowId === window.windowId);
      if (!marker) throw new Error("문맥 전환 준비 기록이 저장되지 않았어요.");
      ctx.signal?.throwIfAborted();
      if (this.lastUser !== throughUserId || this.window.windowId !== old.windowId) {
        throw new Error("전환을 준비하는 동안 사용자 요청이나 대화 가지가 바뀌었어요. 노트를 갱신해 주세요.");
      }
      this.flush(ctx.sessionManager, marker.id);
      // All old messages/tools are durably indexed before changing the active
      // context. No provider/model call is made here.
      const result = { summary, firstKeptEntryId: marker.id, tokensBefore: this.usage().tokens,
        details: { source: SOURCE, window, checkpointEntryId: note?.id ?? null, preparedLeafId: marker.id, reason,
          compiledAtCut: freshCheckpoint, uncovered: !freshCheckpoint } };
      const expectedRevision = ctx.getMessageRevision();
      this.record("transition_requested", { from: old.windowId, to: window.windowId, reason,
        tokens_before: result.tokensBefore, checkpoint_entry_id: note?.id ?? null });
      let outcome;
      let applyError;
      try { outcome = await ctx.applyCompaction(result, { reason: "extension", expectedRevision }); }
      catch (error) { applyError = error; }
      // A post-apply hook may fail after appendCompaction has committed. Inspect
      // the journal, not only the returned flag, before deciding to retry.
      this.refresh(ctx, true);
      if (this.window.windowId !== window.windowId) {
        this.record("transition_rejected", { reason: outcome?.reason ?? "unknown", from: old.windowId });
        throw new Error(`새 문맥을 적용하지 못했어요 (${outcome?.reason ?? "unknown"}). 이전 문맥과 노트는 보존했어요.`);
      }
      const committed = this.store.branch.findLast((e) => e.type === "compaction" && e.details?.window?.windowId === window.windowId);
      this.flush(ctx.sessionManager, committed.id);
      this.pending = null;
      this.pendingManualCut = null;
      this.localRefusal = null;
      this.checkpointRequested = false;
      this.checkpointSaveOnly = false;
      this.checkpointRetried = false;
      this.checkpointCompileAttempted = false;
      this.byteRefusal = null;
      if (applyError || outcome?.applied !== true) {
        // The disk boundary may be committed while the engine's live state or
        // provider reset failed. Never run a second cut or claim success.
        this.fatal = "문맥 경계는 저장됐지만 엔진 후처리가 실패했어요. 중복 전환하지 말고 같은 세션을 다시 열어 복구해 주세요.";
        this.record("transition_committed_incomplete", { window_id: window.windowId,
          reported_reason: outcome?.reason ?? "exception" });
        throw new Error(this.fatal, { cause: applyError });
      }
      this.paused = null;
      this.hasSample = false;
      this.record("transition_committed", { window_id: window.windowId, number: window.number, reason,
        reported_applied: outcome?.applied === true });
      this.showStatus();
      return { applied: true, window_id: window.windowId };
    } finally { this.transitioning = false; }
  }

  async turnEnd(_event, ctx) {
    try {
      // A speculative save is never a reason to rescue, retry, or cut a window.
      // Pi emits turn_end for the note tool round AND for the final reply.
      if (this.checkpointSaveOnly) {
        if (!ctx.signal?.aborted && _event?.message?.stopReason === "toolUse") return;
        this.checkpointRequested = false;
        this.checkpointSaveOnly = false;
        this.checkpointRetried = false;
        this.byteRefusal = null;
        this.refresh(ctx, true);
        const note = this.store.checkpointNote(this.window.windowId, this.lastUser);
        try { assertCheckpointFresh(this.store.branch, note); }
        catch { this.record("checkpoint_save_only_incomplete", { window_id: this.window.windowId }); }
        return;
      }
      // A single large result can jump over every advisory line. The gate refused
      // that request without changing a byte of old input. Archive the complete tool
      // round and continue from an explicit boundary, not a trimmed retry.
      const wireRefusal = _event?.message?.errorMessage?.includes(REQUEST_BYTE_REFUSAL);
      if (!this.fatal && !ctx.signal?.aborted &&
          (this.byteRefusal === this.window.windowId || wireRefusal)) {
        this.refresh(ctx, true);
        if (this.lastByteRescueUser === this.lastUser && !this.hasSample) {
          throw new Error("새 창의 첫 요청도 바이트 한도를 넘었어요. 같은 전환을 반복하지 않고 멈췄어요. 프롬프트나 활성 도구를 줄여 주세요. 원문과 노트는 보존했어요.");
        }
        if (this.usage().fixedBytes >= REQUEST_BYTE_WARNING) {
          throw new Error("시스템 프롬프트와 도구 정의가 너무 커서 새 문맥으로도 요청을 보낼 수 없어요. 기록은 보존했어요.");
        }
        this.lastByteRescueUser = this.lastUser;
        const rescued = await this.rescue(ctx, this.usage(), "request_bytes");
        if (rescued?.applied) this.continueInNewWindow();
        return;
      }
      if (ctx.signal?.aborted || ["aborted", "error"].includes(_event?.message?.stopReason)) {
        const hadPending = Boolean(this.pending);
        this.pending = null;
        if (hadPending) this.record("transition_cancelled");
        const refusal = this.localRefusal?.windowId === this.window.windowId ? this.localRefusal : null;
        this.localRefusal = null;
        if (ctx.signal?.aborted || _event?.message?.stopReason === "aborted") {
          this.pendingContinue = false;
          this.pendingManualCut = null;
          this.checkpointRequested = false;
          this.checkpointSaveOnly = false;
          this.checkpointCompileAttempted = false;
          return;
        }
        const usage = this.usage();
        // Only trigger rollover on an explicit local admission refusal (or a pending checkpoint
        // turn that genuinely no longer fits without an unrelated provider error), never on an
        // unrelated provider error such as quota exceeded at 91% or 101%.
        const errText = typeof _event?.message?.errorMessage === "string" ? _event.message.errorMessage : "";
        const pendingCheckpointFull = this.checkpointRequested && usage.full !== undefined && usage.tokens >= usage.full && !errText;
        if (!this.fatal && ctx.model?.contextWindow && (refusal || pendingCheckpointFull)) {
          if (refusal?.kind === "full" || pendingCheckpointFull) {
            const rescued = await this.rescue(ctx, usage, "full", { skipCompile: this.checkpointCompileAttempted });
            if (rescued?.applied) this.continueInNewWindow({ reason: "rescue" });
          } else if (!this.checkpointRequested) {
            try {
              const rolled = await this.roll(ctx, "budget", { skipCompile: this.checkpointCompileAttempted });
              if (rolled?.applied) this.continueInNewWindow({ reason: "rescue" });
            } catch (rollError) {
              if (rollError instanceof CheckpointRefreshRequired) {
                this.checkpointCompileAttempted = true;
                this.pendingContinue = true;
                this.requestCheckpoint();
              } else {
                throw rollError;
              }
            }
          }
        } else {
          // Clear stale queued manual cut on unrelated terminal errors so the next turn never cuts unexpectedly.
          this.pendingManualCut = null;
        }
        return;
      }
      this.refresh(ctx, true);
      if (ctx.model?.contextWindow && this.usage().fixedBytes >= REQUEST_BYTE_WARNING) {
        throw new Error("시스템 프롬프트와 도구 정의가 너무 커서 새 문맥으로도 요청을 보낼 수 없어요. 프롬프트나 활성 도구를 줄여 주세요. 기록은 보존했어요.");
      }
      if (this.pending || this.pendingManualCut) {
        const pending = this.pending;
        const manualQueued = this.pendingManualCut;
        this.pending = null;
        this.pendingManualCut = null;
        if (pending && (pending.sessionId !== this.sessionId || pending.windowId !== this.window.windowId || pending.userId !== this.lastUser)) {
          throw new Error("노트 작성 뒤 사용자 요청이나 대화 가지가 바뀌었어요. 전환하지 않았으니 노트를 갱신해 주세요.");
        }
        const rollReason = pending ? "tool" : (manualQueued.reason === "threshold" ? "budget" : "manual");
        const rolled = await this.roll(ctx, rollReason);
        if (rolled?.reason === "superseded") return;
        // Native Pi keeps looping after a tool-round rollover because stopReason is "toolUse".
        // ACP transports (and native Pi after a checkpoint-repair turn from an admission refusal)
        // end with stopReason "stop", so ordinary threads need a continuation turn to resume work.
        // Companions are woken on the new-window boundary by control-tower instead.
        if (rolled?.applied && this.pendingContinue && !this.store.receiver.companion &&
            _event?.message?.stopReason !== "toolUse") {
          this.pendingContinue = false;
          this.continueInNewWindow({ reason: "tool" });
        }
      } else if (this.checkpointRequested || ctx.model?.contextWindow) {
        const usage = this.usage();
        const note = this.store.checkpointNote(this.window.windowId, this.lastUser);
        let fresh = false;
        if (note) {
          try { assertCheckpointFresh(this.store.branch, note); fresh = true; }
          catch { /* request a checkpoint-only turn below */ }
        }
        const past = (line) => line !== undefined && usage.tokens >= line;
        if (this.checkpointRequested) {
          const requestDelivered = () => this.store.branch.some((entry) => entry.type === "custom_message" &&
              entry.customType === "rubato-context-checkpoint-request" &&
              entry.details?.requestId === this.checkpointRequestId);
          if (fresh) {
            const rolled = await this.roll(ctx, past(usage.target) ? "budget" : "manual");
            if (rolled?.reason === "superseded") return;
            if (rolled?.applied && this.pendingContinue && !this.store.receiver.companion &&
                _event?.message?.stopReason !== "toolUse") {
              this.pendingContinue = false;
              this.continueInNewWindow({ reason: "tool" });
            }
          } else if (requestDelivered()) {
            // A steering request can wait behind another notification. A turn
            // that has not received it is not a failed checkpoint attempt.
            throw new CheckpointRefreshRequired(`체크포인트 전용 턴에 최신 ${CHECKPOINT_NOTE}가 완성되지 않았어요. 이전 문맥은 그대로 유지했어요.`);
          }
        } else if (usage.requestBytes >= REQUEST_BYTE_CHECKPOINT ||
            (ctx.model?.contextWindow && (past(usage.hard) || past(usage.target)))) {
          // Rollover-only buffer: from the target line the window only serves a note
          // update and new_context. Compile handoff.md via Dream first; fall back to
          // a checkpoint-only turn on failure (and rescue if full or repair fails twice).
          if (fresh) await this.roll(ctx, "budget");
          else {
            try {
              const rolled = await this.roll(ctx, "budget");
              if (rolled?.reason === "superseded") return;
            } catch (rollError) {
              if (rollError instanceof CheckpointRefreshRequired) {
                this.checkpointCompileAttempted = true;
                if (usage.tokens >= usage.full) await this.rescue(ctx, usage, "full", { skipCompile: true });
                else this.requestCheckpoint();
              } else {
                throw rollError;
              }
            }
          }
        } else if (ctx.model?.contextWindow && past(usage.soft) && fresh) {
          // Soft zone: roll at a natural boundary, a turn that ended on a fresh note.
          await this.roll(ctx, "budget");
        }
      }
    } catch (error) {
      // A stale/incomplete checkpoint is repairable by the same model. Do not
      // turn the first validation rejection into a generic aborted run. Bound
      // retries and retain the physical-window/storage failure safety stops.
      // The rollover-only buffer failed twice, or the window has no room left for a repair
      // turn. Past the target line cut with the latest note rather than dead-end the session;
      // the original record stays readable in history. The cut itself calls no model.
      if (error instanceof CheckpointRefreshRequired && !this.fatal && !ctx.signal?.aborted) {
        try {
          const usage = this.usage();
          const note = this.store.checkpointNote(this.window.windowId, this.lastUser);
          const noRepairTurn = this.checkpointRetried || usage.tokens >= usage.full;
          // From the target line the window only serves the hand-over; past it a failed
          // repair turn cuts too (2026-10-12: aborted at 255k, 3k under the hard line).
          const line = usage.target ?? usage.hard;
          if (noRepairTurn && ((line !== undefined && usage.tokens >= line) ||
              usage.requestBytes >= REQUEST_BYTE_CHECKPOINT)) {
            const hadContinue = this.pendingContinue;
            await this.rescue(ctx, usage, note ? "repair_failed" : "repair_failed_no_note", { skipCompile: this.checkpointCompileAttempted });
            if (hadContinue && !this.store.receiver.companion && usesAcpHistory(ctx.model?.api)) {
              this.continueInNewWindow({ reason: "rescue" });
            }
            return;
          }
        } catch (rollError) { error = rollError; }
      }
      if (error instanceof CheckpointRefreshRequired && !this.fatal &&
          !ctx.signal?.aborted && !this.checkpointRetried) {
        this.checkpointRequested = false;
        this.checkpointSaveOnly = false;
        try {
          this.checkpointCompileAttempted = true;
          this.requestCheckpoint({ retry: true, reason: error.message });
          this.record("checkpoint_retry", { reason: error.message });
          return;
        } catch (retryError) { error = retryError; }
      }
      this.checkpointRequested = false;
      this.checkpointSaveOnly = false;
      this.pendingContinue = false;
      this.fail(error);
    }
  }

  requestCheckpoint({ retry = false, reason, triggerReason, saveOnly = false } = {}) {
    const usage = this.usage(this.activeMessages);
    if (usage.tokens >= usage.full) {
      throw new Error("체크포인트 턴을 안전하게 실행할 여유도 남지 않았어요. 기록은 보존했어요. /new-context 를 실행하면 저장된 작업 노트로 새 창을 열어요.");
    }
    if (this.checkpointRequested) {
      if (!saveOnly && this.checkpointSaveOnly) this.checkpointSaveOnly = false;
      return { requested: true, repeated: true };
    }
    this.checkpointRequested = true;
    this.checkpointSaveOnly = Boolean(saveOnly);
    this.checkpointRetried = retry;
    this.checkpointRequestId = randomUUID();
    this.paused = null;
    const effectiveTriggerReason = triggerReason ?? (!retry ? reason : undefined);
    const prefix = retry && reason
      ? `${reason}\n노트 저장 뒤 도착한 결과와 안내까지 반영해서 다시 저장해 주세요.\n`
      : effectiveTriggerReason
        ? `${checkpointTriggerNotice(effectiveTriggerReason, this.checkpointSaveOnly)}\n`
        : "";
    const saveOnlyClosingGuidance = this.store.receiver.companion
      ? " 저장이 끝나면 사용자에게 reply로 보내지 말고, 저장 완료 사실만 짧게 남기세요."
      : ` 저장이 끝나면 사용자에게는 파일명이나 내부 용어(${CHECKPOINT_NOTE}, revision_id, 체크포인트, 문맥 창 등)를 꺼내지 말고, 잠시 쉬는 동안 지금까지 진행한 내용을 미리 정리해 뒀으니 편하게 이어서 말해도 된다고 평소 말투로 한 줄만 자연스럽게 남겨 주세요.`;
    const body = this.checkpointSaveOnly
      ? `다른 작업은 진행하지 말고 지금까지의 흐름을 ${CHECKPOINT_NOTE}에 원문 항목 위치와 함께 정리해 주세요.\n` +
        "전체 목표와 아직 유효한 사용자 정정·완료 기준(이미 이룬 목표는 완료로 구분), " +
        "버린 방향·실패한 시도와 이유(바뀐 결정 포함), 검증된 사실과 맥락, " +
        "남은 열린 스레드·외부 상태(마지막 확인 시각 포함)와 다음 행동을 적어 주세요." +
        checkpointGap(this.store.branch, this.store.receiver) +
        "\n지금은 문맥 창을 유지하므로 new_context는 호출하지 마세요. 다른 모델로 요약하지 마세요." +
        saveOnlyClosingGuidance
      : `지금은 체크포인트 전용 턴이에요. 다른 작업을 진행하지 말고 ${CHECKPOINT_NOTE}에 원문 항목 위치와 함께 자유롭게 남겨 주세요.\n` +
        "전체 목표와 아직 유효한 사용자 정정·완료 기준(이미 이룬 목표는 완료로 구분), " +
        "버린 방향·실패한 시도와 이유(바뀐 결정 포함), 검증된 사실과 맥락, " +
        "남은 열린 스레드·외부 상태(마지막 확인 시각 포함)와 다음 행동이에요." +
        checkpointGap(this.store.branch, this.store.receiver) +
        "\n저장한 뒤 new_context를 호출해 주세요. 다른 모델로 요약하지 마세요.";
    this.pi.sendMessage({ customType: "rubato-context-checkpoint-request", display: true,
      details: {
        windowId: this.window.windowId,
        requestId: this.checkpointRequestId,
        ...(effectiveTriggerReason ? { reason: effectiveTriggerReason } : {}),
        ...(this.checkpointSaveOnly ? { saveOnly: true } : {}),
      },
      content: `${prefix}${body}` },
    { triggerTurn: true, deliverAs: "steer" });
    this.showStatus();
    return { requested: true };
  }

  async manual(ctx, { reason } = {}) {
    this.refresh(ctx, true);
    if (this.transitioning) return { applied: false, reason: "busy" };
    if (this.checkpointRequested) {
      if (this.checkpointSaveOnly) this.checkpointSaveOnly = false;
      return { requested: true, repeated: true };
    }
    const note = this.store.checkpointNote(this.window.windowId, this.lastUser);
    if (ctx.isIdle() && typeof ctx.applyCompaction === "function" && typeof ctx.getMessageRevision === "function") {
      const rollReason = reason === "threshold" ? "budget" : "manual";
      try {
        return await this.roll(ctx, rollReason);
      } catch (error) {
        if (!(error instanceof CheckpointRefreshRequired)) throw error;
        const usage = this.usage();
        const line = note ? usage.target ?? usage.hard ?? usage.full : usage.full;
        if (usage.tokens >= line) return this.rescue(ctx, usage, note ? "manual" : "manual_no_note", { skipCompile: true });
        this.checkpointCompileAttempted = true;
        return this.requestCheckpoint({ triggerReason: reason });
      }
    }
    if (!ctx.isIdle() && typeof ctx.applyCompaction === "function" && typeof ctx.getMessageRevision === "function") {
      this.pendingManualCut = { reason: reason ?? "manual" };
      return { queued: true, message: `현재 턴이 끝나면 ${CHECKPOINT_NOTE}를 정리한 뒤 새 문맥 창으로 넘어가요.` };
    }
    return this.requestCheckpoint({ triggerReason: reason });
  }

  /**
   * Saves/refreshes handoff.md via Dream compilation (falling back to a checkpoint-only turn)
   * without rolling the active window. Skips if handoff.md is already fresh.
   */
  async saveCheckpoint(ctx, { reason = "pre-expiry-save" } = {}) {
    this.refresh(ctx, true);
    if (this.fatal || this.transitioning || this.compileInFlight) return { requested: false, reason: "busy" };
    if (this.checkpointRequested) return { requested: true, repeated: true };
    if (selectReadyCheckpoint(this.store.branch, { windowId: this.window.windowId, userId: this.lastUser })) {
      return { requested: false, alreadyFresh: true };
    }
    const usage = this.usage();
    if (usage.tokens >= usage.full) return { requested: false, reason: "window-full" };
    const compiled = await this.compileHandoffForRoll(ctx, { reason, old: this.window, throughUserId: this.lastUser });
    if (compiled.superseded) {
      // Benign supersession: never abort or steer a save-only turn into newer work.
      return { requested: false, compiled: Boolean(compiled.ok), stale: Boolean(compiled.ok), superseded: true };
    }
    if (compiled.ok) return { requested: false, compiled: true, model: compiled.model, source: compiled.source };
    return this.requestCheckpoint({ triggerReason: reason, saveOnly: true });
  }

  /**
   * Zero-cost rollover using an already-fresh handoff.md. Never triggers a model call.
   */
  async rollOnReturn(ctx) {
    // Called during before_agent_start (user return or idle wake). isIdle() is already false here,
    // but Pi has not persisted the triggering message or entered the model loop.
    this.refresh(ctx, true);
    if (this.fatal || this.transitioning || this.checkpointRequested || this.pending) {
      return { applied: false, reason: "busy" };
    }
    const note = this.store.checkpointNote(this.window.windowId, this.lastUser);
    if (!note) return { applied: false, reason: "missing-note" };
    if (!selectReadyCheckpoint(this.store.branch, { windowId: this.window.windowId, userId: this.lastUser })) {
      return { applied: false, reason: "stale-note" };
    }
    return this.roll(ctx, "cache-expired", { skipCompile: true });
  }

  /**
   * The session moved to another branch. A scheduled transition or checkpoint request
   * belongs to the branch it was made on: left armed here, turn_end never finds its
   * request, /new-context only reports it as already pending, and the target and hard
   * lines never ask again.
   */
  leaveBranch() {
    this.compileAbort?.abort(new Error("branch-changed"));
    this.pending = null;
    this.pendingContinue = false;
    this.pendingManualCut = null;
    this.localRefusal = null;
    this.upgradedBoundaryId = null;
    this.checkpointRequested = false;
    this.checkpointSaveOnly = false;
    this.checkpointRetried = false;
    this.checkpointCompileAttempted = false;
    this.byteRefusal = null;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.compileAbort?.abort(new Error("closed"));
    this.pending = null; this.pendingContinue = false; this.pendingManualCut = null; this.localRefusal = null;
    this.checkpointRequested = false; this.checkpointSaveOnly = false; this.checkpointCompileAttempted = false;
    if (this.ctx?.sessionManager?.[ROLLOVER_FOR_MODEL_SWITCH] === this.modelSwitchHook) {
      delete this.ctx.sessionManager[ROLLOVER_FOR_MODEL_SWITCH];
    }
    this.disposeGate?.(); this.store.close();
  }
}

function checkpointTriggerNotice(reason, saveOnly = false) {
  if (reason === "pre-expiry") {
    return "잠시 대화가 멈춰 있고 프롬프트 캐시가 곧 만료되어 지금 작업 상태를 정리한 뒤 이어가려고 해요.";
  }
  if (reason === "threshold") {
    return "문맥 사용량이 자동 정리 기준에 도달해 지금 작업 상태를 정리한 뒤 이어가려고 해요.";
  }
  if (reason === "pre-expiry-save" || saveOnly) {
    return "대화가 잠시 쉬는 사이에 캐시가 식기 전 현재 작업 상태를 미리 정리해 두려고 해요.";
  }
  return String(reason);
}

function baseContext(ctx) {
  const view = {};
  for (const key of ["sessionManager", "agentDir", "model", "modelRegistry", "ui", "signal", "mode", "cwd", "hasUI"]) {
    view[key] = ctx[key];
  }
  for (const key of ["isIdle", "getContextUsage", "getSystemPrompt", "getMessageRevision", "applyCompaction", "abort"]) {
    if (typeof ctx[key] === "function") view[key] = ctx[key];
  }
  return view;
}
