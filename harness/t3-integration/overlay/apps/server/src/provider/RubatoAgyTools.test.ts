import { describe, expect, it } from "vite-plus/test";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import { acpToolCallDiffPatch } from "@t3tools/provider-acp/server/adapter";

import { normalizeRubatoAgyToolCall } from "./RubatoAgyTools.ts";

function makeCall(
  overrides: Partial<AcpToolCallState> & { data?: Record<string, unknown> },
): AcpToolCallState {
  const { data, ...rest } = overrides;
  return {
    toolCallId: "call-1",
    kind: "other",
    status: "inProgress",
    ...rest,
    data: {
      toolCallId: "call-1",
      ...(rest.title ? { title: rest.title } : {}),
      ...data,
    },
  };
}

describe("normalizeRubatoAgyToolCall", () => {
  it("projects mcp_rubato-tools_bash as an execute command call", () => {
    const normalized = normalizeRubatoAgyToolCall(
      makeCall({
        title: "Run mcp_rubato-tools_bash",
        data: {
          rawInput: {
            command: "git status -sb",
            toolSummary: "Check git status",
          },
        },
      }),
    );

    expect(normalized.kind).toBe("execute");
    expect(normalized.title).toBe("bash");
    expect(normalized.command).toBe("git status -sb");
    expect(normalized.detail).toBe("git status -sb");
    expect(normalized.data.item).toMatchObject({ command: "git status -sb" });
    expect(normalized.data.rubatoToolName).toBe("bash");
  });

  it("normalizes mcp_rubato_session_Agent and mcp_rubato_session_team_create", () => {
    const agentCall = normalizeRubatoAgyToolCall(
      makeCall({
        title: "Run mcp_rubato_session_Agent",
        data: { rawInput: { summary: "Check layout" } },
      }),
    );
    expect(agentCall.data.rubatoToolName).toBe("Agent");
    expect(agentCall.title).toBe("Check layout");

    const teamCall = normalizeRubatoAgyToolCall(
      makeCall({
        title: "Run mcp_rubato_session_team_create",
        data: { rawInput: { toolSummary: "Create UI team" } },
      }),
    );
    expect(teamCall.data.rubatoToolName).toBe("team_create");
    expect(teamCall.title).toBe("Create UI team");
  });

  it("projects mcp_rubato-tools_eval using its summary instead of raw MCP name", () => {
    const normalized = normalizeRubatoAgyToolCall(
      makeCall({
        title: "Run mcp_rubato-tools_eval",
        data: {
          rawInput: {
            language: "js",
            code: "return 1;",
            summary: "어댑터 도구 매핑 구조 확인",
            toolSummary: "Inspect adapter mapping",
          },
        },
      }),
    );

    expect(normalized.kind).toBe("other");
    expect(normalized.title).toBe("어댑터 도구 매핑 구조 확인");
    expect(normalized.detail).toBe("어댑터 도구 매핑 구조 확인");
    expect(normalized.data.title).toBe("어댑터 도구 매핑 구조 확인");
  });

  it("projects mcp_rubato-tools_read as a read tool call", () => {
    const normalized = normalizeRubatoAgyToolCall(
      makeCall({
        title: "Running mcp_rubato-tools_read",
        data: {
          rawInput: {
            path: "apps/server/src/index.ts",
            toolSummary: "Read server entry",
          },
        },
      }),
    );

    expect(normalized.kind).toBe("read");
    expect(normalized.title).toBe("read");
    expect(normalized.detail).toBe("apps/server/src/index.ts");
  });

  it("projects mcp_rubato-tools_apply_patch as a structured file_change diff", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: src/hello.ts",
      "@@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "*** Add File: src/new.ts",
      "+export const x = 1;",
      "*** End Patch",
    ].join("\n");

    const normalized = normalizeRubatoAgyToolCall(
      makeCall({
        title: "Run mcp_rubato-tools_apply_patch",
        data: {
          rawInput: { input: patch, toolSummary: "Update hello and add new" },
        },
      }),
    );

    expect(normalized.kind).toBe("edit");
    expect(normalized.title).toBeUndefined();
    expect(normalized.detail).toBe("src/hello.ts");
    const content = normalized.data.content as Array<Record<string, unknown>>;
    expect(content).toHaveLength(1);
    expect(content[0]?.changes).toEqual([
      { operation: "update", path: "src/hello.ts" },
      { operation: "add", path: "src/new.ts" },
    ]);
    const diff = acpToolCallDiffPatch(normalized.data.content);
    expect(diff).toContain("--- a/src/hello.ts");
    expect(diff).toContain("+++ b/src/hello.ts");
    expect(diff).toContain("-const b = 2;");
    expect(diff).toContain("+const b = 3;");
    expect(diff).toContain("+++ b/src/new.ts");
  });

  it("strips mcp_rubato-tools_ prefix for other tools and stays idempotent across updates", () => {
    const first = normalizeRubatoAgyToolCall(
      makeCall({
        title: "Run mcp_rubato-tools_memory_search",
        data: {
          rawInput: {
            query: "agy acp tool rendering",
            toolSummary: "Search memory for AGY tool rendering",
          },
        },
      }),
    );
    expect(first.title).toBe("Search memory for AGY tool rendering");

    const second = normalizeRubatoAgyToolCall({
      ...first,
      status: "completed",
      data: { ...first.data, rawOutput: "NO RELEVANT MEMORY" },
    });
    expect(second.title).toBe("Search memory for AGY tool rendering");
    expect(second.status).toBe("completed");
  });

  it("leaves non-rubato-tools calls untouched", () => {
    const native = makeCall({
      kind: "execute",
      title: "Run command",
      command: "ls -la",
      data: { rawInput: { CommandLine: "ls -la" } },
    });
    expect(normalizeRubatoAgyToolCall(native)).toBe(native);
  });
});
