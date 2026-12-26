import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

import {
  classifyBashIcon,
  classifyEvalIcon,
  formatCompanionToolDisplay,
  formatRubatoDynamicToolLabel,
  formatToolDuration,
  resolveRubatoToolName,
  rubatoToolIconName,
  rubatoWorkEntryIconName,
  rubatoWorkGroupIconName,
  splitToolLabelHierarchy,
  workEntryDurationLabel,
} from "./rubatoToolPresentation";
import { workEntryIconName } from "@t3tools/client-runtime/work-log/entry-icon";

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
    expect(rubatoToolIconName("computer_use")).toBe("computer");
    expect(rubatoToolIconName("deep_research")).toBe("globe");
    expect(rubatoToolIconName("rubato-tools.session_send")).toBe("message-circle");
    expect(rubatoToolIconName("image_create")).toBe("image");
    expect(rubatoToolIconName("schedule_create")).toBe("clock");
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
    ).toMatch(/^.+ · agy acp tool rendering$/);

    expect(
      formatRubatoDynamicToolLabel(
        makeDynamicTool({
          toolName: "todo",
          title: "todo",
          input: { op: "done", task: "도구 아이콘 매핑" },
        }),
      ),
    ).toMatch(/^.+ · 도구 아이콘 매핑$/);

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

  it("normalizes generic or mixed-language memory_search titles", () => {
    expect(
      formatRubatoDynamicToolLabel(
        makeDynamicTool({
          toolName: "memory_search",
          title: "Search memory",
          input: { query: "Seno setup" },
        }),
      ),
    ).toMatch(/^.+ · Seno setup$/);

    const split = splitToolLabelHierarchy("Seno setup에 대한 Search memory");
    expect(split.primary).toBe("Seno setup");
    expect(split.verb).toBeTruthy();
    expect(split.verb).not.toBe("기억 검색");
  });

  it("resolves dedicated icons through workEntryIconName (live and completed rows) instead of wrench", () => {
    const evalEntry = {
      id: "work-1",
      createdAt: "2026-12-01T00:00:00.000Z",
      label: "작업 폴더와 세뇨 관련 경로 구조 확인",
      tone: "tool" as const,
      itemType: "dynamic_tool" as const,
      structuredPayload: makeDynamicTool({
        toolName: "eval",
        title: "순수 계산 실행",
        status: "running",
        completedAt: null,
        input: { code: "const x = 1 + 2; return x;", summary: "순수 계산 실행" },
      }),
    };
    expect(rubatoWorkEntryIconName(evalEntry as never) ?? workEntryIconName(evalEntry as never)).toBe("code");
    expect(rubatoWorkGroupIconName([evalEntry as never])).toBe("code");

    expect(
      classifyEvalIcon('await tool.apply_patch({ input: "*** Begin Patch" })', "코드 수정"),
    ).toBe("square-pen");
    expect(
      classifyEvalIcon('await tool.bash({ command: "pnpm test" })', "테스트 실행"),
    ).toBe("terminal");
    expect(
      classifyEvalIcon('await tool.bash({ command: "rg foo src/" })', "문자열 검색"),
    ).toBe("search");
    expect(
      classifyEvalIcon('const txt = await read("package.json", 1, 20); return txt;', "버전 확인"),
    ).toBe("eye");
    expect(
      classifyEvalIcon('const res = await fetch("https://example.com");', "웹 응답"),
    ).toBe("globe");
    expect(
      classifyEvalIcon('const sum = [1,2,3].reduce((a,b) => a+b, 0); return sum;', "합계 계산"),
    ).toBe("code");

    const memEntry = {
      ...evalEntry,
      structuredPayload: makeDynamicTool({ toolName: "memory_search", title: "Search memory" }),
    };
    expect(rubatoWorkEntryIconName(memEntry as never) ?? workEntryIconName(memEntry as never)).toBe("brain");
    expect(
      rubatoWorkGroupIconName([evalEntry as never, memEntry as never, memEntry as never]),
    ).toBe("brain");
    expect(
      rubatoWorkGroupIconName([evalEntry as never, memEntry as never]),
    ).toBe("brain");

    const mcpProxyEntry = {
      ...evalEntry,
      structuredPayload: makeDynamicTool({
        toolName: "call_mcp_tool",
        title: "call_mcp_tool",
        input: {
          ServerName: "rubato-tools",
          ToolName: "session_search",
          Arguments: { query: "release notes" },
        },
      }),
    };
    expect(rubatoWorkEntryIconName(mcpProxyEntry as never) ?? workEntryIconName(mcpProxyEntry as never)).toBe("search");
    expect(formatRubatoDynamicToolLabel(mcpProxyEntry.structuredPayload)).toMatch(/^.+ · release notes$/);

    expect(classifyBashIcon("rg -n 'foo' src/", "코드 검색")).toBe("search");
    expect(classifyBashIcon("git status -sb", "상태 확인")).toBe("eye");
    expect(classifyBashIcon("pnpm test", "테스트")).toBe("terminal");
    expect(classifyBashIcon("curl https://example.com")).toBe("globe");
  });

  it("formats elapsed durations cleanly for completed tools only", () => {
    expect(formatToolDuration(undefined)).toBeUndefined();
    expect(formatToolDuration(5)).toBeUndefined();
    expect(formatToolDuration(240)).toBe("240ms");
    expect(formatToolDuration(1420)).toBe("1.4s");
    expect(formatToolDuration(60_000)).toBe("1m");
    expect(formatToolDuration(72_000)).toBe("1m 12s");

    expect(
      workEntryDurationLabel({
        itemType: "dynamic_tool",
        toolLifecycleStatus: "completed",
        projectedItem: { item: makeDynamicTool({}) } as never,
      }),
    ).toBe("1.0s");

    expect(
      workEntryDurationLabel({
        itemType: "dynamic_tool",
        toolLifecycleStatus: "inProgress",
        projectedItem: { item: makeDynamicTool({ status: "running", completedAt: null }) } as never,
      }),
    ).toBeUndefined();
  });

  it("splits read paths and companion tool rows into two-tone hierarchy", () => {
    expect(splitToolLabelHierarchy("읽기 ~/.gemini/config/skills/harness-engineering/SKILL.md")).toEqual({
      verb: "읽기",
      primary: "SKILL.md",
      secondary: "~/.gemini/config/skills/harness-engineering",
    });
    expect(splitToolLabelHierarchy("메모리 검색 · Seno setup")).toEqual({
      verb: "메모리 검색",
      primary: "Seno setup",
    });
    const readDisplay = formatCompanionToolDisplay("read", "companion/notes/project-request-replay/REPORT.md");
    expect(readDisplay).toMatchObject({
      primary: "REPORT.md",
      secondary: "companion/notes/project-request-replay",
    });
    expect(readDisplay.verb).toBeTruthy();
    const memDisplay = formatCompanionToolDisplay("Run mcp_rubato-tools_memory_search", "Seno setup");
    expect(memDisplay.primary).toBe("Seno setup");
    expect(memDisplay.verb).toBeTruthy();
    expect(memDisplay.verb).not.toBe("기억 검색");
    expect(formatCompanionToolDisplay("eval", "작업 폴더와 세뇨 관련 경로 구조 확인")).toEqual({
      primary: "작업 폴더와 세뇨 관련 경로 구조 확인",
    });
  });
});
