import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";

const RUBATO_MCP_TOOL_TITLE =
  /^(?:Run(?:ning)?\s+)?mcp_(?:rubato-tools|rubato_session|rubato_companion)_(?<tool>[A-Za-z0-9_.-]+)\??$/i;
const TITLE_LIMIT = 240;

interface ApplyPatchFileChangeEntry {
  readonly operation: "add" | "update" | "delete";
  readonly path: string;
  readonly oldPath?: string;
}

interface ParsedApplyPatchFileChange {
  readonly fileName: string;
  readonly changes: ReadonlyArray<ApplyPatchFileChangeEntry>;
  readonly diffStr: string;
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const asNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const firstLine = (value: unknown): string | undefined => {
  const text = asNonEmptyString(value);
  if (text === undefined) return undefined;
  const line = text.split(/\r?\n/u, 1)[0]?.trim() ?? "";
  if (line.length === 0) return undefined;
  return line.length > TITLE_LIMIT ? `${line.slice(0, TITLE_LIMIT - 1)}…` : line;
};

function quoteDiffPath(prefix: "a/" | "b/", filePath: string): string {
  const clean = filePath.replace(/^\/+/, "");
  const full = `${prefix}${clean}`;
  return /[\s"\\]/.test(full) ? JSON.stringify(full) : full;
}

function buildUpdateHunks(lines: ReadonlyArray<string>): string {
  const hunks: Array<{ header: string; body: Array<string> }> = [];
  let current: { header: string; body: Array<string> } | null = null;
  for (const line of lines) {
    if (line === "*** End of File") continue;
    if (line.startsWith("@@")) {
      const contextLabel = line.slice(2).trim();
      current = { header: contextLabel, body: [] };
      hunks.push(current);
      continue;
    }
    if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) {
      if (current === null) {
        current = { header: "", body: [] };
        hunks.push(current);
      }
      current.body.push(line);
    }
  }
  if (hunks.length === 0) return "";
  let oldCursor = 1;
  let newCursor = 1;
  return hunks
    .map((hunk) => {
      let oldCount = 0;
      let newCount = 0;
      for (const line of hunk.body) {
        if (line.startsWith("-")) oldCount += 1;
        else if (line.startsWith("+")) newCount += 1;
        else {
          oldCount += 1;
          newCount += 1;
        }
      }
      const suffix = hunk.header.length > 0 ? ` ${hunk.header}` : "";
      const header = `@@ -${oldCursor},${oldCount} +${newCursor},${newCount} @@${suffix}`;
      oldCursor += Math.max(oldCount, 1);
      newCursor += Math.max(newCount, 1);
      return [header, ...hunk.body].join("\n");
    })
    .join("\n");
}

function parseApplyPatchInput(args: unknown): ParsedApplyPatchFileChange | null {
  const rawInput =
    typeof args === "string" ? args : asNonEmptyString(asRecord(args)?.input);
  if (rawInput === undefined) return null;

  const lines = rawInput.replace(/\r\n/g, "\n").split("\n");
  interface Section {
    operation: "add" | "update" | "delete";
    path: string;
    oldPath?: string;
    lines: Array<string>;
  }
  const sections: Array<Section> = [];
  let current: Section | null = null;

  for (const line of lines) {
    if (line === "*** Begin Patch" || line === "*** End Patch") continue;
    if (line.startsWith("*** Add File: ")) {
      const filePath = line.slice("*** Add File: ".length).trim();
      if (filePath.length > 0) {
        current = { operation: "add", path: filePath, lines: [] };
        sections.push(current);
      }
      continue;
    }
    if (line.startsWith("*** Delete File: ")) {
      const filePath = line.slice("*** Delete File: ".length).trim();
      if (filePath.length > 0) {
        current = { operation: "delete", path: filePath, lines: [] };
        sections.push(current);
      }
      continue;
    }
    if (line.startsWith("*** Update File: ")) {
      const filePath = line.slice("*** Update File: ".length).trim();
      if (filePath.length > 0) {
        current = { operation: "update", path: filePath, lines: [] };
        sections.push(current);
      }
      continue;
    }
    if (line.startsWith("*** Move to: ") && current !== null && current.operation === "update") {
      const newPath = line.slice("*** Move to: ".length).trim();
      if (newPath.length > 0 && newPath !== current.path) {
        current.oldPath = current.path;
        current.path = newPath;
      }
      continue;
    }
    if (current !== null) {
      current.lines.push(line);
    }
  }

  if (sections.length === 0) return null;

  const changes: Array<ApplyPatchFileChangeEntry> = sections.map((section) => ({
    operation: section.operation,
    path: section.path,
    ...(section.oldPath ? { oldPath: section.oldPath } : {}),
  }));

  const diffBlocks: Array<string> = [];
  for (const section of sections) {
    const oldFile = section.oldPath ?? section.path;
    const newFile = section.path;
    const header = `diff --git ${quoteDiffPath("a/", oldFile)} ${quoteDiffPath("b/", newFile)}`;
    if (section.operation === "add") {
      const bodyLines = section.lines.filter((line) => line.startsWith("+"));
      const count = bodyLines.length;
      const hunk = count > 0 ? `@@ -0,0 +1,${count} @@\n${bodyLines.join("\n")}` : "@@ -0,0 +0,0 @@";
      diffBlocks.push(`${header}\n--- /dev/null\n+++ ${quoteDiffPath("b/", newFile)}\n${hunk}`);
    } else if (section.operation === "delete") {
      diffBlocks.push(
        `${header}\n--- ${quoteDiffPath("a/", oldFile)}\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-`,
      );
    } else {
      const hunks = buildUpdateHunks(section.lines);
      if (hunks.length > 0) {
        diffBlocks.push(
          `${header}\n--- ${quoteDiffPath("a/", oldFile)}\n+++ ${quoteDiffPath("b/", newFile)}\n${hunks}`,
        );
      } else {
        diffBlocks.push(
          `${header}\n--- ${quoteDiffPath("a/", oldFile)}\n+++ ${quoteDiffPath("b/", newFile)}`,
        );
      }
    }
  }

  return {
    fileName: changes[0]!.path,
    changes,
    diffStr: diffBlocks.join("\n"),
  };
}

function extractRubatoMcpToolName(toolCall: AcpToolCallState): string | undefined {
  const candidates = [toolCall.title, toolCall.data.title];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const match = RUBATO_MCP_TOOL_TITLE.exec(candidate.trim());
    if (match?.groups?.tool) return match.groups.tool;
  }
  return asNonEmptyString(toolCall.data.rubatoToolName);
}

/**
 * Projects `rubato-tools` MCP calls emitted by official `agy acp`
 * (`Run mcp_rubato-tools_<tool>`) into the same clean tool kinds, titles, and
 * structured diffs that native Rubato threads produce.
 */
export function normalizeRubatoAgyToolCall(toolCall: AcpToolCallState): AcpToolCallState {
  const toolName = extractRubatoMcpToolName(toolCall);
  if (toolName === undefined) return toolCall;

  const rawInput = asRecord(toolCall.data.rawInput);
  const data: Record<string, unknown> = {
    ...toolCall.data,
    rubatoToolName: toolName,
  };

  if (toolName === "bash" || toolName === "powershell") {
    const command = asNonEmptyString(rawInput?.command) ?? asNonEmptyString(toolCall.command);
    const detail = command ?? firstLine(rawInput?.description) ?? firstLine(rawInput?.toolSummary);
    data.kind = "execute";
    data.title = toolName;
    if (command !== undefined) {
      data.command = command;
      data.item = {
        ...(asRecord(data.item) ?? {}),
        command,
      };
    }
    return {
      ...toolCall,
      kind: "execute",
      title: toolName,
      ...(command !== undefined ? { command } : {}),
      ...(detail !== undefined ? { detail } : {}),
      data,
    };
  }

  if (toolName === "read") {
    const filePath = asNonEmptyString(rawInput?.path) ?? asNonEmptyString(rawInput?.file_path);
    data.kind = "read";
    data.title = "read";
    return {
      ...toolCall,
      kind: "read",
      title: "read",
      ...(filePath !== undefined ? { detail: filePath } : {}),
      data,
    };
  }

  if (toolName === "apply_patch") {
    const parsed = parseApplyPatchInput(rawInput);
    data.kind = "edit";
    if (parsed !== null) {
      const existingContent = Array.isArray(data.content)
        ? data.content.filter((entry) => asRecord(entry)?.type !== "diff")
        : [];
      data.content = [
        ...existingContent,
        {
          type: "diff",
          changes: parsed.changes,
          patch: { format: "git_patch", text: parsed.diffStr },
        },
      ];
      delete data.title;
      const { title: _droppedTitle, ...rest } = toolCall;
      return {
        ...rest,
        kind: "edit",
        detail: parsed.fileName,
        data,
      };
    }
    const fallbackTitle = firstLine(rawInput?.toolSummary) ?? "apply_patch";
    data.title = fallbackTitle;
    return {
      ...toolCall,
      kind: "edit",
      title: fallbackTitle,
      data,
    };
  }

  if (toolName === "write" || toolName === "edit") {
    const filePath = asNonEmptyString(rawInput?.path) ?? asNonEmptyString(rawInput?.file_path);
    data.kind = "edit";
    if (filePath !== undefined) {
      delete data.title;
      const { title: _droppedTitle, ...rest } = toolCall;
      return {
        ...rest,
        kind: "edit",
        detail: filePath,
        data,
      };
    }
    data.title = toolName;
    return {
      ...toolCall,
      kind: "edit",
      title: toolName,
      data,
    };
  }

  if (toolName === "eval") {
    const label = firstLine(rawInput?.summary) ?? firstLine(rawInput?.toolSummary) ?? "eval";
    data.kind = "other";
    data.title = label;
    return {
      ...toolCall,
      kind: "other",
      title: label,
      detail: label,
      data,
    };
  }

  if (toolName === "monitor") {
    const label = firstLine(rawInput?.description) ?? firstLine(rawInput?.toolSummary) ?? "monitor";
    const detail =
      firstLine(rawInput?.command) ??
      asNonEmptyString(rawInput?.path) ??
      firstLine(rawInput?.description);
    data.kind = "other";
    data.title = label;
    return {
      ...toolCall,
      kind: "other",
      title: label,
      ...(detail !== undefined ? { detail } : {}),
      data,
    };
  }

  if (
    toolName === "memory_search" ||
    toolName === "tool_search" ||
    toolName === "grep" ||
    toolName === "search"
  ) {
    const query = firstLine(rawInput?.query) ?? firstLine(rawInput?.pattern);
    const label = firstLine(rawInput?.toolSummary) ?? (query ? `${toolName}: ${query}` : toolName);
    const detail = query ?? firstLine(rawInput?.toolSummary);
    data.kind = "other";
    data.title = label;
    return {
      ...toolCall,
      kind: "other",
      title: label,
      ...(detail !== undefined ? { detail } : {}),
      data,
    };
  }

  const label =
    firstLine(rawInput?.summary) ??
    firstLine(rawInput?.description) ??
    firstLine(rawInput?.toolSummary) ??
    toolName;
  data.kind = "other";
  data.title = label;
  return {
    ...toolCall,
    kind: "other",
    title: label,
    ...(label !== toolName ? { detail: label } : {}),
    data,
  };
}
