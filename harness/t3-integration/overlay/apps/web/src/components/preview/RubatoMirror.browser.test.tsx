import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { RubatoBrowserMirrorOverlay } from "../RubatoBrowserMirrorPanel";
import { openBrowserMirrorOverlay, type BrowserMirrorFrame } from "~/state/rubatoBrowserMirror";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("~/state/rubatoHttp", () => ({ postRubato: request }));
const environmentId = EnvironmentId.make("mirror");
function mirror(threadId: string) {
  return <RubatoBrowserMirrorOverlay threadId={threadId} environmentId={environmentId} />;
}
const SAMPLE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
function serve(owner: string, id = owner, frame: Partial<BrowserMirrorFrame> = {}) {
  const session = { threadId: owner, id, status: "running", backend: "ego" };
  request.mockReset().mockImplementation(async (_env, _route, action) => action === "status"
    ? { ok: true, activeSession: session, activeSessions: [session] }
    : { ok: true, base64: SAMPLE_PNG, mimeType: "image/png", title: id, ...frame });
}

it("starts collapsed by default, never fetches another thread's frame, and stays closed until reopened", async () => {
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
  serve("A", "job-1");
  await using other = await render(mirror("B"));
  expect(other.container.querySelector(".fixed")).toBeNull();
  expect(request.mock.calls.map(args => args[2])).toEqual(["status"]);
  {
    await using owner = await render(mirror("A"));
    await expect.poll(() => owner.container.querySelector("[data-mirror-chip]")).not.toBeNull();
    // Collapsed chip must not fetch screenshot frames until expanded.
    expect(request.mock.calls.some(args => args[2] === "frame")).toBe(false);
    await page.elementLocator(owner.container.querySelector('[data-mirror-action="restore"]')!).click();
    await expect.poll(() => owner.container.querySelector("img")?.alt).toBe("job-1");
    expect(request.mock.calls.filter(args => args[2] === "frame").every(args =>
      args[3].threadId === "A" && args[3].sessionId === "job-1")).toBe(true);
    const header = owner.container.querySelector("[data-mirror-header]")!;
    expect(getComputedStyle(header).opacity).toBe("1");
    expect(header.getBoundingClientRect().height).toBeGreaterThan(0);
    await page.elementLocator(owner.container.querySelector('[data-mirror-action="close"]')!).click();
  }
  {
    await using again = await render(mirror("A"));
    expect(again.container.querySelector(".fixed")).toBeNull();
    await act(() => openBrowserMirrorOverlay(environmentId, "B"));
    expect(again.container.querySelector(".fixed")).toBeNull();
  }
  serve("A", "job-2");
  await using next = await render(mirror("A"));
  expect(next.container.querySelector(".fixed")).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(localStorage.getItem("rubato.browserMirrorPreferences.v1")).toContain('"closed"');
  await act(() => openBrowserMirrorOverlay(environmentId, "A"));
  await expect.poll(() => next.container.querySelector("img")?.alt).toBe("job-2");
  request.mockResolvedValue({ ok: true, activeSession: null });
  await expect.poll(() => next.container.querySelector(".fixed"), { timeout: 3500 }).toBeNull();
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
});

it("keeps the browser mirror in reach after expand, minimize, restore and viewport changes", async () => {
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
  await page.viewport(1200, 800);
  serve("layout");
  await using app = await render(mirror("layout"));
  await page.elementLocator(app.container.querySelector('[data-mirror-action="restore"]')!).click();
  await page.elementLocator(app.container.querySelector('[data-mirror-action="expand"]')!).click();
  await page.elementLocator(app.container.querySelector('[data-mirror-action="minimize"]')!).click();
  await page.elementLocator(app.container.querySelector('[data-mirror-action="restore"]')!).click();
  const card = app.container.querySelector(".fixed")!;
  let seed = 194;
  for (let i = 0; i < 8; i++) {
    seed = (seed * 16807) % 2147483647;
    await page.viewport(320 + seed % 710, 300 + seed % 433);
    const rect = card.getBoundingClientRect();
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
    expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
  }
  await page.elementLocator(app.container.querySelector('[data-mirror-action="close"]')!).click();
  expect(card.isConnected).toBe(false);
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
});

it.each(["blur", "pointercancel"])("ends mirror resizing on %s", async (event) => {
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
  await page.viewport(1200, 800);
  serve(event);
  await using app = await render(mirror(event));
  await page.elementLocator(app.container.querySelector('[data-mirror-action="restore"]')!).click();
  const grip = app.container.querySelector('[data-mirror-action="resize"]')!;
  const card = app.container.querySelector(".fixed")!;
  const send = (type: string, clientX: number) => act(() => {
    grip.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, clientY: 400 }));
  });
  await send("pointerdown", 600);
  await send("pointermove", 540);
  const width = card.getBoundingClientRect().width;
  expect(width).toBe(340);
  if (event === "blur") window.dispatchEvent(new Event("blur"));
  else await send(event, 540);
  await send("pointermove", 500);
  await send("pointerup", 500);
  expect(card.getBoundingClientRect().width).toBe(width);
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
});

it("is view-only: clicking or scrolling the preview never sends browser input", async () => {
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
  serve("view-only");
  await using app = await render(mirror("view-only"));
  await page.elementLocator(app.container.querySelector('[data-mirror-action="restore"]')!).click();
  await expect.poll(() => app.container.querySelector("img")?.alt).toBe("view-only");
  const image = app.container.querySelector("img")!;
  await act(() => {
    image.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 50, clientY: 50 }));
    image.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
  });
  expect(request.mock.calls.filter(args => args[2] === "input")).toEqual([]);
  expect(app.container.querySelector("[data-mirror-toast]")).toBeNull();
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
});

it("shows a dismissible notice when explicitly opened with no active browser worker", async () => {
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
  request.mockReset().mockResolvedValue({ ok: true, activeSession: null, activeSessions: [] });
  await using app = await render(mirror("idle-thread"));
  expect(app.container.querySelector("[data-mirror-empty-notice]")).toBeNull();
  await act(() => openBrowserMirrorOverlay(environmentId, "idle-thread"));
  await expect.poll(() => app.container.querySelector("[data-mirror-empty-notice]")).not.toBeNull();
  await page.elementLocator(app.container.querySelector('[data-mirror-action="dismiss-notice"]')!).click();
  expect(app.container.querySelector("[data-mirror-empty-notice]")).toBeNull();
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
});

it("switches between multiple concurrent browser workers in the same thread", async () => {
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
  const s1 = { threadId: "multi", id: "job-1", status: "running", backend: "aside" };
  const s2 = { threadId: "multi", id: "job-2", status: "running", backend: "ego" };
  request.mockReset().mockImplementation(async (_env, _route, action, body) => {
    if (action === "status") {
      const chosen = body?.selectedSessionId === "job-1" ? s1 : s2;
      return { ok: true, activeSession: chosen, activeSessions: [s1, s2] };
    }
    return { ok: true, base64: SAMPLE_PNG, mimeType: "image/png", title: body?.sessionId };
  });
  await using app = await render(mirror("multi"));
  await page.elementLocator(app.container.querySelector('[data-mirror-action="restore"]')!).click();
  await expect.poll(() => app.container.querySelector("img")?.alt).toBe("job-2");
  await page.elementLocator(app.container.querySelector('[data-mirror-action="prev-session"]')!).click();
  await expect.poll(() => app.container.querySelector("img")?.alt).toBe("job-1");
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
});

it("pauses status and frame requests while the tab is hidden and resumes the same mirror", async () => {
  localStorage.removeItem("rubato.browserMirrorPreferences.v1");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const change = (state: DocumentVisibilityState) => act(() => {
    visibility.mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  serve("visibility");
  try {
    await using app = await render(mirror("visibility"));
    await page.elementLocator(app.container.querySelector('[data-mirror-action="restore"]')!).click();
    await expect.poll(() => app.container.querySelector("img")?.alt).toBe("visibility");
    const card = app.container.querySelector(".fixed");
    await change("hidden");
    request.mockClear();
    await new Promise(resolve => setTimeout(resolve, 2_100));
    expect(request).not.toHaveBeenCalled();
    await change("visible");
    await expect.poll(() => request.mock.calls.map(args => args[2])).toEqual(expect.arrayContaining(["status", "frame"]));
    expect(app.container.querySelector(".fixed")).toBe(card);
  } finally {
    visibility.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    localStorage.removeItem("rubato.browserMirrorPreferences.v1");
  }
});
