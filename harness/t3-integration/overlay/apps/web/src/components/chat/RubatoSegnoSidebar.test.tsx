// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { SidebarProvider, useSidebar } from "../ui/sidebar";
import { useOpenListAfterSegno, useThreadListFoldedHere } from "./RubatoSegnoSpace";

let sidebar: ReturnType<typeof useSidebar>;
function Reader() {
  sidebar = useSidebar();
  return null;
}
function SegnoSpace() {
  useThreadListFoldedHere();
  return null;
}
let openListAfterSegno: () => void;
function Rail({ inSegno }: { inSegno: boolean }) {
  openListAfterSegno = useOpenListAfterSegno(inSegno);
  return null;
}
function App({ inSegno, defaultOpen, room = "segno" }: { inSegno: boolean; defaultOpen: boolean; room?: string }) {
  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <Reader />
      <Rail inSegno={inSegno} />
      {inSegno ? <SegnoSpace key={room} /> : null}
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
  // Let the same-tick room handoff expire before mounting a different test's sidebar.
  await new Promise((resolve) => setTimeout(resolve, 0));
  host.remove();
  vi.unstubAllGlobals();
});

describe("the thread list in Segno's space", () => {
  it.each([false, true])(
    "opens a project's list once a choice in Segno's space has left it (list open before: %s)",
    async (openBefore) => {
      await render({ inSegno: false, defaultOpen: openBefore });
      await render({ inSegno: true, defaultOpen: openBefore });
      expect(sidebar.open).toBe(false);
      act(() => openListAfterSegno());
      expect(sidebar.open).toBe(false);
      await render({ inSegno: false, defaultOpen: openBefore });
      expect(sidebar.open).toBe(true);
    },
  );

  it("leaves the list as the person had it when nothing asked to open it", async () => {
    await render({ inSegno: false, defaultOpen: false });
    await render({ inSegno: true, defaultOpen: false });
    await render({ inSegno: false, defaultOpen: false });
    expect(sidebar.open).toBe(false);
  });

  it("folds on the way in and opens again on the way out", async () => {
    await render({ inSegno: false, defaultOpen: true });
    expect(sidebar.open).toBe(true);
    await render({ inSegno: true, defaultOpen: true });
    expect(sidebar.open).toBe(false);
    await render({ inSegno: false, defaultOpen: true });
    expect(sidebar.open).toBe(true);
  });

  it("lets the person open it in Segno's space, and still restores their choice on leaving", async () => {
    await render({ inSegno: false, defaultOpen: false });
    await render({ inSegno: true, defaultOpen: false });
    expect(sidebar.open).toBe(false);
    await act(() => sidebar.setOpen(true));
    expect(sidebar.open).toBe(true);
    await render({ inSegno: false, defaultOpen: false });
    expect(sidebar.open).toBe(false);
  });

  it("keeps the list folded when one companion's room hands over to another's (Segno to Roo)", async () => {
    await render({ inSegno: false, defaultOpen: true });
    await render({ inSegno: true, defaultOpen: true, room: "segno" });
    expect(sidebar.open).toBe(false);
    await render({ inSegno: true, defaultOpen: true, room: "roo" });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(sidebar.open).toBe(false);
    await render({ inSegno: false, defaultOpen: true });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(sidebar.open).toBe(true);
  });
});
