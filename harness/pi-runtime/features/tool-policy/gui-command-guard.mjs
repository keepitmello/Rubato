import { blocksPackagedEdit } from "./permission.mjs";
import { inactiveBrowserCommand } from "../media-tools/src/research/browser-agent-config.mjs";

// Structural guard blocking blind GUI input synthesis commands (osascript UI scripting,
// cliclick, xdotool, AutoHotkey, PowerShell SendKeys, etc.) across all session paths.
// Allowed: cua-driver (used by computer_use), screencapture, and non-UI osascript
// (such as notifications or reading app data like Notes/Calendar/Finder selection).

export const BLOCKED_GUI_COMMANDS = Object.freeze([
  "cliclick",
  "xdotool",
  "ydotool",
  "wtype",
  "dotool",
  "xte",
  "autohotkey",
  "autohotkey64",
  "autohotkey32",
  "ahk",
]);

const BLOCKED_COMMAND_SET = new Set(BLOCKED_GUI_COMMANDS);

// Patterns indicating osascript is being used for blind GUI/UI scripting rather than
// data queries or notifications.
const OSASCRIPT_GUI_INPUT_RE = new RegExp(
  [
    "\\bSystem\\s+Events\\b",
    "\\bkeystroke\\b",
    "\\bkey\\s+code\\b",
    "\\bclick\\s+(?:at\\b|button\\b|menu\\b|UI\\s+element|checkbox\\b|radio\\b|row\\b|cell\\b|bestBtn\\b|[A-Za-z_][A-Za-z0-9_]*)",
    "\\bperform\\s+action\\b",
    "\\bUI\\s+elements?\\b",
    "\\bCGEvent\\w*",
    "\\bAXRaise\\b|\\bAXPress\\b|\\bAXConfirm\\b|\\bAXFocused\\b",
    "\\bset\\s+focused\\s+of\\b",
    "\\bmenu\\s+item\\b[\\s\\S]{0,80}\\bof\\s+menu\\b",
    "\\bbutton\\b[\\s\\S]{0,80}\\bof\\s+(?:window|sheet|group)\\b",
  ].join("|"),
  "i",
);

const COMMAND_WRAPPERS = new Set([
  "env",
  "sudo",
  "nohup",
  "time",
  "command",
  "builtin",
  "exec",
  "nice",
  "ionice",
  "timeout",
  "stdbuf",
  "caffeinate",
  "arch",
  "xargs",
]);

const INLINE_SHELL_RUNNERS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "cmd",
  "cmd.exe",
]);

const INLINE_SCRIPT_RUNNERS = new Set([
  "node",
  "bun",
  "deno",
  "python",
  "python3",
  "ruby",
  "perl",
]);

const POWERSHELL_RUNNERS = new Set([
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
]);

const WINDOWS_SCRIPT_RUNNERS = new Set([
  "cscript",
  "cscript.exe",
  "wscript",
  "wscript.exe",
]);

const POWERSHELL_GUI_INJECTION_RE = /\b(SendKeys|SendWait|WScript\.Shell|mouse_event|keybd_event|SendInput|SetCursorPos)\b/i;

const BLOCKED_NAME_PATTERN = BLOCKED_GUI_COMMANDS.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const INLINE_EXEC_BLOCKED_RE = new RegExp(
  `(?:^|[\\s(\\[{\`"';,&|\\/\\\\])(${BLOCKED_NAME_PATTERN})(?:\\.exe)?(?=$|[\\s)\\]}\`"';,&|])`,
  "i",
);

const EVAL_SUBPROCESS_CALL_RE = new RegExp(
  `\\b(?:execSync|execFileSync|spawnSync|exec|execFile|spawn|system|popen|run|Popen|check_output|check_call|call)\\s*\\([\\s\\S]{0,400}?["'\`](?:[^"'\`]*[\\/\\\\])?(${BLOCKED_NAME_PATTERN})(?:\\.exe)?(?:\\b|["'\`\\s])`,
  "i",
);

const EVAL_OSASCRIPT_CALL_RE =
  /\b(?:execSync|execFileSync|spawnSync|exec|execFile|spawn|system|popen|run|Popen|check_output|check_call|call)\s*\(([\s\S]{0,800})\)/gi;

const EVAL_POWERSHELL_INJECTION_RE =
  /\b(?:execSync|execFileSync|spawnSync|exec|execFile|spawn|system|popen|run|Popen|check_output|check_call|call)\s*\([\s\S]{0,500}?\b(SendKeys|SendWait|WScript\.Shell|mouse_event|keybd_event|SendInput|SetCursorPos)\b/i;

function stripQuotes(token) {
  if (token.length >= 2) {
    const first = token[0];
    const last = token[token.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return token.slice(1, -1);
    }
  }
  return token;
}

function basenameCommand(token) {
  const unquoted = stripQuotes(token).trim();
  if (!unquoted) return "";
  const slashIdx = Math.max(unquoted.lastIndexOf("/"), unquoted.lastIndexOf("\\"));
  const base = (slashIdx >= 0 ? unquoted.slice(slashIdx + 1) : unquoted).toLowerCase();
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

function splitShellSegments(command) {
  const segments = [];
  const substitutions = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) segments.push(trimmed);
    current = "";
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (!inSingle && ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && ch === "$" && command[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      let subSingle = false;
      let subDouble = false;
      let subEsc = false;
      while (j < command.length && depth > 0) {
        const c = command[j];
        if (subEsc) { subEsc = false; j++; continue; }
        if (!subSingle && c === "\\") { subEsc = true; j++; continue; }
        if (!subDouble && c === "'") { subSingle = !subSingle; j++; continue; }
        if (!subSingle && c === '"') { subDouble = !subDouble; j++; continue; }
        if (!subSingle && !subDouble) {
          if (c === "(") depth++;
          else if (c === ")") depth--;
        }
        j++;
      }
      const inner = command.slice(i + 2, depth === 0 ? j - 1 : j);
      if (inner.trim()) substitutions.push(inner);
      current += command.slice(i, j);
      i = j - 1;
      continue;
    }
    if (!inSingle && ch === "`") {
      let j = i + 1;
      let subEsc = false;
      while (j < command.length) {
        const c = command[j];
        if (subEsc) { subEsc = false; j++; continue; }
        if (c === "\\") { subEsc = true; j++; continue; }
        if (c === "`") break;
        j++;
      }
      const inner = command.slice(i + 1, j);
      if (inner.trim()) substitutions.push(inner);
      current += command.slice(i, j + 1);
      i = j;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "#") {
        if (current.length === 0 || /\s$/.test(current)) {
          while (i < command.length && command[i] !== "\n") i++;
          pushCurrent();
          continue;
        }
      }
      if (ch === "\n" || ch === ";") {
        pushCurrent();
        continue;
      }
      if (ch === "&" || ch === "|") {
        const prev = i > 0 ? command[i - 1] : "";
        const next = command[i + 1] ?? "";
        if (ch === "&" && (prev === ">" || prev === "<" || next === ">")) {
          current += ch;
          continue;
        }
        pushCurrent();
        if (next === ch) i++;
        continue;
      }
      if (ch === "(" || ch === ")" || ch === "{" || ch === "}") {
        pushCurrent();
        continue;
      }
    }
    current += ch;
  }
  pushCurrent();
  return { segments, substitutions };
}

function tokenizeSegment(segment) {
  const tokens = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (!inSingle && ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "time"]);

function inspectSegment(segment, fullCommand, depth) {
  if (depth > 4) return null;
  const tokens = tokenizeSegment(segment);
  if (tokens.length === 0) return null;

  let idx = 0;
  while (idx < tokens.length) {
    const raw = tokens[idx];
    const unquoted = stripQuotes(raw);
    if (SHELL_KEYWORDS.has(unquoted) || ENV_ASSIGN_RE.test(unquoted)) {
      idx++;
      continue;
    }
    const cmd = basenameCommand(raw);
    if (COMMAND_WRAPPERS.has(cmd)) {
      idx++;
      while (idx < tokens.length) {
        const arg = stripQuotes(tokens[idx]);
        if (arg === "--") { idx++; break; }
        if (ENV_ASSIGN_RE.test(arg)) { idx++; continue; }
        if (arg.startsWith("-")) {
          const takesVal = cmd === "sudo" && /^-[ugChp]$/.test(arg)
            || cmd === "env" && /^-[uC]$/.test(arg)
            || cmd === "xargs" && /^-[IEnLP]$/.test(arg)
            || cmd === "nice" && arg === "-n";
          idx += takesVal ? 2 : 1;
          continue;
        }
        if (cmd === "timeout" && /^\d+(?:\.\d+)?[smhd]?$/.test(arg)) {
          idx++;
          continue;
        }
        break;
      }
      continue;
    }
    break;
  }

  if (idx >= tokens.length) return null;
  const headRaw = tokens[idx];
  const cmd = basenameCommand(headRaw);
  if (inactiveBrowserCommand(cmd)) {
    return { command: cmd, browser: true, detail: "Use browser_agent with the selected browser instead." };
  }

  if (BLOCKED_COMMAND_SET.has(cmd)) {
    return { command: cmd, detail: `Direct invocation of '${cmd}'` };
  }

  // osascript is allowed for non-UI tasks (notifications, reading Notes/Calendar/Finder),
  // but blocked whenever it performs blind GUI scripting / input synthesis.
  if (cmd === "osascript") {
    const restText = tokens.slice(idx + 1).map(stripQuotes).join(" ");
    const hasHeredoc = /<</.test(segment);
    const bodyToCheck = hasHeredoc ? `${restText}\n${fullCommand}` : restText;
    const guiHit = OSASCRIPT_GUI_INPUT_RE.exec(bodyToCheck);
    if (guiHit) {
      return { command: "osascript", detail: `GUI scripting via osascript ('${guiHit[0].trim()}')` };
    }
    return null;
  }

  if (INLINE_SHELL_RUNNERS.has(cmd) || INLINE_SHELL_RUNNERS.has(`${cmd}.exe`)) {
    for (let i = idx + 1; i < tokens.length - 1; i++) {
      const flag = stripQuotes(tokens[i]);
      if (/^-[a-zA-Z]*c$/.test(flag) || /^\/c$/i.test(flag)) {
        const inner = stripQuotes(tokens[i + 1]);
        const nested = detectBlockedGuiCommand(inner, depth + 1);
        if (nested) return nested;
      }
    }
  }

  if (INLINE_SCRIPT_RUNNERS.has(cmd)) {
    for (let i = idx + 1; i < tokens.length - 1; i++) {
      const flag = stripQuotes(tokens[i]);
      if (flag === "-c" || flag === "-e" || flag === "--eval") {
        const code = stripQuotes(tokens[i + 1]);
        const match = INLINE_EXEC_BLOCKED_RE.exec(code);
        if (match) {
          return { command: match[1].toLowerCase(), detail: `Inline '${cmd} ${flag}' invoking '${match[1]}'` };
        }
        if (/\bosascript\b/i.test(code)) {
          const guiHit = OSASCRIPT_GUI_INPUT_RE.exec(code);
          if (guiHit) {
            return { command: "osascript", detail: `Inline '${cmd} ${flag}' GUI scripting via osascript ('${guiHit[0].trim()}')` };
          }
        }
        const psMatch = POWERSHELL_GUI_INJECTION_RE.exec(code);
        if (psMatch) {
          return { command: psMatch[1], detail: `Inline '${cmd} ${flag}' GUI input injection '${psMatch[1]}'` };
        }
      }
    }
  }

  if (
    POWERSHELL_RUNNERS.has(cmd)
    || POWERSHELL_RUNNERS.has(`${cmd}.exe`)
    || WINDOWS_SCRIPT_RUNNERS.has(cmd)
    || WINDOWS_SCRIPT_RUNNERS.has(`${cmd}.exe`)
  ) {
    const rest = tokens.slice(idx + 1).map(stripQuotes).join(" ");
    const psMatch = POWERSHELL_GUI_INJECTION_RE.exec(rest);
    if (psMatch) {
      return { command: psMatch[1], detail: `PowerShell/WScript GUI injection '${psMatch[1]}'` };
    }
    const blockedInPs = INLINE_EXEC_BLOCKED_RE.exec(rest);
    if (blockedInPs) {
      return { command: blockedInPs[1].toLowerCase(), detail: `PowerShell invoking '${blockedInPs[1]}'` };
    }
  }

  return null;
}

/**
 * Detect whether a shell command invokes blind GUI input synthesis outside cua-driver.
 * Allows `cua-driver`, `screencapture`, non-UI `osascript` (notifications, data queries),
 * and plain text mentions in grep/rg/git/echo.
 */
export function detectBlockedGuiCommand(command, depth = 0) {
  if (typeof command !== "string" || !command.trim() || depth > 4) return null;
  const { segments, substitutions } = splitShellSegments(command);
  for (const seg of segments) {
    const hit = inspectSegment(seg, command, depth);
    if (hit) return hit;
  }
  for (const sub of substitutions) {
    const hit = detectBlockedGuiCommand(sub, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * Detect whether `eval` cell code directly executes blind GUI input synthesis
 * via Node `child_process` or Python `subprocess`/`os.system`.
 * Note: `tool.bash(...)` inside `eval` is also checked by the `bash` tool_call guard.
 */
export function detectBlockedGuiEvalCode(code) {
  if (typeof code !== "string" || !code.trim()) return null;
  const match = EVAL_SUBPROCESS_CALL_RE.exec(code);
  if (match) {
    return { command: match[1].toLowerCase(), detail: `Direct subprocess execution of '${match[1]}' inside eval` };
  }
  EVAL_OSASCRIPT_CALL_RE.lastIndex = 0;
  let osaCall;
  while ((osaCall = EVAL_OSASCRIPT_CALL_RE.exec(code)) !== null) {
    const callArgs = osaCall[1];
    if (/\bosascript\b/i.test(callArgs)) {
      const guiHit = OSASCRIPT_GUI_INPUT_RE.exec(callArgs);
      if (guiHit) {
        return { command: "osascript", detail: `Direct subprocess osascript GUI scripting ('${guiHit[0].trim()}') inside eval` };
      }
    }
  }
  const psMatch = EVAL_POWERSHELL_INJECTION_RE.exec(code);
  if (psMatch) {
    return { command: psMatch[1], detail: `Direct GUI injection '${psMatch[1]}' inside eval` };
  }
  return null;
}

function formatBlockReason(hit) {
  if (hit.browser) return hit.detail;
  return `Blocked blind GUI input command '${hit.command}' (${hit.detail}). Direct GUI clicking/key-injection shell commands outside cua-driver are structurally disabled. Use the computer_use tool (cua-driver) for GUI control; screencapture and non-UI osascript remain allowed.`;
}

export function createGuiCommandGuardExtension({ env = process.env } = {}) {
  return function guiCommandGuardExtension(pi) {
    pi.on("tool_call", (event, ctx) => {
      // This hook runs in bridge, main and child sessions. Children do not load the permission extension.
      if (blocksPackagedEdit(event, ctx?.cwd ?? process.cwd(), env)) {
        return { block: true, reason: "The packaged Rubato runtime is read-only. Editing it breaks runtime integrity. Edit a source checkout instead." };
      }
      if (event.toolName === "bash") {
        const hit = detectBlockedGuiCommand(event.input?.command);
        if (hit) return { block: true, reason: formatBlockReason(hit) };
      } else if (event.toolName === "bash_input") {
        const hit = detectBlockedGuiCommand(event.input?.data);
        if (hit) return { block: true, reason: formatBlockReason(hit) };
      } else if (event.toolName === "eval") {
        const hit = detectBlockedGuiEvalCode(event.input?.code);
        if (hit) return { block: true, reason: formatBlockReason(hit) };
      }
      return undefined;
    });
  };
}

export const guiCommandGuardExtension = createGuiCommandGuardExtension();
