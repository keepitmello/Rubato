import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

import {
  classifyMobileBashIcon,
  classifyMobileEvalIcon,
  formatMobileToolDuration,
  formatRubatoMobileDynamicToolLabel,
  mobileActivityDurationLabel,
  rubatoMobileToolIconName,
  rubatoMobileTurnItemIconName,
  rubatoMobileWorkGroupIconName,
  splitMobileToolLabelHierarchy,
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
    expect(rubatoMobileToolIconName("memory_search")).toBe("brain");
    expect(rubatoMobileToolIconName("tool_search")).toBe("search");
    expect(rubatoMobileToolIconName("monitor")).toBe("eye");
    expect(rubatoMobileToolIconName("todo")).toBe("check");
    expect(rubatoMobileToolIconName("bash_output")).toBe("command");
    expect(rubatoMobileToolIconName("AgentSend")).toBe("agent");
    expect(rubatoMobileToolIconName("browser_agent")).toBe("browser");
    expect(rubatoMobileToolIconName("computer_use")).toBe("computer");
    expect(rubatoMobileToolIconName("deep_research")).toBe("globe");
    expect(rubatoMobileToolIconName("rubato-tools.session_send")).toBe("message");
    expect(rubatoMobileToolIconName("image_create")).toBe("image");
    expect(rubatoMobileToolIconName("image_edit")).toBe("image");
    expect(rubatoMobileToolIconName("schedule_create")).toBe("clock");
  });

  it("classifies eval cells and bash commands by content and summary", () => {
    expect(classifyMobileEvalIcon('await tool.apply_patch({ input: "..." })')).toBe("edit");
    expect(classifyMobileEvalIcon('await tool.Agent({ prompt: "hi" })')).toBe("agent");
    expect(classifyMobileEvalIcon('await tool.bash({ command: "pnpm test" })')).toBe("command");
    expect(classifyMobileEvalIcon('await tool.bash({ command: "rg foo src" })')).toBe("search");
    expect(classifyMobileEvalIcon('await tool.read({ path: "a.ts" })')).toBe("eye");
    expect(classifyMobileEvalIcon("return 1 + 1")).toBe("code");

    expect(classifyMobileBashIcon("git status -sb")).toBe("eye");
    expect(classifyMobileBashIcon("rg -n foo src")).toBe("search");
    expect(classifyMobileBashIcon("curl https://example.com")).toBe("globe");
    expect(classifyMobileBashIcon("git commit -m 'test'")).toBe("command");
  });

  it("unwraps call_mcp_tool proxy calls for both icons and labels", () => {
    const item = makeDynamicTool({
      toolName: "call_mcp_tool",
      title: "call_mcp_tool",
      input: {
        ServerName: "rubato-tools",
        ToolName: "image_create",
        Arguments: { prompt: "고양이 아이콘" },
      },
    });
    expect(rubatoMobileTurnItemIconName(item)).toBe("image");
    expect(formatRubatoMobileDynamicToolLabel(item, undefined, "en")).toBe("Generate image · 고양이 아이콘");
    expect(formatRubatoMobileDynamicToolLabel(item, undefined, "ko")).toBe("이미지 생성 · 고양이 아이콘");
  });

  it("picks the most frequent icon for collapsed work groups with action-weight tie-breaking", () => {
    expect(
      rubatoMobileWorkGroupIconName([
        { icon: "agent", workEntry: { itemType: "reasoning" } },
        { icon: "eye", workEntry: { itemType: "dynamic_tool" } },
        { icon: "eye", workEntry: { itemType: "dynamic_tool" } },
        { icon: "edit", workEntry: { itemType: "file_change" } },
      ]),
    ).toBe("eye");

    expect(
      rubatoMobileWorkGroupIconName([
        { icon: "eye", workEntry: { itemType: "dynamic_tool" } },
        { icon: "edit", workEntry: { itemType: "file_change" } },
      ]),
    ).toBe("edit");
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
          toolName: "eval",
          title: "eval",
          input: {},
        }),
        undefined,
        "en",
      ),
    ).toBe("Run code");

    expect(
      formatRubatoMobileDynamicToolLabel(
        makeDynamicTool({
          toolName: "eval",
          title: "eval",
          input: { language: "py" },
        }),
        undefined,
        "ko",
      ),
    ).toBe("Python 셀 실행");

    expect(
      formatRubatoMobileDynamicToolLabel(
        makeDynamicTool({
          toolName: "memory_search",
          title: "mobile tool icons에 대한 Search memory",
          input: { query: "mobile tool icons" },
        }),
        undefined,
        "en",
      ),
    ).toBe("Search memory · mobile tool icons");

    const koResolve = (() => "읽기 x") as never;
    expect(
      formatRubatoMobileDynamicToolLabel(
        makeDynamicTool({
          toolName: "memory_search",
          title: "mobile tool icons에 대한 Search memory",
          input: { query: "mobile tool icons" },
        }),
        koResolve,
      ),
    ).toBe("메모리 검색 · mobile tool icons");
  });

  it("formats compact tool durations and splits two-tone label hierarchy", () => {
    expect(formatMobileToolDuration(5)).toBeUndefined();
    expect(formatMobileToolDuration(240)).toBe("240ms");
    expect(formatMobileToolDuration(1_420)).toBe("1.4s");
    expect(formatMobileToolDuration(72_000)).toBe("1m 12s");

    expect(
      mobileActivityDurationLabel({
        lifecycleStatus: "completed",
        workEntry: { itemType: "dynamic_tool" },
        projectedItem: {
          item: {
            status: "completed",
            startedAt: "2026-12-02T00:00:00.000Z",
            completedAt: "2026-12-02T00:00:02.300Z",
          },
        },
      }),
    ).toBe("2.3s");

    expect(splitMobileToolLabelHierarchy("읽기 src/lib/rubatoToolPresentation.ts")).toEqual({
      verb: "읽기",
      primary: "rubatoToolPresentation.ts",
      secondary: "src/lib",
    });
    expect(splitMobileToolLabelHierarchy("메모리 검색 · mobile icons")).toEqual({
      verb: "메모리 검색",
      primary: "mobile icons",
    });
    expect(splitMobileToolLabelHierarchy("mobile icons에 대한 Search memory")).toEqual({
      verb: "메모리 검색",
      primary: "mobile icons",
    });
    expect(splitMobileToolLabelHierarchy("mobile icons에 대한 Search memory", "en")).toEqual({
      verb: "Search memory",
      primary: "mobile icons",
    });
  });
});
