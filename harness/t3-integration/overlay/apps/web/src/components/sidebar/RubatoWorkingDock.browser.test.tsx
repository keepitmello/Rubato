// Working docks at the bottom of the sidebar while it has work (RubatoWorkingDock.tsx): with more
// threads than the sidebar holds, what is running is on screen without scrolling, and the list
// scrolled to its end shows Working in its own place again.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import "~/rubatoSectionScale.css";
import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { readLocalApi } from "../../localApi";
import { useThreadActions } from "../../hooks/useThreadActions";
import { readEnvironmentScope } from "../../state/session";
import { threadTriagePermitted } from "../../state/use-orchestration-command";
import { forkThread, threadCanFork } from "./rubatoThreadFork";
import { useProjects, useQuietThreadShells, useServerConfigEnvironmentIds, useServerConfigs } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { useStatusBoard } from "../../state/rubatoStatusBoard";
import type { Project } from "../../types";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";
import { __resetSidebarFoldsForTests } from "./rubatoSidebarFold";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../localApi", { spy: true });
vi.mock("../../hooks/useThreadActions", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/use-orchestration-command", { spy: true });
vi.mock("./rubatoThreadFork", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../../state/rubatoStatusBoard", { spy: true });
vi.mock("../../state/rubatoCompanion", { spy: true });
vi.mock("./SidebarChrome", () => ({ SidebarChromeHeader: () => null, SidebarChromeFooter: () => null }));

const ENV = EnvironmentId.make("local");
const project: Project = {
  id: ProjectId.make("rubato-lab"),
  environmentId: ENV,
  title: "rubato-lab",
  workspaceRoot: "/projects/rubato-lab",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};
const idle = (index: number): EnvironmentThreadShell =>
  makeThreadFixture({ environmentId: ENV, id: ThreadId.make(`idle-${index}`), projectId: project.id, title: `Notes ${index}` });
const running = (): EnvironmentThreadShell =>
  makeThreadFixture({
    environmentId: ENV, id: ThreadId.make("running"), projectId: project.id, title: "Running right now",
    runtime: { status: "running", activeRunId: "run-1", activityStartedAt: new Date().toISOString() } as never,
  });

async function renderSidebar(pinFirst = false) {
  const previous = getClientSettings();
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS });
  localStorage.setItem("t3code:sidebar:working-expanded", "true");
  __resetSidebarFoldsForTests();
  vi.mocked(useRubatoCompanion).mockReturnValue({ status: null, threadId: null, selectedId: null, companions: [] } as never);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useProjects).mockReturnValue([project]);
  const notes = Array.from({ length: 40 }, (_, index) => idle(index));
  if (pinFirst) notes[0] = { ...notes[0]!, pinnedAt: new Date().toISOString() };
  vi.mocked(useQuietThreadShells).mockReturnValue([running(), ...notes]);
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: scopeThreadRef(ENV, ThreadId.make("idle-0")) });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null, activeThread: null, defaultProjectRef: null, defaultProjectFallbackReady: true,
    handleNewThread: vi.fn(), routeDraftId: null, routeThreadRef: null,
  });
  vi.mocked(useStatusBoard).mockReturnValue(null);
  const screen = await render(
    <div style={{ width: 320, height: 640, display: "flex" }}>
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    </div>,
  );
  return { screen, restore: () => __setClientSettingsForTests(previous) };
}

describe("Working docked at the bottom of the sidebar", () => {
  it("keeps what is running on screen below a list longer than the sidebar", async () => {
    const { screen, restore } = await renderSidebar();
    try {
      await vi.waitFor(() => expect(screen.container.querySelector('[data-sidebar-parent="shelf:working"]')).not.toBeNull());
      const viewport = screen.container.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
      const dock = screen.container.querySelector<HTMLElement>("[data-rubato-working-dock]")!;
      const row = dock.querySelector<HTMLElement>('[data-sidebar-parent="shelf:working"]')!;
      expect(row.textContent).toContain("Running right now");
      expect(dock.querySelector('[data-rubato-block-handle="working"]')).not.toBeNull();
      // The list is longer than the sidebar and is not scrolled.
      expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
      expect(viewport.scrollTop).toBe(0);
      // Yet the running thread is inside the visible part, at the bottom.
      const box = viewport.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      expect(at.top).toBeGreaterThanOrEqual(box.top);
      expect(at.bottom).toBeLessThanOrEqual(box.bottom + 1);
      expect(dock.getBoundingClientRect().bottom).toBeGreaterThan(box.bottom - 2);
      const checkBackground = () => {
        expect(getComputedStyle(dock).backgroundColor).toBe("rgba(0, 0, 0, 0)");
        const rect = dock.getBoundingClientRect();
        const behind = dock.previousElementSibling as HTMLElement;
        const x = rect.left + 20;
        const hitsRows = (y: number) => document.elementsFromPoint(x, y).includes(behind);
        expect(hitsRows(rect.top + 2)).toBe(false);
        expect(hitsRows(rect.top - 4)).toBe(true);
        expect(dock.contains(document.elementFromPoint(rect.left + 20, rect.top + 10))).toBe(true);
      };
      await vi.waitFor(checkBackground);
      for (const y of [viewport.scrollHeight / 2, 60, 0]) {
        viewport.scrollTop = y;
        await vi.waitFor(checkBackground);
      }
      const toggle = dock.querySelector<HTMLElement>('[data-rubato-block-handle="working"]')!;
      toggle.click();
      await vi.waitFor(() => expect(row.isConnected).toBe(false));
      await vi.waitFor(checkBackground);
      toggle.click();
      await vi.waitFor(() => expect(dock.textContent).toContain("Running right now"));

      // Scrolled to the end, Working is back in its own place, above Settled.
      viewport.scrollTop = viewport.scrollHeight;
      await vi.waitFor(() => {
        const settled = screen.container.querySelector<HTMLElement>('[data-rubato-block-handle="settled"]');
        expect(settled).not.toBeNull();
        expect(dock.getBoundingClientRect().bottom).toBeLessThanOrEqual(settled!.getBoundingClientRect().top + 1);
      });
    } finally {
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });

  it("dispatches Pin, Archive and Fork from the hovered sidebar row", async () => {
    const pinThread = vi.fn().mockResolvedValue({ _tag: "Success" });
    const archiveThread = vi.fn().mockResolvedValue({ _tag: "Success" });
    const copy = scopeThreadRef(ENV, ThreadId.make("forked"));
    const source = scopeThreadRef(ENV, ThreadId.make("idle-0"));
    vi.mocked(useThreadActions).mockReturnValue({ pinThread, archiveThread } as never);
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    vi.mocked(threadTriagePermitted).mockReturnValue(true);
    vi.mocked(useServerConfigs).mockReturnValue(new Map([[ENV, {
      environment: { capabilities: {} }, settings: {}, providers: [],
    } as never]]));
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([ENV]));
    vi.mocked(threadCanFork).mockReturnValue(true);
    vi.mocked(forkThread).mockResolvedValue(copy);
    let choice = "pin";
    const show = vi.fn(async (items: readonly { id: string; disabled?: boolean }[]) =>
      items.find((item) => item.id === choice && !item.disabled)?.id ?? null,
    );
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show }, dialogs: { confirm: async () => true } } as never);
    const { screen, restore } = await renderSidebar();
    try {
      const row = screen.container.querySelector<HTMLElement>('[data-sidebar-row*="idle-0"]')!;
      await userEvent.hover(row);
      await userEvent.click(row, { button: "right" });
      await vi.waitFor(() => expect(pinThread).toHaveBeenCalledWith(source));
      choice = "archive";
      await userEvent.click(row, { button: "right" });
      await vi.waitFor(() => expect(archiveThread).toHaveBeenCalledWith(source, expect.any(Object)));
      choice = "fork";
      await userEvent.click(row, { button: "right" });
      await vi.waitFor(() => expect(forkThread).toHaveBeenCalledWith(source));
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe(`/${ENV}/${copy.threadId}`));
    } finally {
      await screen[Symbol.asyncDispose]();
      restore();
      for (const mock of [readLocalApi, threadCanFork, forkThread, useThreadActions, readEnvironmentScope, threadTriagePermitted, useServerConfigs, useServerConfigEnvironmentIds]) {
        vi.mocked(mock).mockRestore();
      }
    }
  });

  it("hides and restores home rows without filtering out pinned threads", async () => {
    await page.viewport(1280, 800);
    const { screen, restore } = await renderSidebar(true);
    const hiddenKey = "rubato:home-hidden-projects:v1";
    const previous = localStorage.getItem(hiddenKey);
    try {
      const rows = () => screen.container.querySelectorAll("[data-thread-item]");
      const [first] = rows();
      expect(first).toBeTruthy();
      await userEvent.hover(first!);
      const trigger = screen.container.querySelector('[aria-label="Projects in the list"]')!;
      await userEvent.click(trigger);
      const option = () => document.querySelector('[role="menuitemcheckbox"]')!;
      await vi.waitFor(() => expect(option()?.textContent).toContain(project.title));
      await userEvent.click(option());
      await vi.waitFor(() => expect(rows().length).toBe(1));
      expect(rows()[0]!.textContent).toContain("Notes 0");
      await userEvent.click(option());
      await vi.waitFor(() => expect(rows().length).toBe(41));
    } finally {
      await screen[Symbol.asyncDispose]();
      if (previous === null) localStorage.removeItem(hiddenKey);
      else localStorage.setItem(hiddenKey, previous);
      restore();
    }
  });

  it("measures Working and the inbox through the dock wrappers during a real list drag", async () => {
    const { screen, restore } = await renderSidebar();
    const pointer = (target: EventTarget, type: string, clientY: number) => {
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 4, pointerType: "mouse", clientX: 80, clientY,
      }));
    };
    try {
      const working = screen.container.querySelector<HTMLElement>('[data-rubato-block-handle="working"]')!;
      const pins = screen.container.querySelector<HTMLElement>('[data-testid="sidebar-pinned-header"]')!;
      const top = pins.getBoundingClientRect().top;
      pointer(working, "pointerdown", working.getBoundingClientRect().top);
      pointer(window, "pointermove", top);
      await vi.waitFor(() => {
        const line = document.querySelector<HTMLElement>(".cursor-grabbing.fixed > .bg-primary")!;
        expect(line).not.toBeNull();
        expect(Math.abs(line.getBoundingClientRect().top - top)).toBeLessThan(2);
      });
    } finally {
      pointer(window, "pointercancel", 0);
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });

  it("scales row contents, never the drag targets or the dock viewport", async () => {
    const { screen, restore } = await renderSidebar();
    const root = document.documentElement;
    const originalSize = root.style.fontSize;
    try {
      const dock = screen.container.querySelector<HTMLElement>("[data-rubato-working-dock]")!;
      const row = dock.querySelector<HTMLElement>('[data-sidebar-parent="shelf:working"]')!;
      const idle = screen.container.querySelector<HTMLElement>('[data-sidebar-row*="idle-0"]')!;
      for (const font of [13, 18]) {
        root.style.fontSize = `${font}px`;
        for (const scale of [0.8, 1, 1.5]) {
          root.style.setProperty("--rubato-scale-cards", String(scale));
          await new Promise(requestAnimationFrame);
          for (const item of [row, idle]) {
            expect(item.closest("li")!.currentCSSZoom).toBeCloseTo(1);
            expect(item.currentCSSZoom).toBeCloseTo(scale);
          }
          expect(dock.firstElementChild!.currentCSSZoom).toBeCloseTo(1);
        }
      }
    } finally {
      root.style.fontSize = originalSize;
      root.style.removeProperty("--rubato-scale-cards");
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });

  it("does not remount rows above Working when Working appears or disappears (#80)", async () => {
    const previous = getClientSettings();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS });
    localStorage.setItem("t3code:sidebar:working-expanded", "true");
    __resetSidebarFoldsForTests();
    vi.mocked(useRubatoCompanion).mockReturnValue({ status: null, threadId: null, selectedId: null, companions: [] } as never);
    vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
    vi.mocked(useProjects).mockReturnValue([project]);
    const idleRows = [idle(0), idle(1)];
    vi.mocked(useQuietThreadShells).mockReturnValue(idleRows);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: scopeThreadRef(ENV, ThreadId.make("idle-0")) });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null, activeThread: null, defaultProjectRef: null, defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(), routeDraftId: null, routeThreadRef: null,
    });
    vi.mocked(useStatusBoard).mockReturnValue(null);
    const ui = () => (
      <div style={{ width: 320, height: 640, display: "flex" }}>
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      </div>
    );
    const screen = await render(ui());
    try {
      await vi.waitFor(() => expect(screen.container.querySelector('[data-sidebar-row*="idle-0"]')).not.toBeNull());
      const rowBefore = screen.container.querySelector('[data-sidebar-row*="idle-0"]');
      expect(screen.container.querySelector("[data-rubato-working-dock]")).toBeNull();

      vi.mocked(useQuietThreadShells).mockReturnValue([running(), ...idleRows]);
      await screen.rerender(ui());
      await vi.waitFor(() => expect(screen.container.querySelector("[data-rubato-working-dock]")).not.toBeNull());
      expect(screen.container.querySelector('[data-sidebar-row*="idle-0"]')).toBe(rowBefore);

      vi.mocked(useQuietThreadShells).mockReturnValue(idleRows);
      await screen.rerender(ui());
      await vi.waitFor(() => expect(screen.container.querySelector("[data-rubato-working-dock]")).toBeNull());
      expect(screen.container.querySelector('[data-sidebar-row*="idle-0"]')).toBe(rowBefore);
    } finally {
      await screen[Symbol.asyncDispose]();
      __setClientSettingsForTests(previous);
    }
  });
});
