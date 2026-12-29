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
function serve(owner: string, id = owner, frame: Partial<BrowserMirrorFrame> = {}) {
  request.mockReset().mockImplementation(async (_env, _route, action) => action === "status"
    ? { ok: true, activeSession: { threadId: owner, id, status: "running", backend: "ego" } }
    : { ok: true, base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", mimeType: "image/png", title: id, ...frame });
}

it("never opens or fetches another thread's frame and stays closed until explicitly reopened", async () => {
  serve("A", "job-1");
  await using other = await render(mirror("B"));
  expect(other.container.querySelector(".fixed")).toBeNull();
  expect(request.mock.calls.map(args => args[2])).toEqual(["status"]);
  {
    await using owner = await render(mirror("A"));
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
  await page.viewport(1200, 800);
  serve("layout");
  await using app = await render(mirror("layout"));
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
});

it.each(["blur", "pointercancel"])("ends mirror resizing on %s", async (event) => {
  await page.viewport(1200, 800);
  serve(event);
  await using app = await render(mirror(event));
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
});

it.each([
  { width: 800, height: 400, inside: [100, 60], expected: [200, 40], padding: [100, 265] },
  { width: 400, height: 800, inside: [165, 140], expected: [100, 400], padding: [20, 140] },
] as const)("maps click and wheel to the painted $width × $height viewport, not its padding", async ({
  width, height, inside, expected, padding,
}) => {
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  serve("pointer", "pointer", { width, height, base64: canvas.toDataURL("image/png").slice("data:image/png;base64,".length) });
  await using app = await render(mirror("pointer"));
  await expect.poll(() => app.container.querySelector("img")?.naturalWidth).toBe(canvas.width);
  const image = app.container.querySelector("img")!;
  Object.assign(image.style, { width: "400px", height: "280px", maxWidth: "none", maxHeight: "none", flex: "none" });
  const rect = image.getBoundingClientRect();
  const inputCalls = () => request.mock.calls.filter(args => args[2] === "input").map(args => args[3]);
  const dispatch = ([x, y]: readonly [number, number]) => act(() => {
    const options = { bubbles: true, clientX: rect.left + x, clientY: rect.top + y };
    image.dispatchEvent(new MouseEvent("click", options));
    image.dispatchEvent(new WheelEvent("wheel", { ...options, deltaY: 32 }));
  });
  await dispatch(padding);
  expect(inputCalls()).toEqual([]);
  await dispatch(inside);
  expect(inputCalls()).toMatchObject([
    { action: "click", x: expected[0], y: expected[1] },
    { action: "scroll", x: expected[0], y: expected[1], deltaY: 32 },
  ]);
});

it("pauses status and frame requests while the tab is hidden and resumes the same mirror", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const change = (state: DocumentVisibilityState) => act(() => {
    visibility.mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  serve("visibility");
  try {
    await using app = await render(mirror("visibility"));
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
  }
});
