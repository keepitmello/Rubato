import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { formatReadToolLabel } from "@t3tools/shared/toolActivityCopy";
import { DateTime } from "effect";
import type { MessageResolver } from "../../i18n/messages";
import { uiLanguage } from "../../rubatoI18n";
import type { TimelineWorkEntry } from "./timelineRowContext";
import type { WorkEntryIconName } from "./TimelineToolActivityIcon";

const RUBATO_MCP_PREFIX =
  /^(?:Run(?:ning)?\s+)?(?:mcp_(?:rubato-tools|rubato_session|rubato_companion)_|(?:rubato-tools|rubato_session|rubato_companion)\.)(?<tool>[A-Za-z0-9_.-]+)\??$/i;
const LABEL_LIMIT = 140;

const KNOWN_RUBATO_TOOLS = new Set([
  "eval",
  "bash",
  "powershell",
  "bash_output",
  "bash_input",
  "bash_resize",
  "kill_bash",
  "read",
  "apply_patch",
  "write",
  "edit",
  "memory_search",
  "tool_search",
  "grep",
  "glob",
  "find",
  "rg",
  "ls",
  "monitor",
  "todo",
  "Agent",
  "AgentSend",
  "AgentCancel",
  "AgentPause",
  "AgentPeek",
  "team_create",
  "team_add_member",
  "team_replace_member",
  "team_shutdown_request",
  "team_delete",
  "team_board",
  "team_message",
  "browser_agent",
  "computer_use",
  "deep_research",
  "webfetch",
  "web_search",
  "session_search",
  "session_list",
  "session_read",
  "session_send",
  "session_create",
  "session_wait",
  "session_fork",
  "image_create",
  "image_edit",
]);

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const firstLine = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const line = value.trim().split(/\r?\n/u, 1)[0]?.trim() ?? "";
  if (line.length === 0) return undefined;
  return line.length > LABEL_LIMIT ? `${line.slice(0, LABEL_LIMIT - 1)}…` : line;
};

/**
 * Resolves a canonical Rubato tool name from either native Pi (`eval`, `memory_search`),
 * direct AGY ACP (`Run mcp_rubato-tools_eval`), or proxied MCP (`rubato-tools.session_search`).
 */
export function resolveRubatoToolName(
  toolName: string | null | undefined,
): { readonly name: string; readonly fromMcp: boolean } | undefined {
  if (typeof toolName !== "string") return undefined;
  const trimmed = toolName.trim();
  if (trimmed.length === 0) return undefined;
  const mcpMatch = RUBATO_MCP_PREFIX.exec(trimmed);
  if (mcpMatch?.groups?.tool) {
    return { name: mcpMatch.groups.tool, fromMcp: true };
  }
  if (
    KNOWN_RUBATO_TOOLS.has(trimmed) ||
    trimmed.startsWith("schedule_") ||
    trimmed.startsWith("team_") ||
    trimmed.startsWith("session_") ||
    trimmed.startsWith("Agent")
  ) {
    return { name: trimmed, fromMcp: false };
  }
  return undefined;
}

export function classifyEvalIcon(
  code: string | undefined,
  summary?: string | undefined,
): WorkEntryIconName {
  const src = typeof code === "string" ? code : "";
  const hint = typeof summary === "string" ? summary : "";

  if (
    /\b(?:apply_patch|writeFile(?:Sync)?|appendFile(?:Sync)?|tool\.(?:apply_patch|write|edit))\s*\(/u.test(src) ||
    /(?:^|[^\w.])write\s*\(/m.test(src)
  ) {
    return "square-pen";
  }

  if (/\btool\.(?:Agent\w*|team_\w+)\s*\(/u.test(src)) return "bot";
  if (/\btool\.session_\w+\s*\(/u.test(src)) return "message-circle";

  const hasBash =
    /\b(?:tool\.bash|execSync|execFileSync|spawnSync|spawn|subprocess\.(?:run|Popen)|os\.system)\s*\(/u.test(src);
  if (
    hasBash &&
    /\b(?:git\s+(?:add|commit|push|pull|merge|rebase|checkout|tag|reset|worktree)|pnpm|npm|yarn|bun|vp\s+(?:test|build|check|exec)|vitest|jest|pytest|cargo|tsc|tsgo|chmod|mkdir|rm\s+-|cp\s+|mv\s+|gh\s+|apply\.mjs|node\s+--test)\b/u.test(
      src,
    )
  ) {
    return "terminal";
  }

  if (/\b(?:fetch|tool\.(?:browser_agent|webfetch|web_search|deep_research))\s*\(/u.test(src)) {
    return "globe";
  }

  if (
    /\b(?:rg|grep|ag|ack|fd|find|glob|tool\.(?:tool_search|memory_search|grep|glob|find|session_search))\b/u.test(src) ||
    /(?:검색|찾기|필터링|\bsearch\b|\bgrep\b|\bfind\b)/iu.test(hint)
  ) {
    return "search";
  }

  if (
    /(?:^|[^\w.])read\s*\(/m.test(src) ||
    /\b(?:readFile(?:Sync)?|readdir(?:Sync)?|stat(?:Sync)?|open\s*\(|tool\.read)\b/u.test(src) ||
    (hasBash &&
      /\b(?:cat|head|tail|ls|pwd|wc|shasum|diff|git\s+(?:status|log|diff|show|branch|rev-parse))\b/u.test(src)) ||
    /(?:읽기|확인|조회|목록|구조|상태|\bread\b|\binspect\b|\blist\b|\bcheck\b)/iu.test(hint)
  ) {
    return "eye";
  }

  if (hasBash) return "terminal";

  return "code";
}

export function classifyBashIcon(
  command: string | undefined,
  summary?: string | undefined,
): WorkEntryIconName {
  const cmd = typeof command === "string" ? command.trim() : "";
  const hint = typeof summary === "string" ? summary : "";
  if (cmd.length === 0 && hint.length === 0) return "terminal";

  // Mutating / build / test / VCS-write commands always stay terminal.
  if (
    /\b(?:git\s+(?:add|commit|push|pull|merge|rebase|checkout|tag|reset|worktree|cherry-pick)|pnpm|npm|yarn|bun|vp\s+(?:test|build|check|exec)|vitest|jest|pytest|cargo|go\s+(?:test|build)|tsc|tsgo|chmod|chown|mkdir|rm\s+|cp\s+|mv\s+|touch\s+|tee\s+|sed\s+-i|gh\s+|apply\.mjs|node\s+--test|xcodebuild|pod\s+|gradle|swift\s+build)\b/u.test(
      cmd,
    )
  ) {
    return "terminal";
  }

  if (
    /\b(?:rg|grep|ag|ack|fd|find|mdfind)\b/u.test(cmd) ||
    /(?:검색|찾기|필터링|\bsearch\b|\bgrep\b|\bfind\b)/iu.test(hint)
  ) {
    return "search";
  }

  if (/\b(?:curl|wget|http)\b/u.test(cmd)) {
    return "globe";
  }

  if (
    /\b(?:cat|head|tail|ls|pwd|wc|shasum|sha256sum|stat|file|diff|which|readlink|git\s+(?:status|log|diff|show|branch|rev-parse|tag))\b/u.test(
      cmd,
    ) ||
    /(?:읽기|확인|조회|목록|상태|\bread\b|\binspect\b|\blist\b)/iu.test(hint)
  ) {
    return "eye";
  }

  return "terminal";
}

function unwrapMcpProxyCall(
  toolName: string | null | undefined,
  input: Record<string, unknown> | undefined,
): { readonly toolName: string | null | undefined; readonly input: Record<string, unknown> | undefined } {
  if (typeof toolName !== "string") return { toolName, input };
  const normalized = toolName.trim().replace(/^Run(?:ning)?\s+/i, "").replace(/\?$/, "");
  if (normalized !== "call_mcp_tool") return { toolName, input };
  const innerName =
    firstLine(input?.ToolName) ??
    firstLine(input?.toolName) ??
    firstLine(input?.tool);
  if (!innerName) return { toolName, input };
  const innerArgs =
    asRecord(input?.Arguments) ??
    asRecord(input?.arguments) ??
    asRecord(input?.args) ??
    input;
  return { toolName: innerName, input: innerArgs };
}

export function rubatoToolIconName(
  toolName: string | null | undefined,
  context?: {
    readonly code?: string | undefined;
    readonly command?: string | undefined;
    readonly summary?: string | undefined;
  },
): WorkEntryIconName | undefined {
  const resolved = resolveRubatoToolName(toolName);
  if (resolved === undefined) return undefined;
  const name = resolved.name;
  switch (name) {
    case "eval":
      return context && (context.code || context.summary)
        ? classifyEvalIcon(context.code, context.summary)
        : "code";
    case "memory_search":
      return "brain";
    case "tool_search":
    case "grep":
    case "glob":
    case "find":
    case "rg":
    case "ls":
    case "session_search":
      return "search";
    case "bash":
    case "powershell":
      return context && (context.command || context.summary)
        ? classifyBashIcon(context.command, context.summary)
        : "terminal";
    case "bash_output":
    case "bash_input":
    case "bash_resize":
    case "kill_bash":
      return "terminal";
    case "read":
    case "monitor":
      return "eye";
    case "apply_patch":
    case "edit":
    case "write":
      return "square-pen";
    case "todo":
      return "list-todo";
    case "browser_agent":
      return "browser";
    case "computer_use":
      return "computer";
    case "deep_research":
    case "webfetch":
    case "web_search":
      return "globe";
    case "image_create":
    case "image_edit":
      return "image";
  }
  if (name.startsWith("Agent") || name.startsWith("team_")) return "bot";
  if (name.startsWith("session_")) return "message-circle";
  if (name.startsWith("schedule_")) return "clock";
  return undefined;
}

export function rubatoWorkEntryIconName(
  workEntry: Pick<TimelineWorkEntry, "structuredPayload" | "toolTitle" | "label" | "command" | "itemType">,
): WorkEntryIconName | undefined {
  if (workEntry.itemType === "command_execution" || workEntry.structuredPayload?.type === "command_execution") {
    const cmd =
      workEntry.command ??
      (workEntry.structuredPayload?.type === "command_execution"
        ? workEntry.structuredPayload.input
        : undefined);
    if (typeof cmd === "string" && cmd.trim().length > 0) {
      return classifyBashIcon(cmd, workEntry.toolTitle ?? workEntry.label);
    }
  }
  if (workEntry.structuredPayload?.type === "dynamic_tool") {
    const rawInput = asRecord(workEntry.structuredPayload.input);
    const unwrapped = unwrapMcpProxyCall(workEntry.structuredPayload.toolName, rawInput);
    const input = unwrapped.input;
    const context = {
      code: typeof input?.code === "string" ? input.code : undefined,
      command: typeof input?.command === "string" ? input.command : undefined,
      summary:
        firstLine(input?.summary) ??
        firstLine(input?.description) ??
        firstLine(input?.toolSummary) ??
        firstLine(workEntry.structuredPayload.title) ??
        firstLine(workEntry.label),
    };
    const byName = rubatoToolIconName(unwrapped.toolName, context);
    if (byName !== undefined) return byName;
    const byTitle = rubatoToolIconName(workEntry.structuredPayload.title, context);
    if (byTitle !== undefined) return byTitle;
  }
  return rubatoToolIconName(workEntry.toolTitle) ?? rubatoToolIconName(workEntry.label);
}

const GROUP_ICON_PRIORITY: Readonly<Partial<Record<WorkEntryIconName, number>>> = {
  "square-pen": 10,
  terminal: 9,
  globe: 8,
  browser: 8,
  computer: 8,
  bot: 7,
  image: 7,
  clock: 7,
  "message-circle": 6,
  "list-todo": 6,
  search: 5,
  eye: 4,
  brain: 3,
  code: 2,
};

/**
 * Picks the most frequently used tool icon in a collapsed work group (skipping reasoning
 * entries and breaking ties by action weight) so "Used N tools" reflects what the turn did most.
 */
export function rubatoWorkGroupIconName<
  T extends Pick<TimelineWorkEntry, "structuredPayload" | "toolTitle" | "label" | "command" | "itemType">,
>(
  entries: ReadonlyArray<T>,
  resolveEntryIcon?: (entry: T) => WorkEntryIconName,
): WorkEntryIconName | undefined {
  const counts = new Map<WorkEntryIconName, number>();
  for (const entry of entries) {
    if (entry.itemType === "reasoning") continue;
    const icon = resolveEntryIcon ? resolveEntryIcon(entry) : rubatoWorkEntryIconName(entry);
    if (!icon || icon === "wrench" || icon === "hammer") continue;
    counts.set(icon, (counts.get(icon) ?? 0) + 1);
  }
  let bestIcon: WorkEntryIconName | undefined;
  let bestCount = 0;
  let bestWeight = -1;
  for (const [icon, count] of counts.entries()) {
    const weight = GROUP_ICON_PRIORITY[icon] ?? 1;
    if (count > bestCount || (count === bestCount && weight > bestWeight)) {
      bestIcon = icon;
      bestCount = count;
      bestWeight = weight;
    }
  }
  return bestIcon;
}

function patchPathsFromInput(input: Record<string, unknown> | undefined): Array<string> {
  const raw = typeof input?.input === "string" ? input.input : undefined;
  if (!raw) return [];
  const paths: Array<string> = [];
  for (const line of raw.split(/\r?\n/u)) {
    for (const prefix of ["*** Update File: ", "*** Add File: ", "*** Delete File: "]) {
      if (line.startsWith(prefix)) {
        const p = line.slice(prefix.length).trim();
        if (p.length > 0) paths.push(p);
      }
    }
  }
  return paths;
}

const LEGACY_MEMORY_SEARCH_KO = /^(.+?)에\s*대한\s*(?:Search\s+memory|Memory\s+search)$/iu;
const LEGACY_MEMORY_SEARCH_EN = /^(?:Search\s+memory|Memory\s+search)\s+for\s+(.+)$/iu;
const GENERIC_ENGLISH_SUMMARIES = new Set([
  "call_mcp_tool",
  "search memory",
  "memory search",
  "tool search",
  "search tools",
  "find tools",
]);

function isGenericTitle(title: string | null | undefined, toolName: string): boolean {
  if (typeof title !== "string") return true;
  const trimmed = title.trim();
  if (trimmed.length === 0) return true;
  const lower = trimmed.toLowerCase();
  if (lower === toolName.toLowerCase()) return true;
  if (RUBATO_MCP_PREFIX.test(trimmed)) return true;
  if (lower === `rubato-tools.${toolName}`.toLowerCase()) return true;
  if (lower === toolName.replace(/[_-]+/gu, " ").toLowerCase()) return true;
  if (GENERIC_ENGLISH_SUMMARIES.has(lower)) return true;
  if (LEGACY_MEMORY_SEARCH_KO.test(trimmed) || LEGACY_MEMORY_SEARCH_EN.test(trimmed)) return true;
  return false;
}

/**
 * Produces a concise, human-readable label for a Rubato `dynamic_tool` item,
 * working identically for native Rubato (`PiAdapterV2`), AGY ACP (`AntigravityAdapterV2`),
 * and historical `Run mcp_rubato-tools_*` items already stored in SQLite.
 */
export function formatRubatoDynamicToolLabel(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
  resolve?: MessageResolver,
): string | undefined {
  const rawInput = asRecord(item.input);
  const unwrapped = unwrapMcpProxyCall(item.toolName, rawInput);
  const resolved =
    resolveRubatoToolName(unwrapped.toolName) ?? resolveRubatoToolName(item.title);
  if (resolved === undefined) return undefined;

  const name = resolved.name;
  const input = unwrapped.input;

  // If the server already attached a specific human-written title (e.g. eval summary), keep it.
  if (!isGenericTitle(item.title, name)) {
    return firstLine(item.title);
  }

  if (name === "read") {
    const filePath = firstLine(input?.path) ?? firstLine(input?.file_path);
    return filePath ? formatReadToolLabel(filePath, 0, resolve) : undefined;
  }

  if (name === "bash" || name === "powershell") {
    const cmd = firstLine(input?.command);
    return cmd ?? firstLine(input?.description) ?? firstLine(input?.toolSummary) ?? name;
  }

  if (name === "apply_patch") {
    const paths = patchPathsFromInput(input);
    const ko = uiLanguage() === "ko";
    if (paths.length === 1) return ko ? `${paths[0]} 변경됨` : `Edited ${paths[0]}`;
    if (paths.length > 1) return ko ? `${paths.length}개 파일 변경됨` : `Edited ${paths.length} files`;
    return firstLine(input?.toolSummary) ?? (ko ? "파일 편집" : "Edit files");
  }

  if (name === "eval") {
    const summary = firstLine(input?.summary) ?? firstLine(input?.toolSummary);
    if (summary) return summary;
    const lang = firstLine(input?.language)?.toLowerCase();
    const ko = uiLanguage() === "ko";
    if (lang === "py" || lang === "python") return ko ? "Python 셀 실행" : "Run Python";
    if (lang === "js" || lang === "javascript") return ko ? "JS 셀 실행" : "Run JS";
    return ko ? "코드 실행" : "Run code";
  }

  if (name === "memory_search") {
    const query = firstLine(input?.query);
    const verb = uiLanguage() === "ko" ? "메모리 검색" : "Search memory";
    return query ? `${verb} · ${query}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "tool_search") {
    const query = firstLine(input?.query);
    const verb = uiLanguage() === "ko" ? "도구 찾기" : "Find tools";
    return query ? `${verb} · ${query}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "monitor") {
    const desc = firstLine(input?.description);
    if (desc) return desc;
    const target = firstLine(input?.command) ?? firstLine(input?.path);
    const verb = uiLanguage() === "ko" ? "감시" : "Watch";
    return target ? `${verb} · ${target}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "todo") {
    const op = firstLine(input?.op);
    const task = firstLine(input?.task);
    const ko = uiLanguage() === "ko";
    if (op === "start" && task) return `${ko ? "할 일 시작" : "Start task"} · ${task}`;
    if (op === "done" && task) return `${ko ? "할 일 완료" : "Finish task"} · ${task}`;
    if (op === "drop" && task) return `${ko ? "할 일 제외" : "Drop task"} · ${task}`;
    if (op === "view") return ko ? "할 일 확인" : "View tasks";
    return firstLine(input?.toolSummary) ?? (ko ? "할 일 업데이트" : "Update tasks");
  }

  if (name === "bash_output") {
    const id = firstLine(input?.bash_id);
    const filter = firstLine(input?.filter);
    const ko = uiLanguage() === "ko";
    const verb = ko ? "터미널 출력" : "Terminal output";
    return filter
      ? `${verb} · ${filter}`
      : id
        ? `${verb} · ${id}`
        : (ko ? "터미널 출력 확인" : "Check terminal output");
  }
  if (name === "bash_input") {
    const text = firstLine(input?.input);
    const verb = uiLanguage() === "ko" ? "터미널 입력" : "Terminal input";
    return text ? `${verb} · ${text}` : verb;
  }
  if (name === "bash_resize") return uiLanguage() === "ko" ? "터미널 크기 조정" : "Resize terminal";
  if (name === "kill_bash") {
    const id = firstLine(input?.bash_id);
    const verb = uiLanguage() === "ko" ? "터미널 종료" : "Stop terminal";
    return id ? `${verb} · ${id}` : verb;
  }

  if (name === "browser_agent") {
    const task = firstLine(input?.prompt) ?? firstLine(input?.task) ?? firstLine(input?.goal) ?? firstLine(input?.url);
    const ko = uiLanguage() === "ko";
    return task ? `${ko ? "브라우저" : "Browser"} · ${task}` : (firstLine(input?.toolSummary) ?? (ko ? "브라우저 작업" : "Browser task"));
  }

  if (name === "computer_use") {
    const task = firstLine(input?.prompt) ?? firstLine(input?.task) ?? firstLine(input?.goal);
    const verb = uiLanguage() === "ko" ? "컴퓨터 제어" : "Desktop control";
    return task ? `${verb} · ${task}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "deep_research") {
    const query = firstLine(input?.query) ?? firstLine(input?.topic) ?? firstLine(input?.question);
    const verb = uiLanguage() === "ko" ? "딥 리서치" : "Deep research";
    return query ? `${verb} · ${query}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "session_search") {
    const query = firstLine(input?.query);
    const verb = uiLanguage() === "ko" ? "대화 검색" : "Search conversations";
    return query ? `${verb} · ${query}` : verb;
  }
  if (name === "session_list") return uiLanguage() === "ko" ? "대화 목록 확인" : "List conversations";
  if (name === "session_read") return firstLine(input?.toolSummary) ?? (uiLanguage() === "ko" ? "대화 읽기" : "Read conversation");
  if (name === "session_send") {
    const msg = firstLine(input?.message) ?? firstLine(input?.text);
    const ko = uiLanguage() === "ko";
    return msg ? `${ko ? "대화 메시지" : "Send message"} · ${msg}` : (ko ? "대화 메시지 보내기" : "Send message");
  }
  if (name === "session_wait") return firstLine(input?.toolSummary) ?? (uiLanguage() === "ko" ? "대화 응답 대기" : "Wait for reply");
  if (name === "session_create") return firstLine(input?.title) ?? (uiLanguage() === "ko" ? "새 대화 열기" : "Start conversation");
  if (name === "session_fork") return firstLine(input?.title) ?? (uiLanguage() === "ko" ? "대화 fork" : "Fork conversation");

  if (name === "Agent" || name === "team_create") {
    return firstLine(input?.summary) ?? firstLine(input?.toolSummary) ?? name;
  }
  if (name === "AgentSend") {
    const msg = firstLine(input?.message);
    const verb = uiLanguage() === "ko" ? "에이전트 지시" : "Message agent";
    return msg ? `${verb} · ${msg}` : verb;
  }
  if (name === "AgentCancel") return uiLanguage() === "ko" ? "에이전트 중단" : "Stop agent";
  if (name === "AgentPause") return uiLanguage() === "ko" ? "에이전트 일시정지" : "Pause agent";
  if (name === "AgentPeek") return uiLanguage() === "ko" ? "에이전트 상태 확인" : "Check agent status";
  if (name.startsWith("team_")) {
    return firstLine(input?.summary) ?? firstLine(input?.toolSummary) ?? name.replace(/_/gu, " ");
  }

  if (name === "image_create") {
    const prompt = firstLine(input?.prompt);
    const verb = uiLanguage() === "ko" ? "이미지 생성" : "Generate image";
    return prompt ? `${verb} · ${prompt}` : verb;
  }
  if (name === "image_edit") {
    const prompt = firstLine(input?.prompt);
    const verb = uiLanguage() === "ko" ? "이미지 편집" : "Edit image";
    return prompt ? `${verb} · ${prompt}` : verb;
  }

  const fallback =
    firstLine(input?.summary) ??
    firstLine(input?.description) ??
    firstLine(input?.toolSummary);
  if (fallback) return fallback;
  return resolved.fromMcp ? name.replace(/[_-]+/gu, " ") : undefined;
}

/** Formats elapsed milliseconds into a quiet, compact duration label (`240ms`, `1.4s`, `1m 12s`). */
export function formatToolDuration(ms: number | undefined): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 10) return undefined;
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function toEpochMillis(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (DateTime.isDateTime(value)) {
    return DateTime.toEpochMillis(value);
  }
  return undefined;
}

export function workEntryDurationLabel(
  workEntry: Pick<TimelineWorkEntry, "projectedItem" | "toolLifecycleStatus" | "itemType">,
): string | undefined {
  if (workEntry.itemType === "reasoning") return undefined;
  if (workEntry.toolLifecycleStatus === "inProgress") return undefined;
  const item = workEntry.projectedItem?.item;
  if (
    !item ||
    item.status === "running" ||
    item.status === "pending" ||
    item.status === "waiting"
  ) {
    return undefined;
  }
  const startMs = toEpochMillis(item.startedAt);
  const endMs = toEpochMillis(item.completedAt);
  if (startMs === undefined || endMs === undefined) return undefined;
  return formatToolDuration(endMs - startMs);
}

export interface ToolLabelHierarchy {
  readonly verb?: string;
  readonly primary: string;
  readonly secondary?: string;
}

function splitPathPrimarySecondary(rawPath: string): { primary: string; secondary: string } | undefined {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return undefined;
  const normalized = trimmed.replaceAll("\\", "/");
  const slash = normalized.lastIndexOf("/");
  if (slash <= 0 || slash === normalized.length - 1) return undefined;
  const primary = normalized.slice(slash + 1);
  const secondary = normalized.slice(0, slash);
  if (primary.length === 0 || secondary.length === 0) return undefined;
  return { primary, secondary };
}

const FILE_VERB_PREFIX = /^(읽기|Read|Edited|Created|Deleted|편집|수정|생성|삭제)\s+(.+)$/u;
const MIDDLE_DOT_VERB = /^([^·]{1,24})\s+·\s+(.+)$/u;

/**
 * Splits a tool row label into a quiet action verb, crisp primary target (filename or query),
 * and optional dimmed directory path so rows scan cleanly at a glance.
 */
export function splitToolLabelHierarchy(label: string): ToolLabelHierarchy {
  const trimmed = label.trim();
  if (trimmed.length === 0) return { primary: label };

  const legacyKo = LEGACY_MEMORY_SEARCH_KO.exec(trimmed);
  if (legacyKo?.[1]) {
    return { verb: uiLanguage() === "ko" ? "메모리 검색" : "Search memory", primary: legacyKo[1].trim() };
  }
  const legacyEn = LEGACY_MEMORY_SEARCH_EN.exec(trimmed);
  if (legacyEn?.[1]) {
    return { verb: uiLanguage() === "ko" ? "메모리 검색" : "Search memory", primary: legacyEn[1].trim() };
  }

  const fileMatch = FILE_VERB_PREFIX.exec(trimmed);
  if (fileMatch?.[1] && fileMatch[2]) {
    const verb = fileMatch[1];
    const rest = fileMatch[2].trim();
    const split = splitPathPrimarySecondary(rest);
    if (split) {
      return { verb, primary: split.primary, secondary: split.secondary };
    }
    return { verb, primary: rest };
  }

  const dotMatch = MIDDLE_DOT_VERB.exec(trimmed);
  if (dotMatch?.[1] && dotMatch[2]) {
    const verb = dotMatch[1].trim();
    const rest = dotMatch[2].trim();
    const split = splitPathPrimarySecondary(rest);
    if (split) {
      return { verb, primary: split.primary, secondary: split.secondary };
    }
    return { verb, primary: rest };
  }

  return { primary: trimmed };
}

const COMPANION_TOOL_VERBS_KO: Readonly<Record<string, string>> = {
  read: "읽기",
  apply_patch: "편집",
  edit: "편집",
  write: "작성",
  bash: "터미널",
  powershell: "터미널",
  bash_output: "터미널 출력",
  bash_input: "터미널 입력",
  bash_resize: "터미널 크기",
  kill_bash: "터미널 종료",
  memory_search: "메모리 검색",
  tool_search: "도구 찾기",
  grep: "검색",
  glob: "파일 찾기",
  find: "파일 찾기",
  rg: "검색",
  ls: "목록",
  monitor: "감시",
  todo: "할 일",
  browser_agent: "브라우저",
  computer_use: "컴퓨터 제어",
  deep_research: "딥 리서치",
  webfetch: "웹 읽기",
  web_search: "웹 검색",
  session_search: "대화 검색",
  session_list: "대화 목록",
  session_read: "대화 읽기",
  session_send: "대화 메시지",
  session_create: "새 대화",
  session_wait: "응답 대기",
  session_fork: "대화 fork",
  image_create: "이미지 생성",
  image_edit: "이미지 편집",
  Agent: "에이전트",
  AgentSend: "에이전트 지시",
  AgentCancel: "에이전트 중단",
  AgentPause: "에이전트 일시정지",
  AgentPeek: "에이전트 확인",
};

const COMPANION_TOOL_VERBS_EN: Readonly<Record<string, string>> = {
  read: "Read",
  apply_patch: "Edit",
  edit: "Edit",
  write: "Write",
  bash: "Terminal",
  powershell: "Terminal",
  bash_output: "Terminal output",
  bash_input: "Terminal input",
  bash_resize: "Resize terminal",
  kill_bash: "Stop terminal",
  memory_search: "Search memory",
  tool_search: "Find tools",
  grep: "Search",
  glob: "Find files",
  find: "Find files",
  rg: "Search",
  ls: "List files",
  monitor: "Watch",
  todo: "Tasks",
  browser_agent: "Browser",
  computer_use: "Desktop control",
  deep_research: "Deep research",
  webfetch: "Read web",
  web_search: "Web search",
  session_search: "Search conversations",
  session_list: "List conversations",
  session_read: "Read conversation",
  session_send: "Send message",
  session_create: "New conversation",
  session_wait: "Wait for reply",
  session_fork: "Fork conversation",
  image_create: "Generate image",
  image_edit: "Edit image",
  Agent: "Agent",
  AgentSend: "Message agent",
  AgentCancel: "Stop agent",
  AgentPause: "Pause agent",
  AgentPeek: "Check agent",
};

/** Formats a companion inner tool row into the same two-tone hierarchy as normal threads. */
export function formatCompanionToolDisplay(
  toolName: string,
  summary: string | undefined,
): ToolLabelHierarchy {
  const ko = uiLanguage() === "ko";
  const resolved = resolveRubatoToolName(toolName);
  const canonical =
    resolved?.name ??
    toolName
      .replace(/^(?:Run(?:ning)?\s+)?(?:mcp_rubato[-_](?:tools|companion|session)_|rubato-tools\.)/i, "")
      .replace(/\?$/, "");
  const trimmedSummary = summary?.trim() ?? "";

  if (canonical === "eval") {
    return trimmedSummary.length > 0
      ? splitToolLabelHierarchy(trimmedSummary)
      : { primary: ko ? "코드 실행" : "Run code" };
  }

  const verb = (ko ? COMPANION_TOOL_VERBS_KO : COMPANION_TOOL_VERBS_EN)[canonical];
  if (trimmedSummary.length > 0) {
    if (canonical === "read" || canonical === "edit" || canonical === "write" || canonical === "apply_patch") {
      const split = splitPathPrimarySecondary(trimmedSummary);
      if (split) {
        return { verb: verb ?? canonical, primary: split.primary, secondary: split.secondary };
      }
    }
    return { verb: verb ?? canonical, primary: trimmedSummary };
  }

  return { primary: verb ?? canonical };
}
