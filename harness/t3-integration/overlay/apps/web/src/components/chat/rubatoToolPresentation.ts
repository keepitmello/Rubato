import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { formatReadToolLabel } from "@t3tools/shared/toolActivityCopy";
import type { MessageResolver } from "../../i18n/messages";
import type { TimelineWorkEntry } from "./timelineRowContext";
import type { WorkEntryIconName } from "./TimelineToolActivityIcon";

const RUBATO_MCP_PREFIX = /^(?:Run(?:ning)?\s+)?(?:mcp_rubato-tools_|rubato-tools\.)(?<tool>[A-Za-z0-9_.-]+)\??$/i;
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

export function rubatoToolIconName(toolName: string | null | undefined): WorkEntryIconName | undefined {
  const resolved = resolveRubatoToolName(toolName);
  if (resolved === undefined) return undefined;
  const name = resolved.name;
  switch (name) {
    case "eval":
      return "code";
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
      return "terminal";
    case "deep_research":
    case "webfetch":
    case "web_search":
      return "globe";
    case "image_create":
    case "image_edit":
      return "zap";
  }
  if (name.startsWith("Agent") || name.startsWith("team_")) return "bot";
  if (name.startsWith("session_")) return "message-circle";
  if (name.startsWith("schedule_")) return "zap";
  return undefined;
}

export function rubatoWorkEntryIconName(
  workEntry: Pick<TimelineWorkEntry, "structuredPayload" | "toolTitle" | "label">,
): WorkEntryIconName | undefined {
  if (workEntry.structuredPayload?.type === "dynamic_tool") {
    const byName = rubatoToolIconName(workEntry.structuredPayload.toolName);
    if (byName !== undefined) return byName;
    const byTitle = rubatoToolIconName(workEntry.structuredPayload.title);
    if (byTitle !== undefined) return byTitle;
  }
  return rubatoToolIconName(workEntry.toolTitle) ?? rubatoToolIconName(workEntry.label);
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

function isGenericTitle(title: string | null | undefined, toolName: string): boolean {
  if (typeof title !== "string") return true;
  const trimmed = title.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.toLowerCase() === toolName.toLowerCase()) return true;
  if (RUBATO_MCP_PREFIX.test(trimmed)) return true;
  if (trimmed.toLowerCase() === `rubato-tools.${toolName}`.toLowerCase()) return true;
  if (trimmed.toLowerCase() === toolName.replace(/[_-]+/gu, " ").toLowerCase()) return true;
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
  const resolved =
    resolveRubatoToolName(item.toolName) ?? resolveRubatoToolName(item.title);
  if (resolved === undefined) return undefined;

  const name = resolved.name;
  const input = asRecord(item.input);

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
    if (paths.length === 1) return `${paths[0]} 변경됨`;
    if (paths.length > 1) return `${paths.length}개 파일 변경됨`;
    return firstLine(input?.toolSummary) ?? "apply_patch";
  }

  if (name === "eval") {
    const summary = firstLine(input?.summary) ?? firstLine(input?.toolSummary);
    if (summary) return summary;
    const lang = firstLine(input?.language)?.toLowerCase();
    if (lang === "py" || lang === "python") return "Python 셀 실행";
    if (lang === "js" || lang === "javascript") return "JS 셀 실행";
    return "eval";
  }

  if (name === "memory_search") {
    const query = firstLine(input?.query);
    return query ? `기억 검색 · ${query}` : (firstLine(input?.toolSummary) ?? "기억 검색");
  }

  if (name === "tool_search") {
    const query = firstLine(input?.query);
    return query ? `도구 찾기 · ${query}` : (firstLine(input?.toolSummary) ?? "도구 찾기");
  }

  if (name === "monitor") {
    const desc = firstLine(input?.description);
    if (desc) return desc;
    const target = firstLine(input?.command) ?? firstLine(input?.path);
    return target ? `감시 · ${target}` : (firstLine(input?.toolSummary) ?? "감시");
  }

  if (name === "todo") {
    const op = firstLine(input?.op);
    const task = firstLine(input?.task);
    if (op === "start" && task) return `할 일 시작 · ${task}`;
    if (op === "done" && task) return `할 일 완료 · ${task}`;
    if (op === "drop" && task) return `할 일 제외 · ${task}`;
    if (op === "view") return "할 일 확인";
    return firstLine(input?.toolSummary) ?? "할 일 업데이트";
  }

  if (name === "bash_output") {
    const id = firstLine(input?.bash_id);
    const filter = firstLine(input?.filter);
    return filter
      ? `터미널 출력 · ${filter}`
      : id
        ? `터미널 출력 · ${id}`
        : "터미널 출력 확인";
  }
  if (name === "bash_input") {
    const text = firstLine(input?.input);
    return text ? `터미널 입력 · ${text}` : "터미널 입력";
  }
  if (name === "bash_resize") return "터미널 크기 조정";
  if (name === "kill_bash") {
    const id = firstLine(input?.bash_id);
    return id ? `터미널 종료 · ${id}` : "터미널 종료";
  }

  if (name === "browser_agent") {
    const task = firstLine(input?.prompt) ?? firstLine(input?.task) ?? firstLine(input?.goal) ?? firstLine(input?.url);
    return task ? `브라우저 · ${task}` : (firstLine(input?.toolSummary) ?? "브라우저 작업");
  }

  if (name === "computer_use") {
    const task = firstLine(input?.prompt) ?? firstLine(input?.task) ?? firstLine(input?.goal);
    return task ? `컴퓨터 제어 · ${task}` : (firstLine(input?.toolSummary) ?? "컴퓨터 제어");
  }

  if (name === "deep_research") {
    const query = firstLine(input?.query) ?? firstLine(input?.topic) ?? firstLine(input?.question);
    return query ? `딥 리서치 · ${query}` : (firstLine(input?.toolSummary) ?? "딥 리서치");
  }

  if (name === "session_search") {
    const query = firstLine(input?.query);
    return query ? `대화 검색 · ${query}` : "대화 검색";
  }
  if (name === "session_list") return "대화 목록 확인";
  if (name === "session_read") return firstLine(input?.toolSummary) ?? "대화 읽기";
  if (name === "session_send") {
    const msg = firstLine(input?.message) ?? firstLine(input?.text);
    return msg ? `대화 메시지 · ${msg}` : "대화 메시지 보내기";
  }
  if (name === "session_wait") return firstLine(input?.toolSummary) ?? "대화 응답 대기";
  if (name === "session_create") return firstLine(input?.title) ?? "새 대화 열기";
  if (name === "session_fork") return firstLine(input?.title) ?? "대화 분기";

  if (name === "Agent" || name === "team_create") {
    return firstLine(input?.summary) ?? firstLine(input?.toolSummary) ?? name;
  }
  if (name === "AgentSend") {
    const msg = firstLine(input?.message);
    return msg ? `에이전트 지시 · ${msg}` : "에이전트 지시";
  }
  if (name === "AgentCancel") return "에이전트 중단";
  if (name === "AgentPause") return "에이전트 일시정지";
  if (name === "AgentPeek") return "에이전트 상태 확인";
  if (name.startsWith("team_")) {
    return firstLine(input?.summary) ?? firstLine(input?.toolSummary) ?? name.replace(/_/gu, " ");
  }

  if (name === "image_create") {
    const prompt = firstLine(input?.prompt);
    return prompt ? `이미지 생성 · ${prompt}` : "이미지 생성";
  }
  if (name === "image_edit") {
    const prompt = firstLine(input?.prompt);
    return prompt ? `이미지 편집 · ${prompt}` : "이미지 편집";
  }

  const fallback =
    firstLine(input?.summary) ??
    firstLine(input?.description) ??
    firstLine(input?.toolSummary);
  if (fallback) return fallback;
  return resolved.fromMcp ? name.replace(/[_-]+/gu, " ") : undefined;
}
