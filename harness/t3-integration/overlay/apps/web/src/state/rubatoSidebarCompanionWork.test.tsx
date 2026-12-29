// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@t3tools/contracts";

import { useStatusBoard, useStatusBoards } from "./rubatoStatusBoard";
import { useHiddenCompanionWork, useSidebarCompanionWork } from "./rubatoSidebarCompanionWork";

const fake = vi.hoisted(() => ({
  show: false,
  post: vi.fn(),
  rooms: [{ id: "companion", sessionId: "session", threadId: "room", conversationThreadIds: ["old-room"] }],
}));

vi.mock("../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { rubatoShowCompanionLeads: boolean }) => boolean) =>
    select({ rubatoShowCompanionLeads: fake.show }),
}));
vi.mock("./rubatoCompanion", () => ({
  useReadyEnvironmentId: () => "mac",
  useRubatoCompanion: () => ({ companions: fake.rooms }),
}));
vi.mock("./rubatoHttp", () => ({ postRubato: fake.post }));

it("hides work by default and shows it on request without adding rooms back to the sidebar", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const all = ["room", "old-room", "import:pi:mac:lead", "import:pi:mac:fork", "personal"]
    .map((id) => ({ id, environmentId: "mac" as EnvironmentId }));
  fake.post.mockImplementation(async (_id, _route, action) =>
    action === "lead-sessions" ? { sessionIds: ["lead"] } : { workSessionIds: ["fork"] });
  let visible: readonly string[] = [];
  function SidebarList() {
    visible = useSidebarCompanionWork(all).map(({ id }) => id);
    return null;
  }
  try {
    await act(async () => root.render(<SidebarList />));
    expect(visible).toEqual(["personal"]);
    fake.show = true;
    await act(async () => root.render(<SidebarList />));
    expect(visible).toEqual(["import:pi:mac:lead", "import:pi:mac:fork", "personal"]);
    fake.show = false;
    await act(async () => root.render(<SidebarList />));
    expect(visible).toEqual(["personal"]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});


it("keeps VM team requests and revisions separate from the companion machine", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const mac = "mac" as EnvironmentId;
  const vm = "vm" as EnvironmentId;
  const host = document.createElement("div");
  const root = createRoot(host);
  const shell = { environmentId: vm, id: "mcp:launch:child", delegatedFrom: { environmentId: mac, threadId: "room" } };
  fake.post.mockClear().mockImplementation(async (id, _route, _action, body) => ({
    version: id, now: Date.now(), groups: [{ id: body.cwds[0] }],
  }));
  function Working() {
    const work = useHiddenCompanionWork([shell, { ...shell, delegatedFrom: { environmentId: vm, threadId: "room" } }]);
    const boards = useStatusBoards(new Map([[vm, ["/vm"]], [mac, ["/mac"]]]), false);
    const panel = useStatusBoard(vm, ["/vm", "/other"], true);
    return <span>{work.length}:{work[0]?.ownerEnvironmentId}:{work[0]?.thread.environmentId}:{boards.get(mac)?.version}:{panel?.version}</span>;
  }
  try {
    await act(async () => root.render(<Working />));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(host.textContent).toBe("1:mac:vm:mac:vm");
    expect(fake.post.mock.calls.map(([id, , , body]) => [id, body])).toEqual([
      [vm, { cwds: ["/other", "/vm"] }], [mac, { cwds: ["/mac"] }],
    ]);
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(fake.post.mock.calls.slice(2).map(([id, , , body]) => [id, body.version])).toEqual([[vm, vm], [mac, mac]]);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("pauses both machines' display-only status reads in a hidden tab and refreshes them on return", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const mac = "visibility-mac" as EnvironmentId;
  const vm = "visibility-vm" as EnvironmentId;
  const host = document.createElement("div");
  const root = createRoot(host);
  let version = "initial";
  fake.post.mockClear().mockImplementation(async () => ({ version, now: Date.now(), groups: [] }));
  function Working() {
    const boards = useStatusBoards(new Map([[mac, ["/repo"]], [vm, ["/repo"]]]), true);
    return <span>{boards.get(mac)?.version}:{boards.get(vm)?.version}</span>;
  }
  try {
    await act(async () => root.render(<Working />));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(host.textContent).toBe("initial:initial");
    fake.post.mockClear();
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    version = "updated";
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(fake.post).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(fake.post.mock.calls.map(([env]) => env)).toEqual([mac, vm]);
    expect(host.textContent).toBe("updated:updated");
  } finally {
    act(() => root.unmount());
    visibility.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
