// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({
  selectedId: "segno",
  pathname: "/local/segno-thread",
  navigate: vi.fn(),
  panel: vi.fn(async () => ({ leads: [], finished: [], held: [] })),
  memory: vi.fn(async () => ({ exists: false })),
  artCalls: [] as string[],
  avatars: {} as Record<string, string>,
  icons: {} as Record<string, string>,
  avatarListeners: new Set<() => void>(),
  choices: [] as Array<{ id: string; pictureSet: boolean }>,
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => fake.navigate,
  useRouter: () => ({ state: { location: fake.pathname } }),
  useLocation: ({ select }: { select: (location: { pathname: string }) => unknown }) => select({ pathname: fake.pathname }),
}));
vi.mock("../../state/rubatoCompanion", async () => {
  const { useSyncExternalStore } = await import("react");
  const choices = ["segno", "roo", "mika"].map(id => ({
    id, title: id === "segno" ? "Segno" : id === "roo" ? "Roo" : "Mika", threadId: `${id}-thread`,
    settings: { enabled: true }, pictureSet: false,
  }));
  fake.choices = choices;
  return {
    useReadyEnvironmentId: () => "local",
    useRubatoCompanion: () => ({ companions: [...choices] }),
    // Subscribed like the real store, so a picture set later reaches a memoized face.
    useCompanionAvatar: (id: string | undefined) => useSyncExternalStore(
      (listener: () => void) => { fake.avatarListeners.add(listener); return () => fake.avatarListeners.delete(listener); },
      () => (id ? fake.avatars[id] ?? null : null),
    ),
    useCompanionIcon: (id: string) => useSyncExternalStore(
      (listener: () => void) => { fake.avatarListeners.add(listener); return () => fake.avatarListeners.delete(listener); },
      () => fake.icons[id] ?? null,
    ),
    selectCompanion: (id: string) => { fake.selectedId = id; },
    acceptCompanionStatus: vi.fn(),
    useUiText: (text: string) => text,
    rubatoCompanion: {
      panel: fake.panel,
      art: async (_env: string, _state: string, id: string) => {
        fake.artCalls.push(id);
        if (id !== "segno") throw new Error("No character art supplied");
        return { art: { url: "data:image/png;base64,SEGNO_ONLY", version: 1 } };
      },
    },
  };
});
vi.mock("../../state/rubatoSegnoMemory", () => ({ rubatoSegnoMemory: { memory: fake.memory } }));
vi.mock("../../state/environments", () => ({
  usePullRequestsSupported: () => false,
  usePrimaryEnvironmentId: () => "environment-local",
}));
vi.mock("../../state/rubatoSchedule", () => ({
  rubatoSchedule: { revision: async () => ({ revision: 0 }), list: async () => ({ tasks: [] }) },
}));
vi.mock("../../state/rubatoStats", () => ({ useStatsWarmup() {} }));
vi.mock("../../uiStateStore", () => ({
  useUiStateStore: (select: (store: unknown) => unknown) => select({
    sidebarProjectScopeKeys: [], setSidebarProjectScopeKeys() {},
  }),
}));
vi.mock("../sidebar/rubatoProjectList", () => ({
  useRubatoProjectList: () => ({
    list: { listed: [], quiet: [] }, signals: [], lastActivity: {}, remove() {}, add() {}, move() {},
    threads: [],
  }),
}));
vi.mock("../sidebar/RubatoProjectPicker", () => ({ RubatoProjectPicker: () => null }));
vi.mock("../pullRequest/pullRequestListPreferences", () => ({ readPullRequestListPreferences: () => ({}) }));
vi.mock("../ui/sidebar", () => ({
  useSidebar: () => ({ open: false, isMobile: false, setOpen() {} }),
}));
vi.mock("../ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ render }: { render: ReactNode }) => render,
  TooltipPopup: () => null,
}));
vi.mock("../ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  PopoverTrigger: ({ render }: { render: ReactNode }) => render,
  PopoverPopup: () => null,
}));

import { RubatoProjectRail } from "../sidebar/RubatoProjectRail";
import { RubatoCompanionFace } from "./RubatoCompanionFace";
import { RubatoSegnoSpace } from "./RubatoSegnoSpace";
import { HiddenThreadContext } from "./backgroundThread";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("distinct sidebar icons open their own room; Roo stays art-free after visiting Segno and returning", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const right = this.classList.contains("chat-content-lane") ? 600 : 1200;
    return { x: 0, y: 0, left: 0, top: 0, right, bottom: 800, width: right, height: 800, toJSON() {} };
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => { act(() => root.unmount()); host.remove(); };
  const render = () => root.render(<>
    <RubatoProjectRail />
    <div data-testid="profile-faces">
      <RubatoCompanionFace companion={{ id: "roo", title: "Roo" }} />
      <RubatoCompanionFace companion={{ id: "segno", title: "Segno" }} />
    </div>
    <RubatoSegnoSpace companionId={fake.selectedId}><div className="chat-content-lane">Conversation</div></RubatoSegnoSpace>
  </>);
  fake.navigate.mockImplementation(({ params }: { params: { threadId: string } }) => {
    fake.pathname = `/local/${params.threadId}`;
  });
  await act(async () => render());
  await vi.waitFor(() => expect(host.querySelectorAll("[data-rubato-segno-art]")).toHaveLength(1));
  const segno = host.querySelector<HTMLButtonElement>("button[aria-label=Segno]")!;
  const roo = host.querySelector<HTMLButtonElement>("button[aria-label=Roo]")!;
  expect(segno).not.toBeNull();
  expect(roo).not.toBeNull();
  expect(segno.querySelector("[data-rubato-segno-icon]")).not.toBeNull();
  // Only Segno has an icon of its own in the product; another companion shows its initial until it has one.
  expect(roo.textContent).toContain("R");
  expect(roo.querySelector("img")).toBeNull();
  await act(async () => { roo.click(); render(); });
  expect(fake.navigate).toHaveBeenLastCalledWith({
    to: "/$environmentId/$threadId", params: { environmentId: "local", threadId: "roo-thread" },
  });
  await vi.waitFor(() => expect(fake.artCalls).toContain("roo"));
  expect(host.querySelectorAll("[data-rubato-segno-art], aside img")).toHaveLength(0);
  expect(host.querySelector('[data-rubato-companion-id="roo"]')).not.toBeNull();
  await act(async () => { segno.click(); render(); });
  expect(fake.navigate).toHaveBeenLastCalledWith({
    to: "/$environmentId/$threadId", params: { environmentId: "local", threadId: "segno-thread" },
  });
  await vi.waitFor(() => expect(host.querySelector("[data-rubato-segno-art]")?.getAttribute("src")).toContain("SEGNO_ONLY"));
  await act(async () => { roo.click(); render(); });
  expect(host.querySelectorAll("[data-rubato-segno-art], aside img")).toHaveLength(0);
  // A profile photo saved on either device updates the face without replacing the fixed rail glyphs.
  fake.choices.find(item => item.id === "roo")!.pictureSet = true;
  fake.choices.find(item => item.id === "segno")!.pictureSet = true;
  fake.avatars.roo = "data:image/png;base64,ROO_PICTURE";
  fake.avatars.segno = "data:image/png;base64,SEGNO_SET";
  fake.avatars.mika = "data:image/png;base64,MIKA";
  await act(async () => { for (const listener of fake.avatarListeners) listener(); render(); });
  expect([...host.querySelectorAll("[data-testid=profile-faces] img")].map((img) => img.getAttribute("src"))).toEqual([
    fake.avatars.roo,
    fake.avatars.segno,
  ]);
  expect(roo.textContent).toContain("R");
  expect(segno.querySelector("[data-rubato-segno-icon]")).not.toBeNull();
  expect(roo.querySelector("img")).toBeNull();
  expect(segno.querySelector("img")).toBeNull();
  const mika = host.querySelector<HTMLButtonElement>("button[aria-label=Mika]")!;
  expect(mika.textContent).toContain("M");
  expect(mika.querySelector("img")).toBeNull();
  fake.icons.roo = "data:image/png;base64,ROO_ICON";
  // A drawn line icon is SVG, drawn inline so its lines take the text colour.
  fake.icons.mika = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M2 2h20v20z" /></svg>')}`;
  await act(async () => { for (const listener of fake.avatarListeners) listener(); });
  expect(roo.querySelector("img")?.getAttribute("src")).toBe(fake.icons.roo);
  expect(mika.querySelector("img")).toBeNull();
  expect(mika.querySelector("[data-rubato-companion-svg] svg path")?.getAttribute("d")).toBe("M2 2h20v20z");
  expect(host.querySelector("[data-testid=profile-faces] img")?.getAttribute("src")).toBe(fake.avatars.roo);
  delete fake.icons.roo;
  await act(async () => { for (const listener of fake.avatarListeners) listener(); });
  expect(roo.querySelector("img")).toBeNull();
  expect(roo.textContent).toContain("R");
  expect(host.querySelectorAll("[data-rubato-segno-art], aside img")).toHaveLength(0);
});

it("pauses stage and record reads behind Settings or in a hidden window, refreshing both on return", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const root = createRoot(document.createElement("div"));
  const render = (hidden: boolean) => act(async () => root.render(
    <HiddenThreadContext value={hidden}>
      <RubatoSegnoSpace companionId="roo"><div className="chat-content-lane" /></RubatoSegnoSpace>
    </HiddenThreadContext>,
  ));
  const setVisibility = (next: DocumentVisibilityState) => act(async () => {
    visibility.mockReturnValue(next);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const reads = () => [fake.panel.mock.calls.length, fake.memory.mock.calls.length];
  const minute = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  fake.panel.mockClear();
  fake.memory.mockClear();
  try {
    await render(false);
    expect(reads()).toEqual([1, 1]);
    await minute();
    expect(reads()).toEqual([21, 7]);
    await render(true);
    await minute();
    expect(reads()).toEqual([21, 7]);
    await setVisibility("hidden");
    await render(false);
    await minute();
    expect(reads()).toEqual([21, 7]);
    await setVisibility("visible");
    expect(reads()).toEqual([22, 8]);
    await render(true);
    await render(false);
    expect(reads()).toEqual([23, 9]);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});
