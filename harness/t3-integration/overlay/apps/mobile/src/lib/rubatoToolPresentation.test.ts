import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

import {
  formatRubatoMobileDynamicToolLabel,
  rubatoMobileToolIconName,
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

describe("rubatoToolPresentation (mobile)", () => {
  it("assigns dedicated mobile icons for Rubato native and AGY MCP tools", () => {
    expect(rubatoMobileToolIconName("eval")).toBe("code");
    expect(rubatoMobileToolIconName("Run mcp_rubato-tools_eval")).toBe("code");
    expect(rubatoMobileToolIconName("memory_search")).toBe("agent");
    expect(rubatoMobileToolIconName("tool_search")).toBe("search");
    expect(rubatoMobileToolIconName("monitor")).toBe("eye");
    expect(rubatoMobileToolIconName("todo")).toBe("check");
    expect(rubatoMobileToolIconName("bash_output")).toBe("command");
    expect(rubatoMobileToolIconName("AgentSend")).toBe("hammer");
    expect(rubatoMobileToolIconName("browser_agent")).toBe("browser");
    expect(rubatoMobileToolIconName("deep_research")).toBe("globe");
    expect(rubatoMobileToolIconName("rubato-tools.session_send")).toBe("message");
    expect(rubatoMobileToolIconName("image_create")).toBe("zap");
  });

  it("formats native and historical AGY MCP tool labels cleanly", () => {
    expect(
      formatRubatoMobileDynamicToolLabel(
        makeDynamicTool({
          toolName: "Run mcp_rubato-tools_eval",
          title: "Run mcp_rubato-tools_eval",
          input: { summary: "모바일 도구 표시 확인", language: "js" },
        }),
      ),
    ).toBe("모바일 도구 표시 확인");

    expect(
      formatRubatoMobileDynamicToolLabel(
        makeDynamicTool({
          toolName: "memory_search",
          title: "memory_search",
          input: { query: "mobile tool icons" },
        }),
      ),
    ).toBe("기억 검색 · mobile tool icons");
  });
});
