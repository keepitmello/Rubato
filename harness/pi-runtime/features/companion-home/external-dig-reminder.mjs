// A non-blocking harness reminder emitted when a companion repeatedly digs into external
// project repositories, raw session logs, or runs direct SSH commands inside its own turn.
// Delivered as a separate hidden steer message (`triggerTurn: false`, `deliverAs: "steer"`),
// never mutating `tool_result.content` (matching prompt-piece-reminder.mjs).
//
// 1-2 quick lookups are untouched so light desk checks stay frictionless. On the 3rd external
// code/log access in one turn—or on a direct `ssh` command—it emits one reminder per turn.
// Only a companion session loads this (via companion-home/index.mjs).
import os from "node:os";
import path from "node:path";
import { segnoPaths } from "./home.mjs";

export const EXTERNAL_DIG_REMINDER_TYPE = "rubato-companion.external-dig-reminder";
export const EXTERNAL_DIG_THRESHOLD = 3;
export const EXTERNAL_DIG_REMINDER =
  "외부 코드·로그·원격 서버 탐색이 이어지고 있어. 원인 분석·로그 대조·수정은 리드 몫이야 — " +
  "지금 관측된 증상과 목표만 리드에게 넘겨서 끝까지 확인하게 해.";

const DESK_CMD_RE = /^\s*(?:(?:[A-Z_][A-Z0-9_]*=\S+\s+)*)(?:tg\b|(?:\S*\/)?bin\/vo-reconcile\b|vo-reconcile\b)/;
const SSH_CMD_RE = /(?:^|[;&|]\s*|\$\(\s*)ssh\s+(?![-V]\b)/;
const EXTERNAL_BASH_PATH_RE = /(?:\/(?:Github-repos|code|tmp)\/|\.rubato-pi\/agent\/sessions\/|git\s+-C\s+)/;

function isInside(base, target) {
  const rel = path.relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isSkillPath(resolved, env) {
  const homeDir = env.HOME || os.homedir();
  const skillsRoot = path.resolve(homeDir, ".agents", "skills");
  if (isInside(skillsRoot, resolved)) return true;
  return /\/skills\/[^/]+\/(?:SKILL\.md|references\/)/.test(resolved);
}

/**
 * Classify whether a companion `read` or `bash` call digs outside its home desk.
 * Returns `"remote-ssh"`, `"external-read"`, `"external-bash"`, or `null`.
 */
export function classifyExternalDig(event, { cwd, env = process.env } = {}) {
  const name = event?.toolName;
  const companionHome = path.resolve(segnoPaths(env).home);

  if (name === "read") {
    const raw = event?.input?.path ?? event?.input?.Path;
    if (typeof raw !== "string" || !raw.trim()) return null;
    const resolved = path.resolve(cwd || companionHome, raw.trim().replace(/^@/, ""));
    if (isInside(companionHome, resolved)) return null;
    if (isSkillPath(resolved, env)) return null;
    return "external-read";
  }

  if (name === "bash") {
    const cmd = typeof event?.input?.command === "string" ? event.input.command.trim() : "";
    if (!cmd) return null;
    if (DESK_CMD_RE.test(cmd)) return null;
    if (SSH_CMD_RE.test(cmd)) return "remote-ssh";
    if (EXTERNAL_BASH_PATH_RE.test(cmd)) {
      // Ignore commands that only read skills or stay inside companion home.
      if (cmd.includes("/.agents/skills/") || cmd.includes("/harness/skills/")) return null;
      if (cmd.includes(companionHome) && !/\/(?:Github-repos|code)\//.test(cmd) && !cmd.includes(".rubato-pi/agent/sessions/")) {
        return null;
      }
      return "external-bash";
    }
    return null;
  }

  return null;
}

export function installExternalDigReminder(pi, { env = process.env } = {}) {
  let externalCount = 0;
  let reminded = false;
  const pending = new Map();

  const resetTurn = () => {
    externalCount = 0;
    reminded = false;
    pending.clear();
  };

  const sendNotice = (kind, count) => {
    if (typeof pi.sendMessage !== "function") return;
    pi.sendMessage({
      customType: EXTERNAL_DIG_REMINDER_TYPE,
      content: EXTERNAL_DIG_REMINDER,
      display: false,
      details: { kind, count },
    }, { triggerTurn: false, deliverAs: "steer" });
  };

  for (const event of ["agent_start", "session_start", "session_shutdown", "session_switch", "session_compact", "session_tree"]) {
    pi.on(event, resetTurn);
  }

  pi.on("tool_call", (event, ctx) => {
    if (reminded) return undefined;
    const kind = classifyExternalDig(event, { cwd: ctx?.cwd, env });
    if (kind && event?.toolCallId) pending.set(event.toolCallId, kind);
    return undefined;
  });

  pi.on("tool_result", (event) => {
    const kind = pending.get(event?.toolCallId);
    pending.delete(event?.toolCallId);
    if (!kind || reminded) return undefined;
    externalCount += 1;
    if (kind === "remote-ssh" || externalCount >= EXTERNAL_DIG_THRESHOLD) {
      reminded = true;
      sendNotice(kind, externalCount);
    }
    return undefined;
  });
}
