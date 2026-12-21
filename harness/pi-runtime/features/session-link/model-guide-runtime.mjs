// Shared runtime support for Skill(model-guide) across all 4 thread combinations (native Pi /
// AGY ACP × ordinary / companion):
// 1. Dynamically injects the user's live resolved allocation when any agent reads model-guide/SKILL.md,
//    and omits quota-spreading prose when no seat has quota spreading enabled.
// 2. Enforces the per-context-window pre-read gate (dispatching + model-guide) before Agent and
//    team_create, and re-requires only model-guide if ~/.rubato/agent-allocation.json changed mid-window.
// 3. Registers the deferred `agent_allocation_note` tool (behind tool_search) to save standing model
//    preferences into ~/.rubato/agent-allocation.json without materializing untouched default seats.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  LIVE_ALLOCATION_START,
  allocationConfigStamp,
  injectModelGuideAllocation,
  mutateAllocationNotes,
  readAllocation,
  readCachedQuotaLine,
  renderLiveAllocationForModelGuide,
} from "./agent-allocation.mjs";

export const DISPATCH_SKILL = "dispatching";
export const MODEL_GUIDE_SKILL = "model-guide";
export const ALLOCATION_NOTE_TOOL = "agent_allocation_note";
const NATIVE_SKILL_READ = Symbol.for("rubato.agy.skillRead");

export const AGENT_DISPATCH_BLOCK =
  `Before spawning an agent or team, read Skill(${DISPATCH_SKILL}) (~/.agents/skills/${DISPATCH_SKILL}/SKILL.md) ` +
  `and Skill(${MODEL_GUIDE_SKILL}) (~/.agents/skills/${MODEL_GUIDE_SKILL}/SKILL.md), then retry.`;
export const DISPATCH_ONLY_BLOCK =
  `Before spawning an agent or team, read Skill(${DISPATCH_SKILL}) (~/.agents/skills/${DISPATCH_SKILL}/SKILL.md), then retry.`;
export const MODEL_GUIDE_ONLY_BLOCK =
  `Before spawning an agent or team, read Skill(${MODEL_GUIDE_SKILL}) (~/.agents/skills/${MODEL_GUIDE_SKILL}/SKILL.md), then retry.`;
export const MODEL_GUIDE_REFRESH_BLOCK =
  `Settings › Models › Agent allocation changed since you last read Skill(${MODEL_GUIDE_SKILL}). ` +
  `Re-read ~/.agents/skills/${MODEL_GUIDE_SKILL}/SKILL.md for the current allocation (no need to re-read ${DISPATCH_SKILL}), then retry.`;
export const WORKER_MODEL_GUIDE_BLOCK =
  `Before running this worker, read Skill(${MODEL_GUIDE_SKILL}) (~/.agents/skills/${MODEL_GUIDE_SKILL}/SKILL.md) ` +
  `for the user's current Browser & Computer use allocation, rules, and notes, then retry.`;
export const WORKER_MODEL_GUIDE_REFRESH_BLOCK =
  `Settings › Models › Agent allocation changed since you last read Skill(${MODEL_GUIDE_SKILL}). ` +
  `Re-read ~/.agents/skills/${MODEL_GUIDE_SKILL}/SKILL.md for the current allocation, then retry.`;

const GATED_SPAWN_TOOLS = new Set(["Agent", "team_create", "session_create"]);
const WORKER_GUIDE_ONLY_TOOLS = new Set(["browser_agent", "computer_use"]);
const SHELL_READER = /^\s*(?:cat|head|tail|less|more|nl|bat|sed\s+-n|rg|grep)\b[^|;&<>]*/;

function isBrowserAgentEgo(env = process.env) {
  const path = env.RUBATO_BROWSER_AGENT_CONFIG
    ?? join(env.HOME ?? env.USERPROFILE ?? homedir(), ".rubato", "browser-agent.json");
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed?.backend === "ego";
  } catch {
    return false;
  }
}
const NOTE_KEYWORDS = Object.freeze([
  "model", "allocation", "note", "preference", "memory", "model-guide", "effort", "seat", "standing", "rule",
  "모델", "배치", "메모", "선호", "규칙", "기억", "저장",
]);

function skillPattern(name) {
  return new RegExp(`(?:^|[\\\\/])${name}[\\\\/]SKILL\\.md(?:$|[\\s'"])`);
}

const DISPATCH_PATTERN = skillPattern(DISPATCH_SKILL);
const MODEL_GUIDE_PATTERN = skillPattern(MODEL_GUIDE_SKILL);

export function isSkillPath(target, skillName) {
  if (typeof target !== "string") return false;
  const cleaned = target.trim().replace(/^@/, "");
  const path = cleaned.replaceAll("\\", "/");
  const suffix = `${skillName}/SKILL.md`;
  return path === suffix || path.endsWith(`/${suffix}`);
}

/** Whether this tool call opens the named skill's SKILL.md via read or a read-only shell command. */
export function opensSkillCall(event, skillName) {
  if (event?.toolName === "read") return isSkillPath(event.input?.path, skillName);
  if (event?.toolName === "bash") {
    const command = String(event.input?.command ?? "");
    const pattern = skillName === DISPATCH_SKILL ? DISPATCH_PATTERN : skillName === MODEL_GUIDE_SKILL ? MODEL_GUIDE_PATTERN : skillPattern(skillName);
    return SHELL_READER.test(command) && pattern.test(command);
  }
  return false;
}

// The eval prelude reads files itself. Only successful kernel reads are evidence,
// not path literals in code or text returned by an arbitrary tool.
export function evalReadSkill(event, name) {
  return event?.toolName === "eval" && !event.isError && !event.details?.isError &&
    Array.isArray(event.details?.statusEvents) &&
    event.details.statusEvents.some(item => item?.op === "read" && item.chars > 0 && isSkillPath(item.path, name));
}

function isWindowBoundary(entry) {
  if (entry?.type === "compaction") return true;
  const message = entry?.type === "message" ? entry.message : undefined;
  return message?.role === "assistant" && Array.isArray(message.content) &&
    message.content.some((block) => block?.type === "providerNative" && block.subtype === "compaction" &&
      block.raw?.type === "compaction" && typeof block.raw.content === "string" && block.raw.content.length > 0);
}

/**
 * Rebuild the current context window's skill reads from the session branch.
 * Returns `undefined` when no branch API is present; returns `{ boundary, dispatching, modelGuideStamp }`
 * when present (for in-memory AGY sessions, branch is `[]` and boundary is `null`).
 */
export function currentSkillWindow(ctx, { env = process.env, configPath, knownBoundary } = {}) {
  const branch = ctx?.sessionManager?.getBranch?.();
  if (!Array.isArray(branch)) return undefined;
  const start = branch.findLastIndex(isWindowBoundary);
  const boundary = start < 0 ? null : String(branch[start].id ?? start);
  if (boundary === knownBoundary) return undefined;
  const opened = new Map();
  let dispatching = false;
  let modelGuideStamp = null;
  for (const entry of branch.slice(start + 1)) {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== "toolCall") continue;
        const call = { toolName: block.name, input: block.arguments };
        if (opensSkillCall(call, DISPATCH_SKILL)) opened.set(block.id, DISPATCH_SKILL);
        else if (opensSkillCall(call, MODEL_GUIDE_SKILL)) opened.set(block.id, MODEL_GUIDE_SKILL);
      }
    } else if (message?.role === "toolResult" && !message.isError) {
      const skill = opened.get(message.toolCallId);
      if (skill === DISPATCH_SKILL || evalReadSkill(message, DISPATCH_SKILL)) dispatching = true;
      if (skill === MODEL_GUIDE_SKILL || evalReadSkill(message, MODEL_GUIDE_SKILL)) {
        const recorded = message.details?.modelGuideAllocationStamp;
        if (typeof recorded === "string") modelGuideStamp = recorded;
        else if (!message.details?.nativeRead && message.toolName !== "eval") {
          // Legacy Rubato reads predate recorded allocation stamps. Stock ACP reads
          // without a stamp only saw a placeholder, never the user's allocation.
          modelGuideStamp = allocationConfigStamp({ env, configPath });
        }
      }
    }
  }
  return { boundary, dispatching, modelGuideStamp };
}

/** Create the deferred `agent_allocation_note` tool definition (catalogued behind tool_search). */
export function createAllocationNoteTool({ env = process.env, configPath } = {}) {
  return {
    name: ALLOCATION_NOTE_TOOL,
    label: "Agent allocation notes",
    description:
      "Add, remove, or list standing model preferences and notes in Settings › Models › Agent allocation (~/.rubato/agent-allocation.json). " +
      "Use for lasting user preferences, seat/task rules, or performance comparisons; never for one-off per-task model instructions. " +
      "Untouched seats remain unset and keep following upstream defaults.",
    searchKeywords: NOTE_KEYWORDS,
    executionMode: "serial",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["add", "remove", "list"],
          description: "add: save a new standing note; remove: delete notes matching text; list: return current notes.",
        },
        text: {
          type: "string",
          description: "Standing note text to add, or exact/substring text to remove. Required for add and remove.",
        },
      },
    },
    async execute(_id, params) {
      const result = mutateAllocationNotes({ action: params.action, text: params.text }, { env, configPath });
      let summary;
      if (result.action === "list") {
        summary = result.notes.length > 0
          ? `Standing model notes (${result.notes.length}):\n${result.notes.map((n) => `- ${n}`).join("\n")}`
          : "No standing model notes saved.";
      } else if (result.action === "add") {
        summary = result.added
          ? `Saved standing model note: "${result.note}" (${result.notes.length} total). Mention this to the user in one short line.`
          : `That standing model note is already saved: "${result.note}".`;
      } else {
        summary = result.removed.length > 0
          ? `Removed ${result.removed.length} standing model note${result.removed.length === 1 ? "" : "s"}: ${result.removed.map((n) => `"${n}"`).join(", ")}.`
          : `No standing model note matched "${params.text ?? ""}".`;
      }
      return { content: [{ type: "text", text: summary }], details: result };
    },
  };
}

/**
 * Install dynamic `model-guide` injection on read, unified `dispatching`+`model-guide` pre-read
 * gating for `Agent` and `team_create` (with mid-window allocation change detection), and the
 * deferred `agent_allocation_note` tool.
 */
export function installModelGuideRuntime(pi, { env = process.env, configPath, connected, companion = false, isBrowserEgo, injectionOnly = false } = {}) {
  const browserIsEgo = typeof isBrowserEgo === "function" ? isBrowserEgo : () => isBrowserAgentEgo(env);
  let readDispatching = false;
  let readModelGuideStamp = null;
  let windowBoundary;
  const reading = new Map(); // toolCallId -> "dispatching" | "model-guide"
  let nativeManager;

  // ACP reads don't go through Pi's tool_result. Bind only to the active session;
  // the provider can be shared between parent and child sessions.
  const nativeSkillRead = (path, deliver) => {
    if (isSkillPath(path, DISPATCH_SKILL)) readDispatching = true;
    if (!isSkillPath(path, MODEL_GUIDE_SKILL)) return;
    const stamp = allocationConfigStamp({ env, configPath });
    const { allocation } = readAllocation({ env, configPath, connected });
    const live = renderLiveAllocationForModelGuide(allocation, { quotaLine: readCachedQuotaLine({ env }) });
    if (!deliver(live)) return;
    readModelGuideStamp = stamp;
    return stamp;
  };
  const nativeReads = {
    complete: nativeSkillRead,
    current: () => ({ dispatching: readDispatching, modelGuideStamp: readModelGuideStamp }),
  };
  const unbindNativeRead = () => {
    if (nativeManager?.[NATIVE_SKILL_READ] === nativeReads) delete nativeManager[NATIVE_SKILL_READ];
    nativeManager = undefined;
  };

  const resetWindow = () => {
    unbindNativeRead();
    readDispatching = false;
    readModelGuideStamp = null;
    reading.clear();
    windowBoundary = undefined;
  };

  const syncWindow = (ctx) => {
    const win = currentSkillWindow(ctx, { env, configPath, knownBoundary: windowBoundary });
    if (!win) return;
    readDispatching = win.dispatching;
    readModelGuideStamp = win.modelGuideStamp;
    reading.clear();
    windowBoundary = win.boundary;
  };

  for (const event of ["session_start", "session_shutdown", "session_switch", "session_compact", "session_tree"]) {
    pi.on(event, resetWindow);
  }
  pi.on("agent_start", (_event, ctx) => {
    reading.clear();
    syncWindow(ctx);
    unbindNativeRead();
    if (ctx?.sessionManager) {
      nativeManager = ctx.sessionManager;
      nativeManager[NATIVE_SKILL_READ] = nativeReads;
    }
  });
  pi.on("agent_end", unbindNativeRead);

  pi.on("tool_call", (event, ctx) => {
    syncWindow(ctx);
    if (!injectionOnly && GATED_SPAWN_TOOLS.has(event?.toolName)) {
      // In companion sessions, dispatch-reminder.mjs owns the Korean DISPATCH_BLOCK on session_create.
      if (companion && event.toolName === "session_create") return undefined;
      const currentStamp = allocationConfigStamp({ env, configPath });
      const guideMissing = readModelGuideStamp === null;
      const guideStale = !guideMissing && readModelGuideStamp !== currentStamp;
      if (!readDispatching && (guideMissing || guideStale)) return { block: true, reason: AGENT_DISPATCH_BLOCK };
      if (!readDispatching) return { block: true, reason: DISPATCH_ONLY_BLOCK };
      if (guideMissing) return { block: true, reason: MODEL_GUIDE_ONLY_BLOCK };
      if (guideStale) return { block: true, reason: MODEL_GUIDE_REFRESH_BLOCK };
      return undefined;
    }
    if (!injectionOnly && WORKER_GUIDE_ONLY_TOOLS.has(event?.toolName)) {
      if (event.toolName === "browser_agent" && !browserIsEgo()) return undefined;
      const currentStamp = allocationConfigStamp({ env, configPath });
      const guideMissing = readModelGuideStamp === null;
      const guideStale = !guideMissing && readModelGuideStamp !== currentStamp;
      if (guideMissing) return { block: true, reason: WORKER_MODEL_GUIDE_BLOCK };
      if (guideStale) return { block: true, reason: WORKER_MODEL_GUIDE_REFRESH_BLOCK };
      return undefined;
    }
    if (opensSkillCall(event, DISPATCH_SKILL)) reading.set(event.toolCallId, DISPATCH_SKILL);
    else if (opensSkillCall(event, MODEL_GUIDE_SKILL)) reading.set(event.toolCallId, MODEL_GUIDE_SKILL);
    return undefined;
  });

  pi.on("tool_result", (event) => {
    const skill = reading.get(event?.toolCallId);
    reading.delete(event?.toolCallId);
    if (event?.isError) return undefined;
    if (skill === DISPATCH_SKILL || evalReadSkill(event, DISPATCH_SKILL)) readDispatching = true;
    if (skill !== MODEL_GUIDE_SKILL && !evalReadSkill(event, MODEL_GUIDE_SKILL)) return undefined;
    const stamp = allocationConfigStamp({ env, configPath });
    readModelGuideStamp = stamp;
    let allocation;
    try {
      allocation = readAllocation({ env, configPath, connected }).allocation;
    } catch {
      return { details: { ...(event.details && typeof event.details === "object" ? event.details : {}), modelGuideAllocationStamp: stamp } };
    }
    const quotaLine = readCachedQuotaLine({ env });
    const parts = Array.isArray(event.content) ? event.content : [];
    let changed = false;
    const nextContent = parts.map((part) => {
      if (part?.type !== "text" || typeof part.text !== "string") return part;
      if (!part.text.includes(LIVE_ALLOCATION_START)) return part;
      const injected = injectModelGuideAllocation(part.text, allocation, { quotaLine });
      if (injected !== part.text) changed = true;
      return { ...part, text: injected };
    });
    // A helper may return just a slice, or save the text in its persistent kernel.
    // In either case the caller still needs the current model rules before dispatch.
    if (!changed && event.toolName === "eval") {
      nextContent.push({ type: "text", text: renderLiveAllocationForModelGuide(allocation, { quotaLine }) });
      changed = true;
    }
    const nextDetails = {
      ...(event.details && typeof event.details === "object" ? event.details : {}),
      modelGuideAllocationStamp: stamp,
    };
    return changed ? { content: nextContent, details: nextDetails } : { details: nextDetails };
  });

  if (!injectionOnly && typeof pi.registerTool === "function") {
    pi.registerTool(createAllocationNoteTool({ env, configPath }));
  }
}

/** A companion's separate brief/holder guard needs reads before ACP journals the turn. */
export function activeSkillReads(ctx) {
  return ctx?.sessionManager?.[NATIVE_SKILL_READ]?.current();
}
