// @vitest-environment jsdom
import { act, useContext } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@t3tools/contracts";
import { readAgentTranscript } from "../state/rubatoAgents";
import { RubatoAgentSession } from "./RubatoAgentSession";
import { memberLaunchAgent } from "./rubatoAgentPanelModel";
import { NestedAgentCardContext } from "./chat/RubatoSpawnRow";

vi.mock("../state/rubatoAgents", async (original) => ({
  ...(await original<typeof import("../state/rubatoAgents")>()),
  readAgentTranscript: vi.fn(),
}));
// Render the actual child launch card but not the timeline's virtual list/diff worker.
vi.mock("./chat/MessagesTimeline", () => ({
  MessagesTimeline: () => useContext(NestedAgentCardContext)?.("st_child") ?? null,
}));

it.each(["running", "completed"] as const)("reads only the visible conversation over a %s parent", async (status) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const read = vi.mocked(readAgentTranscript).mockReset().mockImplementation(async ({ taskId }, version) => ({
    found: true, controllable: false, version: "v1",
    ...(version ? { unchanged: true } : { items: taskId === "st_parent" ? [
      { kind: "tool", id: "call", name: "Agent", title: "Agent", itemType: "dynamic_tool_call", message: 0,
        input: "{}", output: "started", child: { id: "st_child", task: "Child task", model: null, status: "running" } },
    ] : [{ kind: "user", text: "Child conversation" }] }),
  }));
  const target = { environmentId: "env" as EnvironmentId, threadId: "thread", cwd: "/p", taskId: "st_parent" };
  const agent = memberLaunchAgent({ id: target.taskId, task: "Parent task", model: null, status });
  const host = document.createElement("div");
  const root = createRoot(host);
  const click = (label: string) => act(async () => {
    const button = host.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    expect(button).not.toBeNull();
    button!.click();
  });
  const change = (state: DocumentVisibilityState) => act(async () => {
    visibility.mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const minute = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  const count = (id: string) => read.mock.calls.filter(([target]) => target.taskId === id).length;
  try {
    await act(async () => root.render(<RubatoAgentSession target={target} agent={agent} onBack={() => {}} />));
    await click("Open Child task");
    read.mockClear();
    await minute();
    expect([count("st_parent"), count("st_child")]).toEqual([0, 60]);
    await change("hidden");
    read.mockClear();
    await minute();
    expect(read).not.toHaveBeenCalled();
    await change("visible");
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenLastCalledWith({ ...target, taskId: "st_child" }, "v1", true);
    await click("Back to member conversation");
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(target, "v1", status === "running");
  } finally {
    act(() => root.unmount());
    visibility.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

