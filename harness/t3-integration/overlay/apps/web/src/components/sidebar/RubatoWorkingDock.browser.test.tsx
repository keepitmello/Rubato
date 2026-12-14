// Working docks at the bottom of the sidebar while it has work (RubatoWorkingDock.tsx): with more
// threads than the sidebar holds, what is running is on screen without scrolling, and the list
// scrolled to its end shows Working in its own place again.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { useStatusBoard } from "../../state/rubatoStatusBoard";
import type { Project } from "../../types";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";
import { __resetSidebarFoldsForTests } from "./rubatoSidebarFold";

vi.mock("../../state/entities", { spy: true });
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

async function renderSidebar() {
  const previous = getClientSettings();
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS });
  localStorage.setItem("t3code:sidebar:working-expanded", "true");
  __resetSidebarFoldsForTests();
  vi.mocked(useRubatoCompanion).mockReturnValue({ status: null, threadId: null, selectedId: null, companions: [] } as never);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useQuietThreadShells).mockReturnValue([running(), ...Array.from({ length: 40 }, (_, index) => idle(index))]);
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
        const behind = dock.previousElementSibling!;
        expect(document.elementsFromPoint(rect.left + 20, rect.top + 10).some(el => behind.contains(el))).toBe(false);
      };
      checkBackground();
      const toggle = dock.querySelector<HTMLElement>('[data-rubato-block-handle="working"]')!;
      toggle.click();
      await vi.waitFor(() => expect(row.isConnected).toBe(false));
      checkBackground();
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
