// A check before the companion hands work to a lead: `session_create` (always a brief) and a
// `session_send` long enough to be one. The call is stopped once with one line that points at the two
// skills, and goes through once this context window has read both. The skill's own "read before every
// spawn" never reaches a companion, which starts leads with session tools instead of `Agent`, and a
// reminder after the send came too late: the brief had already left.
//
// The one condition to pass is the two reads, nothing else: a second try with no reading is stopped
// again. Reads persist for the rest of the current context window (so dispatching several leads does
// not reload ~17.5KB of the same two skill files on every turn), and reset on compaction, branch
// switch, or context-notes window cut. The window's reads are rebuilt from the branch, so a restart of
// the same session keeps what the transcript shows was read. A short `session_send` (under SHORT_SEND
// chars: a stop, a yes, a decision handed on) is an operating message, not a brief, and is never
// stopped. The skills' content is not carried here; the line only says what to read and to do.
//
// Only a companion session loads this (bootstrap.mjs adds companion-home for RUBATO_PI_ROLE=companion), so a
// lead or any other conversation never sees it.
//
// Once the reads pass, a `session_create` (unless `fresh: true`) into a folder where the companion
// already has an active lead (followed in the panel, or currently running/waiting in session_list)
// or a recently finished lead whose prompt cache is still warm (`cache.state === "warm"`, matching
// `session_list` and `session_send`'s `cold_context` gate) is stopped once more with those leads
// listed, so the choice between sending to the lead that holds the work and starting a new one is
// made with them in view. Cold or unknown-cache finished leads are excluded so the guard never
// nudges the companion into a `session_send` `cold_context` refusal loop. Passing `fresh: true`
// skips this pause from the first call; otherwise the same folder goes through on the next try in
// this context window. Rules alone did not do it: Segno read the dispatching skill 224 times in
// 12-04..06 and still sent an audit's fixes to a new lead instead of the one that built the work
// (intent segno-lead-depth).
import { readFileSync } from "node:fs";
import path from "node:path";
import { companionHomeFor } from "./home.mjs";
import { allocationConfigStamp } from "../session-link/agent-allocation.mjs";
import { activeSkillReads, currentSkillWindow, evalReadSkill, MODEL_GUIDE_REFRESH_BLOCK, opensSkillCall } from "../session-link/model-guide-runtime.mjs";

export const DISPATCH_SKILL = "dispatching";
export const MODEL_SKILL = "model-guide";
const SKILLS = [DISPATCH_SKILL, MODEL_SKILL];
export const SHORT_SEND = 200;
export const PRESCRIPTIVE_LONG_BRIEF = 2500;
export const PRESCRIPTIVE_CODE_PATHS = 3;
export const DISPATCH_BLOCK = `일을 넘기기 전에 skill(${DISPATCH_SKILL})(~/.agents/skills/${DISPATCH_SKILL}/SKILL.md)로 브리프를 쓰고 ` +
  `skill(${MODEL_SKILL})(~/.agents/skills/${MODEL_SKILL}/SKILL.md)로 모델을 고른 뒤 다시 보내.`;
export const SEND_DISPATCH_BLOCK = `일을 넘기기 전에 skill(${DISPATCH_SKILL})(~/.agents/skills/${DISPATCH_SKILL}/SKILL.md)로 브리프를 쓴 뒤 다시 보내.`;
export const PRESCRIPTION_BLOCK =
  "브리프에 코드 줄번호나 구현 상세가 많이 들어가 있어. 진단·설계·구현 방법은 리드 몫이야 — " +
  "목표, 완료 기준, 금지 경계, 관측된 사실(검증된 실패 이력 포함)만 남기고 줄여서 보내. " +
  "꼭 필요한 좌표라면 그대로 다시 보내면 통과해.";
export { MODEL_GUIDE_REFRESH_BLOCK };
/** How long a finished lead still counts as holding work in its folder. */
export const HOLDER_WINDOW_MS = 48 * 60 * 60 * 1000;
const HOLDER_ROWS = 6;
const STATE_WORD = { running: "작업 중", asked: "나한테 물음", queued: "대기" };
const ACTIVE_STATUS = new Set(["starting", "running", "waiting"]);
const CODE_EXT = "(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|sh|sql|css|html)";
const LINE_REF_RE = new RegExp(`(?:\\b[\\w.-]+\\.${CODE_EXT}:[0-9]+(?:\\s*[-–~]\\s*[0-9]+)?\\b|\\bL[0-9]{2,5}\\s*[-–~]\\s*L?[0-9]{2,5}\\b)`);
const CODE_PATH_RE = new RegExp(`\\b[\\w./-]+\\.${CODE_EXT}\\b`, "g");

function clock(at) {
  if (!Number.isFinite(at)) return "";
  const d = new Date(at);
  return `${d.getMonth() + 1}-${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Whether a session's prompt cache (as `session_list` reports it) is warm right now. */
export function isWarmCache(cache, nowMs = Date.now()) {
  if (cache?.state !== "warm") return false;
  if (Number.isFinite(cache.expiresAt) && cache.expiresAt <= nowMs) return false;
  return true;
}

function formatWarmCache(cache, nowMs) {
  if (!isWarmCache(cache, nowMs)) return "";
  const mins = Number.isFinite(cache.expiresAt)
    ? Math.max(0, Math.floor((cache.expiresAt - nowMs) / 60000))
    : Number.isFinite(cache.minutesLeft) ? cache.minutesLeft : null;
  const warm = Number.isFinite(cache.warmingUntil) ? ", 워밍" : "";
  return mins === null ? `, 캐시 warm${warm}` : `, 캐시 ${mins}m${warm}`;
}

/** The panel the control tower writes beside the companion's chat (companion.mjs writePanel); empty when unreadable. */
export function readCompanionPanel(env = process.env) {
  try {
    const panel = JSON.parse(readFileSync(path.join(companionHomeFor(env), "panel.json"), "utf8"));
    return { leads: Array.isArray(panel?.leads) ? panel.leads : [], finished: Array.isArray(panel?.finished) ? panel.finished : [] };
  } catch {
    return { leads: [], finished: [] };
  }
}

/**
 * The leads that still hold reusable work in `cwd`: the ones active now (followed in the panel, or
 * live-active in `sessions`), followed by recently finished leads whose prompt cache is warm.
 * Cold or unknown-cache finished leads are left out so we never point the companion at a lead
 * whose cache has cooled (or that `session_send` would refuse with `cold_context`).
 */
export function holdersIn(panel, cwd, now = Date.now(), sessions = null) {
  const same = (row) => typeof row?.cwd === "string" && path.resolve(row.cwd) === cwd;
  const byId = sessions instanceof Map ? sessions
    : Array.isArray(sessions) ? new Map(sessions.map((item) => [item?.sessionId, item]))
    : null;
  const live = panel.leads.filter(same).map((row) => `· ${row.title ?? row.sessionId} (${STATE_WORD[row.state] ?? "작업 중"}, ${row.sessionId})`);
  const liveIds = new Set(panel.leads.filter(same).map((row) => row.sessionId));
  const reopened = [];
  const warmDone = [];
  const recentFinished = panel.finished
    .filter((row) => same(row) && !liveIds.has(row.sessionId) && Number.isFinite(row.at) && now - row.at <= HOLDER_WINDOW_MS)
    .sort((a, b) => b.at - a.at);
  for (const row of recentFinished) {
    const info = byId?.get(row.sessionId);
    if (info && ACTIVE_STATUS.has(info.status)) {
      const word = info.status === "waiting" ? STATE_WORD.asked : STATE_WORD.running;
      reopened.push(`· ${row.title ?? row.sessionId} (${word}, ${row.sessionId})`);
    } else if (isWarmCache(info?.cache, now)) {
      const label = row.outcome === "completed" ? "끝남" : row.outcome ?? "끝남";
      warmDone.push(`· ${row.title ?? row.sessionId} (${label} ${clock(row.at)}${formatWarmCache(info.cache, now)}, ${row.sessionId})`);
    }
  }
  return [...live, ...reopened, ...warmDone].slice(0, HOLDER_ROWS);
}

export function holderBlock(rows) {
  return `이 폴더엔 내가 맡긴 리드가 이미 있어:\n${rows.join("\n")}\n` +
    "같은 목표(검수에서 나온 수정, 다음 단계, 오픈 뒤 고칠 것)면 새로 띄우지 말고 session_send로 그 리드에 보내. " +
    "다른 목표거나, 리드 결과를 따로 검수하거나, 기존 리드가 누적 패치 틀에 묶여 백지 재설계가 필요하거나, 돌던 일과 무관한 긴급 건이면 fresh: true로 띄우거나 그대로 다시 띄워.";
}

/** Extract the brief body from a local or remote handoff tool call. */
export function briefText(event) {
  const name = event?.toolName;
  if (name === "session_create") return String(event.input?.text ?? event.input?.task ?? event.input?.prompt ?? "");
  if (name === "session_send") return String(event.input?.text ?? "");
  if (name === "peer_delegate") return String(event.input?.task ?? "");
  if (name === "peer_thread_send") return String(event.input?.message ?? "");
  return "";
}

/** Whether this call hands over work: a new lead (local or remote), or a message long enough to be a brief. */
export function sendsBrief(event) {
  if (event?.toolName === "session_create" || event?.toolName === "peer_delegate") return true;
  if (event?.toolName === "session_send" || event?.toolName === "peer_thread_send") {
    return briefText(event).trim().length >= SHORT_SEND;
  }
  return false;
}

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

function briefTargetKey(event, cwd) {
  const name = event?.toolName ?? "";
  if (name === "session_create") return `${name}:${cwd ?? ""}`;
  if (name === "session_send") return `${name}:${event.input?.sessionId ?? ""}`;
  if (name === "peer_delegate") return `${name}:${event.input?.environmentId ?? ""}:${event.input?.projectId ?? ""}`;
  if (name === "peer_thread_send") return `${name}:${event.input?.environmentId ?? ""}:${event.input?.remoteThreadId ?? ""}`;
  return name;
}

export function installDispatchReminder(pi, { env = process.env, sessionLink, readPanel = () => readCompanionPanel(env), listSessions, now = Date.now } = {}) {
  const read = new Set();
  const reading = new Map();
  const shownFolders = new Set();
  const nudgedBriefs = new Set();
  let modelGuideStamp = null;
  let windowBoundary;
  const fetchSessions = listSessions ?? (typeof sessionLink?.list === "function"
    ? async (cwd) => (await sessionLink.list({ cwd, limit: 50 }))?.sessions ?? []
    : null);

  const resetWindow = () => {
    read.clear();
    reading.clear();
    shownFolders.clear();
    nudgedBriefs.clear();
    modelGuideStamp = null;
    windowBoundary = undefined;
  };
  const syncWindow = (ctx) => {
    const window = currentSkillWindow(ctx, { env, knownBoundary: windowBoundary });
    if (!window) return;
    read.clear();
    reading.clear();
    shownFolders.clear();
    nudgedBriefs.clear();
    if (window.dispatching) read.add(DISPATCH_SKILL);
    if (window.modelGuideStamp !== null) read.add(MODEL_SKILL);
    modelGuideStamp = window.modelGuideStamp;
    windowBoundary = window.boundary;
  };
  // The folder a new lead would start in; none when the call names no folder and the session has none.
  const targetFolder = (event, ctx) => {
    const own = ctx?.cwd ?? ctx?.sessionManager?.getCwd?.();
    const base = typeof own === "string" && own ? own : undefined;
    const asked = typeof event.input?.cwd === "string" && event.input.cwd ? event.input.cwd : undefined;
    if (asked === undefined) return base && path.resolve(base);
    return path.isAbsolute(asked) ? path.resolve(asked) : base ? path.resolve(base, asked) : undefined;
  };
  const holderCheck = async (event, ctx) => {
    if (event?.toolName !== "session_create") return undefined;
    if (event.input?.fresh === true) return undefined;
    const cwd = targetFolder(event, ctx);
    if (!cwd || shownFolders.has(cwd)) return undefined;
    const panel = readPanel();
    const at = now();
    const hasRecentFinished = panel.finished.some(
      (row) => typeof row?.cwd === "string" && path.resolve(row.cwd) === cwd && Number.isFinite(row.at) && at - row.at <= HOLDER_WINDOW_MS,
    );
    let sessions = null;
    if (hasRecentFinished && fetchSessions) {
      try { sessions = await fetchSessions(cwd); }
      catch { sessions = null; }
    }
    const rows = holdersIn(panel, cwd, at, sessions);
    if (rows.length === 0) return undefined;
    shownFolders.add(cwd);
    return { block: true, reason: holderBlock(rows) };
  };

  for (const event of ["session_start", "session_shutdown", "session_switch", "session_compact", "session_tree"]) {
    pi.on(event, resetWindow);
  }
  pi.on("agent_start", (_event, ctx) => {
    reading.clear();
    nudgedBriefs.clear();
    syncWindow(ctx);
  });
  pi.on("tool_call", (event, ctx) => {
    syncWindow(ctx);
    if (sendsBrief(event)) {
      const live = activeSkillReads(ctx);
      const dispatched = live ? live.dispatching : read.has(DISPATCH_SKILL);
      const isNewLead = event?.toolName === "session_create" || event?.toolName === "peer_delegate";
      if (isNewLead) {
        const stamp = live ? live.modelGuideStamp : modelGuideStamp;
        if (!dispatched || stamp === null) return { block: true, reason: DISPATCH_BLOCK };
        const currentStamp = allocationConfigStamp({ env });
        if (stamp !== currentStamp) {
          return { block: true, reason: MODEL_GUIDE_REFRESH_BLOCK };
        }
        if (event?.toolName === "session_create") {
          return Promise.resolve(holderCheck(event, ctx)).then((held) => {
            if (held) return held;
            const key = briefTargetKey(event, targetFolder(event, ctx));
            if (!nudgedBriefs.has(key) && prescriptiveBriefSignal(briefText(event))) {
              nudgedBriefs.add(key);
              return { block: true, reason: PRESCRIPTION_BLOCK };
            }
            return undefined;
          });
        }
      } else if (!dispatched) {
        return { block: true, reason: SEND_DISPATCH_BLOCK };
      }
      const key = briefTargetKey(event, targetFolder(event, ctx));
      if (!nudgedBriefs.has(key) && prescriptiveBriefSignal(briefText(event))) {
        nudgedBriefs.add(key);
        return { block: true, reason: PRESCRIPTION_BLOCK };
      }
      return undefined;
    }
    const matched = SKILLS.filter((skill) => opensSkillCall(event, skill));
    if (matched.length > 0) reading.set(event.toolCallId, new Set(matched));
    return undefined;
  });
  // A read that failed has not opened the skill.
  pi.on("tool_result", (event) => {
    const skills = reading.get(event?.toolCallId);
    reading.delete(event?.toolCallId);
    if (event?.isError) return undefined;
    if (skills?.has(DISPATCH_SKILL) || evalReadSkill(event, DISPATCH_SKILL)) read.add(DISPATCH_SKILL);
    if (skills?.has(MODEL_SKILL) || evalReadSkill(event, MODEL_SKILL)) {
      read.add(MODEL_SKILL);
      modelGuideStamp = event.details?.modelGuideAllocationStamp ?? allocationConfigStamp({ env });
    }
    return undefined;
  });
}
