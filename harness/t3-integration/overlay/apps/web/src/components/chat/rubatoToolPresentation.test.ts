import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

import {
  formatRubatoDynamicToolLabel,
  resolveRubatoToolName,
  rubatoToolIconName,
} from "./rubatoToolPresentation";

function makeDynamicTool(
  overrides: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>>,
): Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }> {
  return {
    id: "item-1" as never,
    threadId: "thread-1" as never,
    runId: "run-1" as never,
    nodeId: "node-1" as never,
    providerThreadId: "pt-1" as never,
    providerTurnId: "pturn-1" as never,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: "2026-12-01T00:00:00.000Z" as never,
    completedAt: "2026-12-01T00:00:01.000Z" as never,
    updatedAt: "2026-12-01T00:00:01.000Z" as never,
    type: "dynamic_tool",
    toolName: "eval",
    input: {},
    ...overrides,
  };
}

describe("rubatoToolPresentation", () => {
  it("resolves canonical tool names across native Pi, direct AGY MCP, and proxied MCP", () => {
    expect(resolveRubatoToolName("eval")).toEqual({ name: "eval", fromMcp: false });
    expect(resolveRubatoToolName("Run mcp_rubato-tools_eval")).toEqual({
      name: "eval",
      fromMcp: true,
    });
    expect(resolveRubatoToolName("Running mcp_rubato-tools_memory_search?")).toEqual({
      name: "memory_search",
      fromMcp: true,
    });
    expect(resolveRubatoToolName("rubato-tools.session_search")).toEqual({
      name: "session_search",
      fromMcp: true,
    });
    expect(resolveRubatoToolName("unknown_external_tool")).toBeUndefined();
  });

  it("assigns dedicated icons for Rubato tools", () => {
    expect(rubatoToolIconName("eval")).toBe("code");
    expect(rubatoToolIconName("Run mcp_rubato-tools_eval")).toBe("code");
    expect(rubatoToolIconName("memory_search")).toBe("brain");
    expect(rubatoToolIconName("tool_search")).toBe("search");
    expect(rubatoToolIconName("monitor")).toBe("eye");
    expect(rubatoToolIconName("todo")).toBe("list-todo");
    expect(rubatoToolIconName("bash_output")).toBe("terminal");
    expect(rubatoToolIconName("AgentSend")).toBe("bot");
    expect(rubatoToolIconName("browser_agent")).toBe("browser");
    expect(rubatoToolIconName("deep_research")).toBe("globe");
    expect(rubatoToolIconName("rubato-tools.session_send")).toBe("message-circle");
    expect(rubatoToolIconName("image_create")).toBe("zap");
  });

  it("formats native and legacy AGY eval, memory_search, todo, and monitor rows cleanly", () => {
    expect(
      formatRubatoDynamicToolLabel(
        makeDynamicTool({
          toolName: "eval",
          title: "eval",
          input: { summary: "어댑터 도구 매핑 구조 확인", language: "js" },
        }),
      ),
    ).toBe("어댑터 도구 매핑 구조 확인");

    expect(
      formatRubatoDynamicToolLabel(
        makeDynamicTool({
          toolName: "Run mcp_rubato-tools_eval",
          title: "Run mcp_rubato-tools_eval",
          input: { summary: "SQLite 최근 턴 아이템 확인", language: "py" },
        }),
      ),
    ).toBe("SQLite 최근 턴 아이템 확인");

    expect(
      formatRubatoDynamicToolLabel(
        makeDynamicTool({
          toolName: "memory_search",
          title: "memory_search",
          input: { query: "agy acp tool rendering" },
        }),
      ),
    ).toBe("기억 검색 · agy acp tool rendering");

    expect(
      formatRubatoDynamicToolLabel(
        makeDynamicTool({
          toolName: "todo",
          title: "todo",
          input: { op: "done", task: "도구 아이콘 매핑" },
        }),
      ),
    ).toBe("할 일 완료 · 도구 아이콘 매핑");

    expect(
      formatRubatoDynamicToolLabel(
        makeDynamicTool({
          toolName: "monitor",
          title: "monitor",
          input: { description: "빌드 완료 감시", command: "pnpm build" },
        }),
      ),
    ).toBe("빌드 완료 감시");
  });

  it("keeps server-provided non-generic titles intact", () => {
    expect(
      formatRubatoDynamicToolLabel(
        makeDynamicTool({
          toolName: "eval",
          title: "서버 타입체크 실행",
          input: { code: "1+1" },
        }),
      ),
    ).toBe("서버 타입체크 실행");
  });
});
