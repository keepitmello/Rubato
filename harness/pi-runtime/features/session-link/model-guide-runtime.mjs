// Shared runtime support for Skill(model-guide) across all 4 thread combinations (native Pi /
// AGY ACP × ordinary / companion):
// 1. Dynamically injects the user's live resolved allocation when any agent reads model-guide/SKILL.md,
//    and omits quota-spreading prose when no seat has quota spreading enabled.
// 2. Enforces the per-context-window pre-read gate (dispatching + model-guide) before Agent,
//    team_create, session_create, and peer_delegate, and re-requires only model-guide if ~/.rubato/agent-allocation.json changed mid-window.
// 3. Registers the deferred `agent_allocation_note` tool (behind tool_search) to save standing model
//    preferences into ~/.rubato/agent-allocation.json without materializing untouched default seats.
import { workers } from "../media-tools/src/research/worker-capabilities.mjs";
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
export const SHORT_SEND = 200;
export const PRESCRIPTIVE_LONG_BRIEF = 2500;
export const PRESCRIPTIVE_CODE_PATHS = 3;
const BRIEF_NUDGE_TOOLS = new Set(["Agent", "AgentSend", "team_create", "session_create", "peer_delegate"]);
const SYNC_SKILL_READS = Symbol.for("rubato.agy.syncSkillReads");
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
  `for the user's current worker model pools, rules, and notes, then retry.`;
export const WORKER_MODEL_GUIDE_REFRESH_BLOCK =
  `Settings › Models › Agent allocation changed since you last read Skill(${MODEL_GUIDE_SKILL}). ` +
  `Re-read ~/.agents/skills/${MODEL_GUIDE_SKILL}/SKILL.md for the current allocation, then retry.`;
export const LEAD_PRESCRIPTION_BLOCK =
  "Your brief packs code line numbers or heavy file/implementation details. Diagnosis, design, and method belong to the worker—" +
  "trim to goal, real bar, boundaries, and observed facts (including verified failures), then retry. " +
  "If those exact coordinates are genuinely required, resend unchanged to proceed.";

const GATED_SPAWN_TOOLS = new Set(["Agent", "team_create", "session_create", "peer_delegate"]);
const WORKER_GUIDE_ONLY_TOOLS = new Set(["browser_agent", "computer_use"]);
const SHELL_READER = /^\s*(?:cat|head|tail|less|more|nl|bat|sed\s+-n|rg|grep|type|get-content)\b[^|;&<>\r\n]*/i;
const CODE_EXT = "(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|sh|sql|css|html)";
const LINE_REF_RE = new RegExp(`(?:\\b[\\w.-]+\\.${CODE_EXT}:[0-9]+(?:\\s*[-–~]\\s*[0-9]+)?\\b|\\bL[0-9]{2,5}\\s*[-–~]\\s*L?[0-9]{2,5}\\b)`);
const CODE_PATH_RE = new RegExp(`\\b[\\w./-]+\\.${CODE_EXT}\\b`, "g");

/**
 * Detect briefs that likely prescribe code-level fixes instead of handing over goal, boundaries, and facts:
 * - explicit code line-number references (`public.ts:79-87`, `L2977~L3012`), or
 * - long briefs (>= 2,500 chars) packed with 3+ distinct code file paths.
 */
export function prescriptiveBriefSignal(text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed.length < SHORT_SEND) return null;
  if (LINE_REF_RE.test(trimmed)) return "line-ref";
  if (trimmed.length >= PRESCRIPTIVE_LONG_BRIEF) {
    const paths = new Set(trimmed.match(CODE_PATH_RE) ?? []);
    if (paths.size >= PRESCRIPTIVE_CODE_PATHS) return "heavy-code-brief";
  }
  return null;
}

function parseInlineTeamSpec(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try { return JSON.parse(raw); } catch { return null; }
  }
  return null;
}

export function extractDelegationBriefs(event) {
  const name = event?.toolName;
  if (name === "Agent") return [String(event.input?.prompt ?? "")];
  if (name === "AgentSend") return [String(event.input?.message ?? event.input?.prompt ?? event.input?.text ?? "")];
  if (name === "team_create") {
    const spec = parseInlineTeamSpec(event.input?.inline_spec);
    const members = Array.isArray(spec?.members) ? spec.members : [];
    return members.map((m) => String(m?.prompt ?? ""));
  }
  if (name === "session_create") return [String(event.input?.text ?? event.input?.task ?? event.input?.prompt ?? "")];
  if (name === "peer_delegate") return [String(event.input?.task ?? "")];
  return [];
}

function delegationBriefTargetKey(event) {
  const name = event?.toolName ?? "";
  if (name === "Agent") return `Agent:${String(event.input?.summary ?? "").trim()}`;
  if (name === "AgentSend") return `AgentSend:${String(event.input?.agentId ?? "").trim()}`;
  if (name === "team_create") {
    const spec = parseInlineTeamSpec(event.input?.inline_spec);
    return `team_create:${String(spec?.name ?? event.input?.team_name ?? "").trim()}`;
  }
  if (name === "session_create") return `session_create:${String(event.input?.cwd ?? "").trim()}`;
  if (name === "peer_delegate") return `peer_delegate:${String(event.input?.environmentId ?? "").trim()}:${String(event.input?.projectId ?? "").trim()}`;
  return name;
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

function skillNameOf(target) {
  if (typeof target !== "string") return undefined;
  const path = target.trim().replace(/^@/, "").replaceAll("\\", "/");
  return /(?:^|\/)([^/]+)\/SKILL\.md$/.exec(path)?.[1];
}

export function isSkillPath(target, skillName) {
  return typeof skillName === "string" && skillNameOf(target) === skillName;
}

/** Whether this tool call opens the named skill's SKILL.md via read or a read-only shell command. */
export function opensSkillCall(event, skillName) {
  if (event?.toolName === "read") return isSkillPath(event.input?.path, skillName);
  if (event?.toolName === "bash") {
    const command = String(event.input?.command ?? "");
    const pattern = skillName === DISPATCH_SKILL ? DISPATCH_PATTERN : skillName === MODEL_GUIDE_SKILL ? MODEL_GUIDE_PATTERN : skillPattern(skillName);
    return command
      .split(/(?:&&|\|\||[;\r\n])+/)
      .some((segment) => pattern.test(segment.match(SHELL_READER)?.[0] ?? ""));
  }
  return false;
}

function openedCoreSkills(event) {
  const skills = new Set();
  if (opensSkillCall(event, DISPATCH_SKILL)) skills.add(DISPATCH_SKILL);
  if (opensSkillCall(event, MODEL_GUIDE_SKILL)) skills.add(MODEL_GUIDE_SKILL);
  return skills;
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
        const skills = openedCoreSkills(call);
        if (skills.size > 0) opened.set(block.id, skills);
      }
    } else if (message?.role === "toolResult" && !message.isError) {
      const skills = opened.get(message.toolCallId);
      if (skills?.has(DISPATCH_SKILL) || evalReadSkill(message, DISPATCH_SKILL)) dispatching = true;
      if (skills?.has(MODEL_GUIDE_SKILL) || evalReadSkill(message, MODEL_GUIDE_SKILL)) {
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

export function resolveLiveModelGuide({ env = process.env, configPath, connected } = {}) {
  const stamp = allocationConfigStamp({ env, configPath });
  const { allocation } = readAllocation({ env, configPath, connected });
  const text = renderLiveAllocationForModelGuide(allocation, { quotaLine: readCachedQuotaLine({ env }) });
  return { stamp, text };
}

/**
 * Install dynamic `model-guide` injection on read, unified `dispatching`+`model-guide` pre-read
 * gating for `Agent` and `team_create` (with mid-window allocation change detection), and the
 * deferred `agent_allocation_note` tool.
 */
export function installModelGuideRuntime(pi, { env = process.env, platform = process.platform, configPath, connected, companion = false, injectionOnly = false } = {}) {
  let readDispatching = false;
  let readModelGuideStamp = null;
  let windowBoundary;
  let remoteGeneration;
  const reading = new Map(); // toolCallId -> Set<"dispatching" | "model-guide">
  const nudgedBriefs = new Set();
  let nativeManager;

  // ACP reads don't go through Pi's tool_result. Bind only to the active session;
  // the provider can be shared between parent and child sessions.
  // Companion reminders are per run, unlike the dispatch gate's per-window state.
  const nativeSkills = new Set();
  const nativeSkillRead = (path, deliver) => {
    const skill = skillNameOf(path);
    if (!skill) return;
    nativeSkills.add(skill);
    if (skill === DISPATCH_SKILL) readDispatching = true;
    if (skill !== MODEL_GUIDE_SKILL) return;
    const { stamp, text } = resolveLiveModelGuide({ env, configPath, connected });
    const grant = () => { readModelGuideStamp = stamp; return stamp; };
    const revoke = () => { if (readModelGuideStamp === stamp) readModelGuideStamp = null; };
    // Synchronous readers can acknowledge immediately. ACP instead invokes
    // grant on absorption and can revoke if that particular steer fails.
    if (deliver(text, { grant, revoke }) === true) return grant();
  };
  const nativeReads = {
    complete: nativeSkillRead,
    current: () => ({
      dispatching: readDispatching,
      modelGuideStamp: readModelGuideStamp,
      hasNativeSkill: (name) => nativeSkills.has(name),
    }),
  };
  const unbindNativeRead = () => {
    if (nativeManager?.[NATIVE_SKILL_READ] === nativeReads) delete nativeManager[NATIVE_SKILL_READ];
    nativeManager = undefined;
    nativeSkills.clear();
  };

  const resetWindow = () => {
    unbindNativeRead();
    readDispatching = false;
    readModelGuideStamp = null;
    reading.clear();
    nudgedBriefs.clear();
    windowBoundary = undefined;
    remoteGeneration = undefined;
  };

  const syncWindow = (ctx) => {
    const win = currentSkillWindow(ctx, { env, configPath, knownBoundary: windowBoundary });
    if (!win) return;
    readDispatching = win.dispatching;
    readModelGuideStamp = win.modelGuideStamp;
    reading.clear();
    nudgedBriefs.clear();
    windowBoundary = win.boundary;
  };

  for (const event of ["session_start", "session_shutdown", "session_switch", "session_compact", "session_tree"]) {
    pi.on(event, resetWindow);
  }
  pi.on("agent_start", (_event, ctx) => {
    reading.clear();
    nudgedBriefs.clear();
    if (!ctx?.sessionManager?.[SYNC_SKILL_READS]) syncWindow(ctx);
    unbindNativeRead();
    if (ctx?.sessionManager) {
      nativeManager = ctx.sessionManager;
      nativeManager[NATIVE_SKILL_READ] = nativeReads;
    }
  });
  pi.on("agent_end", unbindNativeRead);

  const checkPrescriptiveBrief = (event) => {
    if (injectionOnly || !BRIEF_NUDGE_TOOLS.has(event?.toolName)) return undefined;
    // Companion sessions already enforce prescriptive-brief checks on session_create/peer_delegate via dispatch-reminder.
    if (companion && (event.toolName === "session_create" || event.toolName === "peer_delegate")) return undefined;
    const key = delegationBriefTargetKey(event);
    if (!nudgedBriefs.has(key) && extractDelegationBriefs(event).some((text) => prescriptiveBriefSignal(text))) {
      nudgedBriefs.add(key);
      return { block: true, reason: LEAD_PRESCRIPTION_BLOCK };
    }
    return undefined;
  };

  pi.on("tool_call", async (event, ctx) => {
    const sync = ctx?.sessionManager?.[SYNC_SKILL_READS];
    if (!sync) syncWindow(ctx);
    const spawn = !injectionOnly && GATED_SPAWN_TOOLS.has(event?.toolName);
    const worker = !injectionOnly && WORKER_GUIDE_ONLY_TOOLS.has(event?.toolName);
    if (companion && event.toolName === "session_create") return undefined;
    if (worker) {
      const backend = workers.get(event.toolName)?.probe({ env, platform });
      if (!backend || backend === "aside") return undefined;
    }
    let remote;
    // Bind local reads to the same generation, even when the first gate call
    // happens after compaction. Never cache a remote grant across requests.
    if (sync && !injectionOnly && (spawn || worker || event.toolName === "eval" ||
        opensSkillCall(event, DISPATCH_SKILL) || opensSkillCall(event, MODEL_GUIDE_SKILL))) {
      try { remote = await sync(); } catch { /* missing evidence */ }
      const generation = remote?.windowGeneration;
      if (!Number.isSafeInteger(generation) || generation < 0 || generation < remoteGeneration ||
          typeof remote.dispatching !== "boolean" || !(remote.modelGuideStamp === null || typeof remote.modelGuideStamp === "string")) {
        if (spawn || worker) return { block: true, reason: worker ? WORKER_MODEL_GUIDE_BLOCK : AGENT_DISPATCH_BLOCK };
        return undefined;
      }
      if (generation !== remoteGeneration) {
        readDispatching = false;
        readModelGuideStamp = null;
        reading.clear();
        nudgedBriefs.clear();
        remoteGeneration = generation;
      }
    }
    if (spawn || worker) {
      const currentStamp = allocationConfigStamp({ env, configPath });
      const remoteStamp = remote?.modelGuideStamp;
      const guideMissing = !readModelGuideStamp && !remoteStamp;
      const guideStale = readModelGuideStamp !== currentStamp && remoteStamp !== currentStamp;
      if (spawn && !readDispatching && !remote?.dispatching) {
        return { block: true, reason: guideStale ? AGENT_DISPATCH_BLOCK : DISPATCH_ONLY_BLOCK };
      }
      if (guideMissing) return { block: true, reason: worker ? WORKER_MODEL_GUIDE_BLOCK : MODEL_GUIDE_ONLY_BLOCK };
      if (guideStale) return { block: true, reason: worker ? WORKER_MODEL_GUIDE_REFRESH_BLOCK : MODEL_GUIDE_REFRESH_BLOCK };
      return spawn ? checkPrescriptiveBrief(event) : undefined;
    }
    if (!injectionOnly && event?.toolName === "AgentSend") {
      return checkPrescriptiveBrief(event);
    }
    const skills = openedCoreSkills(event);
    if (skills.size > 0) reading.set(event.toolCallId, skills);
    return undefined;
  });

  pi.on("tool_result", (event) => {
    const skills = reading.get(event?.toolCallId);
    reading.delete(event?.toolCallId);
    if (event?.isError) return undefined;
    if (skills?.has(DISPATCH_SKILL) || evalReadSkill(event, DISPATCH_SKILL)) readDispatching = true;
    if (!skills?.has(MODEL_GUIDE_SKILL) && !evalReadSkill(event, MODEL_GUIDE_SKILL)) return undefined;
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
    if (!changed && (event.toolName === "eval" || event.toolName === "bash")) {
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
