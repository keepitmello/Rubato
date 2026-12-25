const labels = new Map<string, [string, string]>([
  ["file", ["파일", "File"]], ["filename", ["파일", "File"]], ["filepath", ["파일", "File"]],
  ["path", ["경로", "Path"]], ["cwd", ["작업 폴더", "Working directory"]],
  ["offset", ["시작 위치", "Offset"]], ["limit", ["최대 개수", "Limit"]],
  ["query", ["검색어", "Query"]], ["pattern", ["검색어", "Pattern"]], ["glob", ["파일 패턴", "Glob"]],
  ["command", ["명령", "Command"]], ["cmd", ["명령", "Command"]], ["timeout", ["제한 시간", "Timeout"]],
  ["url", ["주소", "URL"]], ["uri", ["주소", "URI"]], ["title", ["제목", "Title"]],
  ["patch", ["변경 내용", "Patch"]], ["oldstring", ["기존 내용", "Before"]], ["newstring", ["새 내용", "After"]],
  ["sessionid", ["세션", "Session"]], ["threadid", ["스레드", "Thread"]], ["messages", ["메시지", "Messages"]],
  ["task", ["작업", "Task"]], ["prompt", ["요청", "Prompt"]], ["name", ["이름", "Name"]],
  ["text", ["내용", "Text"]], ["message", ["메시지", "Message"]], ["content", ["내용", "Content"]],
  ["summary", ["요약", "Summary"]], ["description", ["설명", "Description"]], ["status", ["상태", "Status"]],
  ["result", ["결과", "Result"]], ["results", ["결과", "Results"]], ["error", ["오류", "Error"]],
  ["input", ["입력", "Input"]], ["output", ["결과", "Output"]], ["type", ["유형", "Type"]],
]);

export interface ToolDetailRow {
  readonly label: string;
  readonly value: string;
}

/** A preview only. Keep the original string for inspection, including whitespace and omitted keys. */
export function toolDetailRows(text: string, korean: boolean, outputOf?: string): ToolDetailRow[] | null {
  // A command printing JSON, or a file containing JSON, is still a transcript rather than tool fields.
  const tool = outputOf?.replace(/^(?:run(?:ning)?\s+)?(?:mcp_rubato[-_](?:tools|companion|session)_|rubato-tools\.)/i, "");
  if (tool && /^(?:bash(?:_output|_input)?|powershell|shell|terminal|exec_command|read|read_file)\??$/i.test(tool)) return null;
  if (!/^\s*(?:\{|\[)/.test(text)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const rows: ToolDetailRow[] = [];
  let prose = false;
  const visit = (value: unknown, label: string, depth: number) => {
    if (value == null || (typeof value === "string" && !value.trim())) return;
    if (typeof value !== "object") {
      const content = String(value);
      rows.push({ label, value: content.length > 800 ? `${content.slice(0, 800)}…` : content });
      return;
    }
    if (depth >= 5) {
      rows.push({ label, value: "…" });
      return;
    }
    const array = Array.isArray(value);
    for (const [key, child] of Object.entries(value)) {
      if (rows.length >= 20) {
        if (rows.length === 20) rows.push({ label: "", value: "…" });
        break;
      }
      if (key === "toolSummary" || key === "_meta" || (key === "type" && child === "text" && "text" in value)) continue;
      const name = array ? `#${Number(key) + 1}` : labels.get(key.replaceAll("_", "").toLowerCase())?.[korean ? 0 : 1] ?? key;
      if (!depth && /^(text|message|content|summary)$/.test(key) && typeof child === "string" && child.trim()) prose = true;
      visit(child, label ? `${label} · ${name}` : name, depth + 1);
    }
  };
  visit(parsed, "", 0);
  if (!rows.length) return null;
  const first = rows[0];
  if (prose && rows.length === 1 && first) return [{ label: "", value: first.value }];
  return rows;
}

export function rawToolDetailLabel(korean: boolean, open: boolean): string {
  return korean ? (open ? "원문 접기" : "원문 보기") : (open ? "Hide raw JSON" : "Raw JSON");
}
