import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { formatReadToolLabel } from "@t3tools/shared/toolActivityCopy";
import type { M as MessageResolver } from "gt-i18n";

const RUBATO_MCP_PREFIX =
  /^(?:Run(?:ning)?\s+)?(?:mcp_(?:rubato-tools|rubato_session|rubato_companion)_|(?:rubato-tools|rubato_session|rubato_companion)\.)(?<tool>[A-Za-z0-9_.-]+)\??$/i;
const RUBATO_SPAWN_TOOLS = new Set(["Agent", "task", "team_create"]);
const LABEL_LIMIT = 140;

export function normalizeRubatoSpawnToolName(toolName: string | null | undefined): string | null {
  if (typeof toolName !== "string") return null;
  const trimmed = toolName.trim();
  if (!trimmed) return null;
  const stripped = RUBATO_MCP_PREFIX.exec(trimmed)?.groups?.tool ?? trimmed;
  return RUBATO_SPAWN_TOOLS.has(stripped) ? stripped : null;
}

export function isRubatoSpawnTurnItem(
  item: Pick<OrchestrationV2TurnItem, "type"> & {
    readonly toolName?: string | null;
    readonly status?: OrchestrationV2TurnItem["status"] | null;
  },
): boolean {
  return item.type === "dynamic_tool" && item.status === "completed" && normalizeRubatoSpawnToolName(item.toolName) !== null;
}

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

export type RubatoMobileToolIcon =
  | "agent"
  | "brain"
  | "browser"
  | "check"
  | "clock"
  | "code"
  | "command"
  | "computer"
  | "edit"
  | "eye"
  | "globe"
  | "hammer"
  | "image"
  | "message"
  | "search"
  | "zap";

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

export function resolveRubatoMobileToolName(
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

export function classifyMobileEvalIcon(
  code: string | undefined,
  summary?: string | undefined,
): RubatoMobileToolIcon {
  const src = typeof code === "string" ? code : "";
  const hint = typeof summary === "string" ? summary : "";

  if (
    /\b(?:apply_patch|writeFile(?:Sync)?|appendFile(?:Sync)?|tool\.(?:apply_patch|write|edit))\s*\(/u.test(
      src,
    ) ||
    /(?:^|[^\w.])write\s*\(/m.test(src)
  ) {
    return "edit";
  }

  if (/\btool\.(?:Agent\w*|team_\w+)\s*\(/u.test(src)) return "agent";
  if (/\btool\.session_\w+\s*\(/u.test(src)) return "message";

  const hasBash =
    /\b(?:tool\.bash|execSync|execFileSync|spawnSync|spawn|subprocess\.(?:run|Popen)|os\.system)\s*\(/u.test(
      src,
    );
  if (
    hasBash &&
    /\b(?:git\s+(?:add|commit|push|pull|merge|rebase|checkout|tag|reset|worktree)|pnpm|npm|yarn|bun|vp\s+(?:test|build|check|exec)|vitest|jest|pytest|cargo|tsc|tsgo|chmod|mkdir|rm\s+-|cp\s+|mv\s+|gh\s+|apply\.mjs|node\s+--test)\b/u.test(
      src,
    )
  ) {
    return "command";
  }

  if (
    /\b(?:fetch|tool\.(?:browser_agent|webfetch|web_search|deep_research))\s*\(/u.test(src)
  ) {
    return "globe";
  }

  if (
    /\b(?:rg|grep|ag|ack|fd|find|glob|tool\.(?:tool_search|memory_search|grep|glob|find|session_search))\b/u.test(
      src,
    ) ||
    /(?:검색|찾기|필터링|\bsearch\b|\bgrep\b|\bfind\b)/iu.test(hint)
  ) {
    return "search";
  }

  if (
    /(?:^|[^\w.])read\s*\(/m.test(src) ||
    /\b(?:readFile(?:Sync)?|readdir(?:Sync)?|stat(?:Sync)?|open\s*\(|tool\.read)\b/u.test(src) ||
    (hasBash &&
      /\b(?:cat|head|tail|ls|pwd|wc|shasum|diff|git\s+(?:status|log|diff|show|branch|rev-parse))\b/u.test(
        src,
      )) ||
    /(?:읽기|확인|조회|목록|구조|상태|\bread\b|\binspect\b|\blist\b|\bcheck\b)/iu.test(hint)
  ) {
    return "eye";
  }

  if (hasBash) return "command";

  return "code";
}

export function classifyMobileBashIcon(
  command: string | undefined,
  summary?: string | undefined,
): RubatoMobileToolIcon {
  const cmd = typeof command === "string" ? command.trim() : "";
  const hint = typeof summary === "string" ? summary : "";
  if (cmd.length === 0 && hint.length === 0) return "command";

  if (
    /\b(?:git\s+(?:add|commit|push|pull|merge|rebase|checkout|tag|reset|worktree|cherry-pick)|pnpm|npm|yarn|bun|vp\s+(?:test|build|check|exec)|vitest|jest|pytest|cargo|go\s+(?:test|build)|tsc|tsgo|chmod|chown|mkdir|rm\s+|cp\s+|mv\s+|touch\s+|tee\s+|sed\s+-i|gh\s+|apply\.mjs|node\s+--test|xcodebuild|pod\s+|gradle|swift\s+build)\b/u.test(
      cmd,
    )
  ) {
    return "command";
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

  return "command";
}

function unwrapMcpProxyCall(
  toolName: string | null | undefined,
  input: Record<string, unknown> | undefined,
): {
  readonly toolName: string | null | undefined;
  readonly input: Record<string, unknown> | undefined;
} {
  if (typeof toolName !== "string") return { toolName, input };
  const normalized = toolName.trim().replace(/^Run(?:ning)?\s+/i, "").replace(/\?$/, "");
  if (normalized !== "call_mcp_tool") return { toolName, input };
  const innerName =
    firstLine(input?.ToolName) ?? firstLine(input?.toolName) ?? firstLine(input?.tool);
  if (!innerName) return { toolName, input };
  const innerArgs =
    asRecord(input?.Arguments) ?? asRecord(input?.arguments) ?? asRecord(input?.args) ?? input;
  return { toolName: innerName, input: innerArgs };
}

export function rubatoMobileToolIconName(
  toolName: string | null | undefined,
  context?: {
    readonly code?: string | undefined;
    readonly command?: string | undefined;
    readonly summary?: string | undefined;
  },
): RubatoMobileToolIcon | undefined {
  const resolved = resolveRubatoMobileToolName(toolName);
  if (resolved === undefined) return undefined;
  const name = resolved.name;
  switch (name) {
    case "eval":
      return context && (context.code || context.summary)
        ? classifyMobileEvalIcon(context.code, context.summary)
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
        ? classifyMobileBashIcon(context.command, context.summary)
        : "command";
    case "bash_output":
    case "bash_input":
    case "bash_resize":
    case "kill_bash":
      return "command";
    case "read":
    case "monitor":
      return "eye";
    case "apply_patch":
    case "edit":
    case "write":
      return "edit";
    case "todo":
      return "check";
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
  if (name.startsWith("Agent") || name.startsWith("team_")) return "agent";
  if (name.startsWith("session_")) return "message";
  if (name.startsWith("schedule_")) return "clock";
  return undefined;
}

export function rubatoMobileTurnItemIconName(
  item: OrchestrationV2TurnItem,
): RubatoMobileToolIcon | undefined {
  if (item.type === "command_execution") {
    if (typeof item.input === "string" && item.input.trim().length > 0) {
      return classifyMobileBashIcon(item.input, item.title ?? undefined);
    }
    return undefined;
  }
  if (item.type === "dynamic_tool") {
    const rawInput = asRecord(item.input);
    const unwrapped = unwrapMcpProxyCall(item.toolName, rawInput);
    const input = unwrapped.input;
    const context = {
      code: typeof input?.code === "string" ? input.code : undefined,
      command: typeof input?.command === "string" ? input.command : undefined,
      summary:
        firstLine(input?.summary) ??
        firstLine(input?.description) ??
        firstLine(input?.toolSummary) ??
        firstLine(item.title),
    };
    const byName = rubatoMobileToolIconName(unwrapped.toolName, context);
    if (byName !== undefined) return byName;
    const byTitle = rubatoMobileToolIconName(item.title, context);
    if (byTitle !== undefined) return byTitle;
  }
  return undefined;
}

const GROUP_ICON_PRIORITY: Readonly<Partial<Record<RubatoMobileToolIcon, number>>> = {
  edit: 10,
  command: 9,
  globe: 8,
  browser: 8,
  computer: 8,
  agent: 7,
  image: 7,
  clock: 7,
  message: 6,
  check: 6,
  search: 5,
  eye: 4,
  brain: 3,
  code: 2,
};

/**
 * Picks the most frequently used tool icon in a collapsed work group (skipping reasoning
 * entries and breaking ties by action weight) so "Used N tools" reflects what the turn did most.
 */
export function rubatoMobileWorkGroupIconName(
  activities: ReadonlyArray<{
    readonly icon: string;
    readonly workEntry?: { readonly itemType?: string };
  }>,
): RubatoMobileToolIcon | undefined {
  const counts = new Map<RubatoMobileToolIcon, number>();
  for (const activity of activities) {
    if (activity.workEntry?.itemType === "reasoning") continue;
    const icon = activity.icon as RubatoMobileToolIcon;
    if (!icon || !(icon in GROUP_ICON_PRIORITY)) continue;
    counts.set(icon, (counts.get(icon) ?? 0) + 1);
  }
  let bestIcon: RubatoMobileToolIcon | undefined;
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

function isKoreanToolLocale(resolve?: MessageResolver, locale?: string): boolean {
  if (typeof locale === "string" && locale.trim().length > 0) {
    return locale.trim().toLowerCase().startsWith("ko");
  }
  if (resolve) {
    try {
      return /[\uac00-\ud7a3]/u.test(formatReadToolLabel("x", 0, resolve));
    } catch {
      // Fall through to English default.
    }
  }
  return false;
}

const KOREAN_NOTIFICATION_SUMMARIES: Readonly<Record<string, string>> = {
  "Background activity updated": "백그라운드 작업이 업데이트되었습니다",
};

export function formatRubatoMobileNotificationSummary(
  summary: string,
  resolve?: MessageResolver,
  locale?: string,
): string {
  if (!isKoreanToolLocale(resolve, locale)) return summary;
  const mapped = KOREAN_NOTIFICATION_SUMMARIES[summary.trim()];
  return mapped ?? summary;
}

export function formatRubatoMobileDynamicToolLabel(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
  resolve?: MessageResolver,
  locale?: string,
): string | undefined {
  const rawInput = asRecord(item.input);
  const unwrapped = unwrapMcpProxyCall(item.toolName, rawInput);
  const resolved =
    resolveRubatoMobileToolName(unwrapped.toolName) ?? resolveRubatoMobileToolName(item.title);
  if (resolved === undefined) return undefined;

  const name = resolved.name;
  const input = unwrapped.input;
  const ko = isKoreanToolLocale(resolve, locale);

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
    if (paths.length === 1) return ko ? `${paths[0]} 변경됨` : `Edited ${paths[0]}`;
    if (paths.length > 1) return ko ? `${paths.length}개 파일 변경됨` : `Edited ${paths.length} files`;
    return firstLine(input?.toolSummary) ?? (ko ? "파일 편집" : "Edit files");
  }

  if (name === "eval") {
    const summary = firstLine(input?.summary) ?? firstLine(input?.toolSummary);
    if (summary) return summary;
    const lang = firstLine(input?.language)?.toLowerCase();
    if (lang === "py" || lang === "python") return ko ? "Python 셀 실행" : "Run Python";
    if (lang === "js" || lang === "javascript") return ko ? "JS 셀 실행" : "Run JavaScript";
    return ko ? "코드 실행" : "Run code";
  }

  if (name === "memory_search") {
    const query = firstLine(input?.query);
    const verb = ko ? "메모리 검색" : "Search memory";
    return query ? `${verb} · ${query}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "tool_search") {
    const query = firstLine(input?.query);
    const verb = ko ? "도구 찾기" : "Find tools";
    return query ? `${verb} · ${query}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "monitor") {
    const desc = firstLine(input?.description);
    if (desc) return desc;
    const target = firstLine(input?.command) ?? firstLine(input?.path);
    const verb = ko ? "감시" : "Monitor";
    return target ? `${verb} · ${target}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "todo") {
    const op = firstLine(input?.op);
    const task = firstLine(input?.task);
    if (op === "start" && task) return ko ? `할 일 시작 · ${task}` : `Start task · ${task}`;
    if (op === "done" && task) return ko ? `할 일 완료 · ${task}` : `Complete task · ${task}`;
    if (op === "drop" && task) return ko ? `할 일 제외 · ${task}` : `Drop task · ${task}`;
    if (op === "view") return ko ? "할 일 확인" : "View tasks";
    return firstLine(input?.toolSummary) ?? (ko ? "할 일 업데이트" : "Update tasks");
  }

  if (name === "bash_output") {
    const id = firstLine(input?.bash_id);
    const filter = firstLine(input?.filter);
    const verb = ko ? "터미널 출력" : "Terminal output";
    return filter
      ? `${verb} · ${filter}`
      : id
        ? `${verb} · ${id}`
        : (ko ? "터미널 출력 확인" : "Check terminal output");
  }
  if (name === "bash_input") {
    const text = firstLine(input?.input);
    const verb = ko ? "터미널 입력" : "Terminal input";
    return text ? `${verb} · ${text}` : verb;
  }
  if (name === "bash_resize") return ko ? "터미널 크기 조정" : "Resize terminal";
  if (name === "kill_bash") {
    const id = firstLine(input?.bash_id);
    const verb = ko ? "터미널 종료" : "Stop terminal";
    return id ? `${verb} · ${id}` : verb;
  }

  if (name === "browser_agent") {
    const task =
      firstLine(input?.prompt) ??
      firstLine(input?.task) ??
      firstLine(input?.goal) ??
      firstLine(input?.url);
    return task
      ? `${ko ? "브라우저" : "Browser"} · ${task}`
      : (firstLine(input?.toolSummary) ?? (ko ? "브라우저 작업" : "Browser task"));
  }

  if (name === "computer_use") {
    const task = firstLine(input?.prompt) ?? firstLine(input?.task) ?? firstLine(input?.goal);
    const verb = ko ? "컴퓨터 제어" : "Desktop control";
    return task ? `${verb} · ${task}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "deep_research") {
    const query = firstLine(input?.query) ?? firstLine(input?.topic) ?? firstLine(input?.question);
    const verb = ko ? "딥 리서치" : "Deep research";
    return query ? `${verb} · ${query}` : (firstLine(input?.toolSummary) ?? verb);
  }

  if (name === "session_search") {
    const query = firstLine(input?.query);
    const verb = ko ? "대화 검색" : "Search chats";
    return query ? `${verb} · ${query}` : verb;
  }
  if (name === "session_list") return ko ? "대화 목록 확인" : "List chats";
  if (name === "session_read") return firstLine(input?.toolSummary) ?? (ko ? "대화 읽기" : "Read chat");
  if (name === "session_send") {
    const msg = firstLine(input?.message) ?? firstLine(input?.text);
    return msg
      ? `${ko ? "대화 메시지" : "Send message"} · ${msg}`
      : (ko ? "대화 메시지 보내기" : "Send message");
  }
  if (name === "session_wait") return firstLine(input?.toolSummary) ?? (ko ? "대화 응답 대기" : "Wait for reply");
  if (name === "session_create") return firstLine(input?.title) ?? (ko ? "새 대화 열기" : "New chat");
  if (name === "session_fork") return firstLine(input?.title) ?? (ko ? "대화 분기" : "Fork chat");

  if (name === "Agent" || name === "team_create") {
    return firstLine(input?.summary) ?? firstLine(input?.toolSummary) ?? name;
  }
  if (name === "AgentSend") {
    const msg = firstLine(input?.message);
    const verb = ko ? "에이전트 지시" : "Message agent";
    return msg ? `${verb} · ${msg}` : verb;
  }
  if (name === "AgentCancel") return ko ? "에이전트 중단" : "Stop agent";
  if (name === "AgentPause") return ko ? "에이전트 일시정지" : "Pause agent";
  if (name === "AgentPeek") return ko ? "에이전트 상태 확인" : "Check agent status";
  if (name.startsWith("team_")) {
    return firstLine(input?.summary) ?? firstLine(input?.toolSummary) ?? name.replace(/_/gu, " ");
  }

  if (name === "image_create") {
    const prompt = firstLine(input?.prompt);
    const verb = ko ? "이미지 생성" : "Generate image";
    return prompt ? `${verb} · ${prompt}` : verb;
  }
  if (name === "image_edit") {
    const prompt = firstLine(input?.prompt);
    const verb = ko ? "이미지 편집" : "Edit image";
    return prompt ? `${verb} · ${prompt}` : verb;
  }

  const fallback =
    firstLine(input?.summary) ?? firstLine(input?.description) ?? firstLine(input?.toolSummary);
  if (fallback) return fallback;
  return resolved.fromMcp ? name.replace(/[_-]+/gu, " ") : undefined;
}

/** Formats elapsed milliseconds into a quiet, compact duration label (`240ms`, `1.4s`, `1m 12s`). */
export function formatMobileToolDuration(ms: number | undefined): string | undefined {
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
  if (typeof value === "object" && "epochMillis" in value) {
    const ms = (value as { readonly epochMillis?: unknown }).epochMillis;
    if (typeof ms === "number" && Number.isFinite(ms)) return ms;
  }
  return undefined;
}

export function mobileActivityDurationLabel(activity: {
  readonly lifecycleStatus?: string;
  readonly workEntry?: { readonly itemType?: string };
  readonly projectedItem?: {
    readonly item?: {
      readonly status?: string;
      readonly startedAt?: unknown;
      readonly completedAt?: unknown;
    };
  };
}): string | undefined {
  if (activity.workEntry?.itemType === "reasoning") return undefined;
  if (activity.lifecycleStatus === "inProgress") return undefined;
  const item = activity.projectedItem?.item;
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
  return formatMobileToolDuration(endMs - startMs);
}

export interface MobileToolLabelHierarchy {
  readonly verb?: string;
  readonly primary: string;
  readonly secondary?: string;
}

function splitPathPrimarySecondary(
  rawPath: string,
): { primary: string; secondary: string } | undefined {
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
export function splitMobileToolLabelHierarchy(
  label: string,
  locale?: string,
): MobileToolLabelHierarchy {
  const trimmed = label.trim();
  if (trimmed.length === 0) return { primary: label };
  const explicitKo =
    typeof locale === "string" && locale.trim().length > 0
      ? locale.trim().toLowerCase().startsWith("ko")
      : undefined;

  const legacyKo = LEGACY_MEMORY_SEARCH_KO.exec(trimmed);
  if (legacyKo?.[1]) {
    return { verb: (explicitKo ?? true) ? "메모리 검색" : "Search memory", primary: legacyKo[1].trim() };
  }
  const legacyEn = LEGACY_MEMORY_SEARCH_EN.exec(trimmed);
  if (legacyEn?.[1]) {
    return { verb: (explicitKo ?? false) ? "메모리 검색" : "Search memory", primary: legacyEn[1].trim() };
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
