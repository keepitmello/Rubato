// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider, useSidebar } from "../ui/sidebar";
import { RubatoThreadSidebar, useThreadSidebarShown } from "./RubatoSegnoSidebar";
import { useOpenListAfterSegno } from "./RubatoSegnoSpace";

let sidebar: ReturnType<typeof useSidebar>;
function Reader() {
  sidebar = useSidebar();
  return null;
}
const route = { pathname: "/", params: {} };
vi.mock("@tanstack/react-router", async (original) => ({ ...await original<typeof import("@tanstack/react-router")>(),
  useMatches: ({ select }: { select: (matches: unknown[]) => boolean }) => select([route]),
}));
vi.mock("../../state/rubatoCompanion", async (original) => ({ ...await original<typeof import("../../state/rubatoCompanion")>(),
  useRubatoCompanion: () => ({ companions: [{ threadId: "segno" }, { threadId: "roo" }] }),
}));
let openListAfterSegno: () => void;
function Rail({ inSegno }: { inSegno: boolean }) {
  openListAfterSegno = useOpenListAfterSegno(inSegno);
  return null;
}
function App({ inSegno, defaultOpen, room = "segno" }: { inSegno: boolean; defaultOpen: boolean; room?: string }) {
  route.pathname = inSegno ? `/local/${room}` : room === "memory" ? "/memory" : "/local/thread";
  route.params = { environmentId: "local", threadId: inSegno ? room : "thread" };
  const shown = useThreadSidebarShown(true, 960);
  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <Reader />
      <Rail inSegno={inSegno} />
      <RubatoThreadSidebar shown={shown}><div data-list=""><input /></div></RubatoThreadSidebar>
      {shown && <button data-toggle="" />}
    </SidebarProvider>
  );
}

let root: Root;
let host: HTMLDivElement;
const render = (props: { inSegno: boolean; defaultOpen: boolean; room?: string }) =>
  act(() => root.render(<App {...props} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("cookieStore", { set: async () => {} });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("desktop thread sidebar", () => {
  it.each([false, true])("retains preference, selection and scroll across Memory and companion rooms (open: %s)", async (defaultOpen) => {
    await render({ inSegno: false, defaultOpen });
    const list = host.querySelector<HTMLElement>("[data-list]")!;
    list.scrollTop = 72;
    list.querySelector("input")!.value = "selection";
    for (const room of ["memory", "segno", "roo"]) {
      await render({ inSegno: room !== "memory", defaultOpen, room });
      expect(list.style.display).toBe("none");
      expect(host.querySelector("[data-toggle]")).toBeNull();
      expect(sidebar.open).toBe(defaultOpen);
    }
    await render({ inSegno: false, defaultOpen });
    expect(host.querySelector("[data-list]")).toBe(list);
    expect(list.style.display).not.toBe("none");
    expect(list.scrollTop).toBe(72);
    expect(list.querySelector("input")!.value).toBe("selection");
    expect(sidebar.open).toBe(defaultOpen);
  });

  it("opens a project explicitly picked in a room after leaving", async () => {
    await render({ inSegno: true, defaultOpen: false });
    act(() => openListAfterSegno());
    expect(sidebar.open).toBe(false);
    await render({ inSegno: false, defaultOpen: false });
    expect(sidebar.open).toBe(true);
  });
});
