import { MessageId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import "~/rubatoSectionScale.css";
import { render } from "../../../test/render";
import { AppSidebarLayout } from "../AppSidebarLayout";
import { PreviewPanelShell } from "../preview/PreviewPanelShell";
import { TIMELINE_MINIMAP_TARGET_OFFSET } from "./MessagesTimeline.logic";
import { entries, type Entry, Thread } from "./rubatoTimelineTestHarness";

// Keep both real resize handles and the virtualized timeline. No server-backed thread list.
vi.mock("../Sidebar", () => ({ default: () => null }));

const history = entries(40);
const createdAt = new Date(2026, 1, 1, 0, history.length).toISOString();
function Workspace({ chunk }: { chunk: number }) {
  const [open, setOpen] = useState(true);
  const reply: Entry = {
    kind: "message",
    id: "reply",
    createdAt,
    message: {
      id: MessageId.make("streaming"),
      role: "assistant",
      text: "A longer answer with **markdown** that wraps as the columns change. ".repeat(chunk),
      createdAt,
      updatedAt: new Date(Date.parse(createdAt) + chunk).toISOString(),
      streaming: true,
      runId: null,
    },
  };
  return (
    <AppSidebarLayout>
      <main className="flex min-w-0 flex-1 flex-col">
        <button data-right-panel-toggle="" onClick={() => setOpen(!open)}>Toggle panel</button>
        <div className="flex h-80 min-w-0">
          <Thread rows={[...history, reply]} streaming />
          <PreviewPanelShell mode="inline" open={open} widthStorageKey="stream-test-width">
            Preview
          </PreviewPanelShell>
        </div>
      </main>
    </AppSidebarLayout>
  );
}

const frame = () => new Promise(requestAnimationFrame);

it("streams through resize, panel toggles, scroll and rail jumps without moving the reader", async () => {
  await page.viewport(1440, 860);
  for (const key of ["chat_thread_sidebar_open", "chat_thread_sidebar_width", "stream-test-width"]) {
    const previous = localStorage.getItem(key);
    localStorage.removeItem(key);
    onTestFinished(() => {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    });
  }
  let chunk = 1;
  await using screen = await render(<Workspace chunk={chunk} />);
  const find = (selector: string) => screen.container.querySelector<HTMLElement>(selector)!;
  const viewport = find(".messages-timeline-scroll");
  const left = find('[data-slot="sidebar-container"]');
  const panel = find('[data-preview-panel-mode="inline"]');
  const end = screen.getByRole("button", { name: "Scroll to end" });
  const gap = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
  const append = async () => {
    await screen.rerender(<Workspace chunk={++chunk} />);
    await frame();
    const bounds = viewport.getBoundingClientRect();
    expect(Math.abs(bounds.left - left.getBoundingClientRect().right)).toBeLessThan(2);
    expect(Math.abs(bounds.right - panel.getBoundingClientRect().left)).toBeLessThan(2);
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth + 1);
  };
  const drag = async (handle: HTMLElement, dx: number) => {
    const start = handle.getBoundingClientRect().left + 2;
    const pointer = (type: string, x: number) => handle.dispatchEvent(new PointerEvent(type, {
      pointerId: 1, pointerType: "mouse", clientX: start + x, clientY: 180,
      bubbles: true, cancelable: true, buttons: type === "pointerup" ? 0 : 1,
    }));
    pointer("pointerdown", 0);
    for (let i = 1; i <= 6; i++) {
      pointer("pointermove", dx * i / 6);
      await append();
    }
    pointer("pointerup", dx);
    await append();
    const width = viewport.clientWidth;
    pointer("pointermove", dx * 2);
    await append();
    expect(viewport.clientWidth).toBe(width);
    expect(document.body.style.cursor).not.toBe("col-resize");
  };
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
  const originalHeight = viewport.scrollHeight;
  const sidebarWidth = left.clientWidth;
  await drag(find('[data-slot="sidebar-rail"]'), 60);
  expect(left.clientWidth).toBe(sidebarWidth + 60);
  const panelWidth = panel.clientWidth;
  await drag(panel.querySelector('[role="separator"]')!, -72);
  expect(panel.clientWidth).toBe(panelWidth + 72);
  await vi.waitFor(() => expect(gap()).toBeLessThan(3), { timeout: 2400 });
  expect(viewport.scrollHeight).toBeGreaterThan(originalHeight);

  viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
  viewport.scrollBy(0, -400);
  await expect.element(end).toBeVisible();
  const reading = viewport.scrollTop;
  for (let i = 0; i < 6; i++) {
    await append();
    expect(Math.abs(viewport.scrollTop - reading)).toBeLessThan(3);
  }
  const toggle = screen.getByRole("button", { name: "Toggle panel" });
  for (const index of [5, 12]) {
    find(`[data-rail-index="${index}"]`).click();
    await append();
    const top = () => find(`[data-timeline-row-id="row-${index}"]`).getBoundingClientRect().top;
    // scrollToIndex is animated. Sample the landed row, not an intermediate frame.
    await vi.waitFor(async () => {
      await append();
      const offset = top() - viewport.getBoundingClientRect().top;
      expect(Math.abs(offset - TIMELINE_MINIMAP_TARGET_OFFSET)).toBeLessThan(1);
    }, { timeout: 2400 });
    const before = top();
    await toggle.click();
    for (let i = 0; i < 8; i++) {
      await append();
      expect(Math.abs(top() - before)).toBeLessThan(3);
    }
    await vi.waitFor(() => expect(panel.clientWidth).toBe(index === 5 ? 0 : panelWidth + 72));
  }
  await end.click();
  await vi.waitFor(() => expect(gap()).toBeLessThan(3), { timeout: 2400 });
  await append();
  await vi.waitFor(() => expect(gap()).toBeLessThan(3), { timeout: 2400 });
  expect(find('[data-timeline-row-id="reply"]').textContent).toContain("longer answer");
}, 15_000);
