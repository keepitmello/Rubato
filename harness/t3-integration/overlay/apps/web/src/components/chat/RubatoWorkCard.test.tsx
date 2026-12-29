// @vitest-environment jsdom
import * as DateTime from "effect/DateTime";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const shells = new Map<string, unknown>();
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../../state/entities", () => ({
  useThreadShell: (ref: { threadId: string } | null) => (ref ? (shells.get(ref.threadId) ?? null) : null),
}));
const threads = vi.hoisted(() => new Map<string, string | null>());
const detail = vi.hoisted(() => ({ item: null as unknown, asked: [] as unknown[] }));
vi.mock("../../state/queries", () => ({
  useTurnItemDetail: (target: unknown) => {
    if (target) detail.asked.push(target);
    return { data: detail.item ? { item: detail.item } : undefined, isPending: !detail.item };
  },
}));
vi.mock("../../state/rubatoCompanion", () => ({
  rubatoCompanion: { thread: vi.fn(async (env: string, sessionId: string) => ({ threadId: threads.get(`${env}:${sessionId}`) ?? null })) },
}));

import { rubatoCompanion } from "../../state/rubatoCompanion";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { RubatoTimelineWorkCard, RubatoWorkCard, useLaunchedThread } from "./RubatoWorkCard";

const launch = {
  tool: "create" as const,
  sessionId: "S2",
  title: "원화 출금 설계",
  model: "anthropic/claude-opus-5-5-sub",
  startsWork: true,
  error: null,
  pending: false,
  launchedAt: null,
};

describe("the work card", () => {
  it("shows the state word, the title and model, and keeps looking until the thread is found", () => {
    const html = renderToStaticMarkup(<RubatoWorkCard launch={launch} environmentId={"env" as never} />);
    expect(html).toContain('data-rubato-work-card="starting"');
    expect(html).toContain("Starting");
    expect(html).toContain("원화 출금 설계");
    expect(html).toContain("opus-5-5-sub");
    // The launched model's maker shows as its logo, with the card's state on its corner.
    expect(html).toContain('data-rubato-model-mark="logo"');
    expect(html).toContain("d97757");
    expect(html).toContain("Looking for the conversation");
    expect(html).not.toContain("Open thread");
  });

  it("shows a launch that failed with its reason and no Open", () => {
    const html = renderToStaticMarkup(
      <RubatoWorkCard launch={{ ...launch, sessionId: null, error: "Could not create a conversation in /nope" }} environmentId={"env" as never} />,
    );
    expect(html).toContain('data-rubato-work-card="failed"');
    expect(html).toContain("Could not create a conversation in /nope");
    expect(html).not.toContain("Open thread");
  });

  it("marks a fork", () => {
    const html = renderToStaticMarkup(<RubatoWorkCard launch={{ ...launch, tool: "fork", title: null }} environmentId={"env" as never} />);
    expect(html).toContain("<span class=\"shrink-0\">Fork</span>");
    expect(html).toContain('data-rubato-work-card-tool="fork"');
  });
});

describe("finding the launched thread", () => {
  it("shares an in-flight lookup between two cards", async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    threads.set("E:shared", "one-thread");
    vi.mocked(rubatoCompanion.thread).mockClear();
    function Card() { return <span>{useLaunchedThread("E" as never, "shared")?.threadId}</span>; }
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<><Card /><Card /></>));
    expect(host.textContent).toBe("one-threadone-thread");
    expect(rubatoCompanion.thread).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });
  it("drops the thread it found once the card shows another conversation or environment", async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    threads.set("E:A", "thread-A");
    const seen: Array<string | null> = [];
    function Probe({ env, sessionId }: { env: string; sessionId: string }) {
      seen.push(useLaunchedThread(env as never, sessionId)?.threadId ?? null);
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<Probe env="E" sessionId="A" />));
    await act(async () => {});
    expect(seen.at(-1)).toBe("thread-A");
    await act(async () => root.render(<Probe env="E" sessionId="B" />));
    expect(seen.at(-1), "another conversation").toBeNull();
    await act(async () => root.render(<Probe env="F" sessionId="A" />));
    expect(seen.at(-1), "the same conversation in another environment").toBeNull();
    act(() => root.unmount());
  });
});

describe("the card in an ordinary thread's timeline", () => {
  const wire = {
    type: "dynamic_tool",
    toolName: "session_create",
    status: "completed",
    input: { title: "Card test A", text: "go" },
    outputOmitted: true,
    updatedAt: DateTime.makeUnsafe("2026-11-09T04:29:16.105Z"),
  };
  const projected = { item: wire, sourceThreadId: "lead", sourceItemId: "item-1" } as never;

  it("asks for the withheld output and says starting until it comes, never failed", () => {
    detail.item = null;
    detail.asked = [];
    const html = renderToStaticMarkup(<RubatoTimelineWorkCard projectedItem={projected} environmentId={"env" as never} />);
    expect(detail.asked).toEqual([expect.objectContaining({ environmentId: "env", threadId: "lead", itemId: "item-1" })]);
    expect(html).toContain('data-rubato-work-card="starting"');
    expect(html).toContain("Card test A");
  });

  it("reads the launched conversation from the fetched output", () => {
    detail.item = { ...wire, outputOmitted: false, output: 'Created "Card test A" (S2) in /w; it is running.\n{"sessionId": "S2"}' };
    const html = renderToStaticMarkup(<RubatoTimelineWorkCard projectedItem={projected} environmentId={"env" as never} />);
    expect(html).toContain('data-rubato-work-card="starting"');
    expect(html).toContain("Looking for the conversation");
    expect(html).not.toContain("names no conversation");
  });

  it("renders nothing when the fetched output names no launched conversation", () => {
    detail.item = { ...wire, outputOmitted: false, output: "Before spawning, read Skill(dispatching)" };
    const html = renderToStaticMarkup(<RubatoTimelineWorkCard projectedItem={projected} environmentId={"env" as never} />);
    expect(html).toBe("");
  });
});


it.each(["rubato-pi", "agy/agy-rubato-lead/neon"])("opens the %s peer from both a companion and regular timeline", async (model) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  const peer = { environmentId: "vm" as never, threadId: "mcp:launch:child" };
  detail.item = null;
  const sessionId = `peer:${model}`;
  vi.mocked(rubatoCompanion.thread).mockResolvedValueOnce({ threadId: null, peer });
  const projectedItem = { item: { type: "dynamic_tool", toolName: "session_create", status: "completed",
    updatedAt: DateTime.nowUnsafe(), output: `Created "VM task" (${sessionId}) in /w.\n${JSON.stringify({ sessionId, model })}` },
    sourceThreadId: "lead", sourceItemId: "launch" } as never;
  try {
    await act(async () => root.render(<>
      <RubatoWorkCard launch={{ ...launch, sessionId, model }} environmentId={"mac" as never} />
      <RubatoTimelineWorkCard projectedItem={projectedItem} environmentId={"mac" as never} />
    </>));
    expect(host.querySelectorAll("button")).toHaveLength(2);
    for (const button of host.querySelectorAll("button")) {
      navigate.mockClear();
      act(() => button.click());
      expect(navigate).toHaveBeenLastCalledWith({ to: "/$environmentId/$threadId", params: peer });
    }
  } finally { act(() => root.unmount()); }
});
