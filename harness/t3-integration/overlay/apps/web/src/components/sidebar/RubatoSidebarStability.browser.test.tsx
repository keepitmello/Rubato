import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import { useRef, useState } from "react";

import "~/index.css";
import "~/rubatoSectionScale.css";

import { render } from "../../../test/render";

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePullRequestsSupported: () => true,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock(import("../Sidebar"), () => ({
  default: (() => (
    <div data-testid="mock-sidebar-body" className="flex h-full w-full flex-col gap-2 p-2">
      <div className="h-8 rounded-md bg-sidebar-row-hover px-2 py-1 text-xs">Search</div>
      <div className="h-14 rounded-md bg-sidebar-row-selected px-2 py-1 text-xs">Thread A</div>
      <div className="h-14 rounded-md bg-sidebar-row-hover px-2 py-1 text-xs">Thread B</div>
    </div>
  )) as never,
}));
vi.mock(import("../ProjectFavicon"), () => ({
  ProjectFavicon: () => <span data-testid="favicon" />,
  ThreadGroupIcon: () => <span data-testid="group-icon" />,
}));

import { AppSidebarLayout } from "../AppSidebarLayout";
import { THREAD_MAIN_CONTENT_MIN_WIDTH } from "../threadSidebarWidth";
import { RubatoProjectPicker } from "./RubatoProjectPicker";
import { SECTION_SCALE_MAX, SECTION_SCALE_STORAGE_KEY } from "./rubatoSectionScale.logic";
import { useRubatoSidebarBlocks } from "./RubatoSidebarBlockDrag";

function dispatchPointer(target: Element, type: string, init: PointerEventInit) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
      pointerId: 1,
      pointerType: "mouse",
      ...init,
    }),
  );
}

function nextFrames() {
  return new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

function makePrng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("Rubato sidebar UI stability", () => {
  it("fits all six pinned actions and a scrollable project at maximum rail scale", async () => {
    await page.viewport(854, 439);
    localStorage.setItem(SECTION_SCALE_STORAGE_KEY, JSON.stringify({ rail: SECTION_SCALE_MAX }));
    try {
      await using screen = await render(<AppSidebarLayout><main /></AppSidebarLayout>);
      const rail = screen.container.querySelector<HTMLElement>("[data-rubato-rail]")!;
      const projects = rail.firstElementChild as HTMLElement;
      const actions = rail.querySelectorAll<HTMLElement>("[data-rubato-rail-actions] [data-rubato-rail-item]");
      expect(actions).toHaveLength(6);
      expect(rail.getBoundingClientRect().width).toBeCloseTo(52 * SECTION_SCALE_MAX / 100);
      for (const height of [360, 410, 439, 480, 800]) {
        await page.viewport(854, height);
        await nextFrames();
        for (const item of projects.querySelectorAll<HTMLElement>("[data-rubato-rail-item]")) {
          item.scrollIntoView({ block: "nearest" });
          const box = item.getBoundingClientRect();
          expect(box.top).toBeGreaterThanOrEqual(projects.getBoundingClientRect().top - 1);
          expect(box.bottom).toBeLessThanOrEqual(projects.getBoundingClientRect().bottom + 1);
        }
        for (const item of actions) {
          const box = item.getBoundingClientRect();
          expect(box.height).toBeGreaterThanOrEqual(24);
          expect(box.bottom).toBeLessThanOrEqual(height);
          expect(item.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))).toBe(true);
        }
      }
    } finally {
      localStorage.removeItem(SECTION_SCALE_STORAGE_KEY);
      document.documentElement.style.removeProperty("--rubato-scale-rail");
    }
  });

  it("keeps sidebar aligned to RubatoProjectRail during resize drag, collapse, and restore drag", async () => {
    await page.viewport(1280, 800);
    localStorage.clear();
    localStorage.setItem(SECTION_SCALE_STORAGE_KEY, JSON.stringify({ rail: 120 }));
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <main data-testid="main-content" className="min-w-0 flex-1">
            Main
          </main>
        </AppSidebarLayout>,
      );

      const rail = screen.container.querySelector<HTMLElement>("[data-rubato-rail]")!;
      const container = screen.container.querySelector<HTMLElement>(
        '[data-slot="sidebar-container"]',
      )!;
      const resizeRail = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-rail"]')!;
      const expectedLeft = Math.round(rail.getBoundingClientRect().right);
      expect(expectedLeft).toBeGreaterThan(52);

      // 1) Resize drag keeps container flush against the scaled rail (never jumps to 0px).
      const widthBefore = container.getBoundingClientRect().width;
      const startX = resizeRail.getBoundingClientRect().left + 4;
      dispatchPointer(resizeRail, "pointerdown", { clientX: startX, clientY: 200 });
      dispatchPointer(resizeRail, "pointermove", { clientX: startX + 60, clientY: 200 });
      await nextFrames();
      expect(Math.round(container.getBoundingClientRect().left)).toBe(expectedLeft);
      expect(container.getBoundingClientRect().width).toBeGreaterThan(widthBefore + 20);
      dispatchPointer(resizeRail, "pointerup", { clientX: startX + 60, clientY: 200 });
      await nextFrames();
      expect(Math.round(container.getBoundingClientRect().left)).toBe(expectedLeft);

      // 2) Collapse puts restore handle to the right of the rail, never covering rail buttons.
      const trigger = screen.container.querySelector<HTMLElement>('[data-sidebar="trigger"]')!;
      await userEvent.click(trigger);
      await vi.waitFor(() => {
        expect(screen.container.querySelector('[data-slot="sidebar-restore-edge"]')).not.toBeNull();
      });
      const restoreEdge = screen.container.querySelector<HTMLElement>(
        '[data-slot="sidebar-restore-edge"]',
      )!;
      const restoreHandle = screen.container.querySelector<HTMLElement>(
        '[data-slot="sidebar-restore-handle"]',
      )!;
      expect(restoreEdge.getBoundingClientRect().left).toBeGreaterThanOrEqual(expectedLeft);

      // 3) Dragging restore handle positions container at rail.right, not 0px.
      dispatchPointer(restoreHandle, "pointerdown", { clientX: expectedLeft + 8, clientY: 400 });
      dispatchPointer(restoreHandle, "pointermove", { clientX: expectedLeft + 140, clientY: 400 });
      await nextFrames();
      expect(Math.round(container.getBoundingClientRect().left)).toBe(expectedLeft);
      dispatchPointer(restoreHandle, "pointerup", { clientX: expectedLeft + 140, clientY: 400 });
    } finally {
      localStorage.removeItem(SECTION_SCALE_STORAGE_KEY);
      document.documentElement.style.removeProperty("--rubato-scale-rail");
    }
  });

  it("opens the picker from the rail and dismisses it by keyboard or home selection", async () => {
    await page.viewport(960, 480);
    await using screen = await render(<AppSidebarLayout><main>Main</main></AppSidebarLayout>);
    const projects = screen.container.querySelector<HTMLButtonElement>("[data-rubato-projects-button]")!;
    await userEvent.click(projects);
    const picker = () => document.querySelector<HTMLElement>("[data-rubato-project-picker]");
    await vi.waitFor(() => expect(picker()?.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(picker()).toBeNull());
    await userEvent.click(projects);
    await vi.waitFor(() => expect(picker()).not.toBeNull());
    await userEvent.click(picker()!.querySelector('[role="option"]')!);
    await vi.waitFor(() => expect(picker()).toBeNull());
    await userEvent.click(screen.container.querySelector('[aria-label="All projects"]')!);
    expect(picker()).toBeNull();
  });

  it("reserves rail width when clamping max sidebar width on drag and stored width restore", async () => {
    localStorage.setItem("chat_thread_sidebar_width", "500");
    await page.viewport(960, 800);
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <main className="min-w-0 flex-1">Main</main>
        </AppSidebarLayout>,
      );
      const rail = screen.container.querySelector<HTMLElement>("[data-rubato-rail]")!;
      const container = screen.container.querySelector<HTMLElement>(
        '[data-slot="sidebar-container"]',
      )!;
      const resizeRail = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-rail"]')!;

      const assertMainFits = () => {
        const remaining =
          960 - rail.getBoundingClientRect().width - container.getBoundingClientRect().width;
        expect(remaining).toBeGreaterThanOrEqual(THREAD_MAIN_CONTENT_MIN_WIDTH - 1);
      };
      assertMainFits();

      const startX = resizeRail.getBoundingClientRect().left + 4;
      dispatchPointer(resizeRail, "pointerdown", { clientX: startX, clientY: 200 });
      dispatchPointer(resizeRail, "pointermove", { clientX: 900, clientY: 200 });
      await nextFrames();
      dispatchPointer(resizeRail, "pointerup", { clientX: 900, clientY: 200 });
      await nextFrames();
      assertMainFits();
    } finally {
      localStorage.removeItem("chat_thread_sidebar_width");
    }
  });

  it("holds layout invariants across 40 randomized sidebar interactions", async () => {
    const rand = makePrng(20261216);
    localStorage.clear();
    await page.viewport(1280, 800);
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <main className="min-w-0 flex-1">Main</main>
        </AppSidebarLayout>,
      );

      const widths = [600, 767, 768, 920, 1280, 1440];
      const heights = [480, 640, 800];
      const scales = ["0.8", "0.9", "1", "1.2", "1.3", "1.5"];

      for (let step = 0; step < 40; step++) {
        const action = Math.floor(rand() * 6);
        const wrapper = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
        const rail = screen.container.querySelector<HTMLElement>("[data-rubato-rail]");
        const container = screen.container.querySelector<HTMLElement>(
          '[data-slot="sidebar-container"]',
        );
        const resizeRail = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-rail"]');
        const isDesktop = window.innerWidth >= 768;

        if (action === 0) {
          const w = widths[Math.floor(rand() * widths.length)]!;
          const h = heights[Math.floor(rand() * heights.length)]!;
          await page.viewport(w, h);
        } else if (action === 1) {
          document.documentElement.style.setProperty(
            "--rubato-scale-rail",
            scales[Math.floor(rand() * scales.length)]!,
          );
        } else if (action === 2 && isDesktop) {
          const trigger = screen.container.querySelector<HTMLElement>('[data-sidebar="trigger"]');
          if (trigger && getComputedStyle(trigger).display !== "none") {
            await userEvent.click(trigger);
          }
        } else if (action === 3 && isDesktop && resizeRail && wrapper.dataset.sidebarState === "expanded") {
          const startX = resizeRail.getBoundingClientRect().left + 4;
          const delta = Math.floor((rand() - 0.35) * 260);
          dispatchPointer(resizeRail, "pointerdown", { clientX: startX, clientY: 200 });
          dispatchPointer(resizeRail, "pointermove", { clientX: startX + delta, clientY: 200 });
          await nextFrames();
          if (rand() < 0.25) {
            window.dispatchEvent(new Event("blur"));
          } else if (rand() < 0.25) {
            dispatchPointer(resizeRail, "pointercancel", { clientX: startX + delta, clientY: 200 });
          } else {
            dispatchPointer(resizeRail, "pointerup", { clientX: startX + delta, clientY: 200 });
          }
        } else if (action === 4 && isDesktop && wrapper.dataset.sidebarState === "collapsed") {
          const handle = screen.container.querySelector<HTMLElement>(
            '[data-slot="sidebar-restore-handle"]',
          );
          if (handle) {
            const startX = handle.getBoundingClientRect().left + 4;
            const delta = Math.floor(rand() * 180);
            dispatchPointer(handle, "pointerdown", { clientX: startX, clientY: 300 });
            dispatchPointer(handle, "pointermove", { clientX: startX + delta, clientY: 300 });
            await nextFrames();
            dispatchPointer(handle, "pointerup", { clientX: startX + delta, clientY: 300 });
          }
        } else if (action === 5 && isDesktop && resizeRail) {
          resizeRail.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        }

        await nextFrames();

        // Check desktop layout invariants at every step
        if (window.innerWidth >= 768) {
          const liveRail = screen.container.querySelector<HTMLElement>("[data-rubato-rail]");
          const liveContainer = screen.container.querySelector<HTMLElement>(
            '[data-slot="sidebar-container"]',
          );
          const liveControl = screen.container.querySelector<HTMLElement>("[data-sidebar-control]");
          expect(liveRail, `step ${step}: rail must exist on desktop`).not.toBeNull();
          expect(
            liveControl ? getComputedStyle(liveControl).display : "none",
            `step ${step}: sidebar control must stay visible on desktop`,
          ).not.toBe("none");
          expect(wrapper.dataset.sidebarDragState, `step ${step}: no stale drag state`).toBeUndefined();
          if (liveRail && liveContainer && wrapper.dataset.sidebarState === "expanded") {
            expect(
              Math.abs(liveContainer.getBoundingClientRect().left - liveRail.getBoundingClientRect().right),
              `step ${step}: expanded sidebar must align with rail.right`,
            ).toBeLessThanOrEqual(1);
          }
          if (liveRail && wrapper.dataset.sidebarState === "collapsed") {
            const restoreEdge = screen.container.querySelector<HTMLElement>(
              '[data-slot="sidebar-restore-edge"]',
            );
            if (restoreEdge) {
              expect(
                restoreEdge.getBoundingClientRect().left,
                `step ${step}: restore handle must not cover project rail`,
              ).toBeGreaterThanOrEqual(liveRail.getBoundingClientRect().right - 1);
            }
          }
        }
      }
    } finally {
      document.documentElement.style.removeProperty("--rubato-scale-rail");
    }
  });

  it("keeps RubatoProjectPicker keyboard highlight valid on empty results and scrolled into view", async () => {
    await page.viewport(1280, 800);
    const chosen: Array<string | null> = [];
    const moved = vi.fn();
    const projects = Array.from({ length: 25 }, (_, i) => ({
      projectKey: `env-1:proj-${i}`,
      displayName: `Project ${i}`,
      memberProjectRefs: [],
      cwd: `/tmp/p${i}`,
      environmentId: "env-1",
    })) as any[];

    function Wrapper() {
      const [show, setShow] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setShow(true)}>
            load
          </button>
          <RubatoProjectPicker
            list={{ listed: show ? projects : [], quiet: [] }}
            signals={new Map()}
            lastActivity={new Map()}
            scopeKey={null}
            onChoose={(k) => chosen.push(k)}
            onRemove={() => {}}
            onAdd={() => {}}
            onMove={moved}
            onAddProject={() => {}}
            onEditProjects={() => {}}
            onProjectSettings={() => {}}
            onRemoveProject={() => {}}
            threadGroups={[]}
            threadGroupsEnabled={false}
            groupScopeId={null}
            onChooseGroup={() => {}}
            onEditGroup={() => {}}
          />
        </>
      );
    }

    await using screen = await render(<Wrapper />, { router: false });
    const input = screen.getByRole("textbox", { name: "Find a group or project" });
    await userEvent.type(input, "Project");
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.click(screen.getByRole("button", { name: "load" }));
    await userEvent.click(input);
    await userEvent.keyboard("{Enter}");
    expect(chosen).toEqual(["env-1:proj-0"]);
    chosen.length = 0;
    await userEvent.clear(input);
    const projectButtons = screen.container.querySelectorAll<HTMLElement>('[role="option"] > button:first-child');
    const first = projectButtons[0]!;
    const start = first.getBoundingClientRect();
    const finish = projectButtons[2]!.getBoundingClientRect();
    const point = { clientX: start.left + 20, clientY: start.top + 8, isPrimary: true };
    dispatchPointer(first, "pointerdown", point);
    dispatchPointer(document.documentElement, "pointermove", { ...point, clientY: point.clientY + 8 });
    await nextFrames();
    dispatchPointer(document.documentElement, "pointermove", { ...point, clientY: finish.top + 8 });
    await nextFrames();
    dispatchPointer(document.documentElement, "pointerup", { ...point, clientY: finish.top + 8 });
    await vi.waitFor(() => expect(moved).toHaveBeenCalledWith(projects[0].projectKey, projects[2].projectKey));
    expect(chosen).toEqual([]);
    await userEvent.type(input, "Project");
    await userEvent.keyboard("{Enter}");
    expect(chosen).toEqual(["env-1:proj-0"]);

    for (let i = 0; i < 18; i++) {
      await userEvent.keyboard("{ArrowDown}");
    }
    const listbox = screen.container.querySelector<HTMLElement>('[role="listbox"]')!;
    const highlighted = listbox.querySelector<HTMLElement>("[data-highlighted]")!;
    expect(highlighted).not.toBeNull();
    expect(highlighted.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      listbox.getBoundingClientRect().bottom + 1,
    );
  });

  it("cleans up RubatoSidebarBlockDrag overlay and userSelect on window blur", async () => {
    await page.viewport(1280, 800);
    function Harness() {
      const listRef = useRef<HTMLUListElement>(null);
      const { onPointerDownCapture, overlay } = useRubatoSidebarBlocks(listRef);
      return (
        <>
          <ul ref={listRef} onPointerDownCapture={onPointerDownCapture}>
            <li>
              <button type="button" data-rubato-block-handle="recent">
                Recent
              </button>
            </li>
            <li>
              <button type="button" data-rubato-block-handle="threads">
                Threads
              </button>
            </li>
          </ul>
          {overlay}
        </>
      );
    }
    await using screen = await render(<Harness />, { router: false });
    const handle = screen.container.querySelector<HTMLElement>(
      '[data-rubato-block-handle="recent"]',
    )!;
    const rect = handle.getBoundingClientRect();

    dispatchPointer(handle, "pointerdown", { clientX: rect.left + 5, clientY: rect.top + 5 });
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        clientX: rect.left + 5,
        clientY: rect.top + 30,
        pointerId: 1,
        buttons: 1,
      }),
    );
    await vi.waitFor(() => {
      expect(document.body.style.userSelect).toBe("none");
    });

    window.dispatchEvent(new Event("blur"));
    await vi.waitFor(() => {
      expect(document.body.style.userSelect).not.toBe("none");
    });
  });
});
