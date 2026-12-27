import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { RubatoBrowserMirrorOverlay } from "../RubatoBrowserMirrorPanel";
import { openBrowserMirrorOverlay } from "~/state/rubatoBrowserMirror";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("~/state/rubatoHttp", () => ({ postRubato: request }));
const environmentId = EnvironmentId.make("mirror");
function mirror(threadId: string) {
  return <RubatoBrowserMirrorOverlay threadId={threadId} environmentId={environmentId} />;
}
function serve(owner: string, id = owner) {
  request.mockReset().mockImplementation(async (_env, _route, action) => action === "status"
    ? { ok: true, activeSession: { threadId: owner, id, status: "running", backend: "ego" } }
    : { ok: true, base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", mimeType: "image/png", title: id });
}

it("never opens or fetches another thread's frame and keeps dismissal specific to the run", async () => {
  serve("A", "job-1");
  await using other = await render(mirror("B"));
  expect(other.container.querySelector(".fixed")).toBeNull();
  expect(request.mock.calls.map(args => args[2])).toEqual(["status"]);
  {
    await using owner = await render(mirror("A"));
    await expect.poll(() => owner.container.querySelector("img")?.alt).toBe("job-1");
    expect(request.mock.calls.filter(args => args[2] === "frame").every(args =>
      args[3].threadId === "A" && args[3].sessionId === "job-1")).toBe(true);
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
  await expect.poll(() => next.container.querySelector("img")?.alt).toBe("job-2");
  request.mockResolvedValue({ ok: true, activeSession: null });
  await expect.poll(() => next.container.querySelector(".fixed"), { timeout: 3500 }).toBeNull();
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
