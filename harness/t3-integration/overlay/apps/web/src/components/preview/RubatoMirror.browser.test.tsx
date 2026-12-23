import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { RubatoBrowserMirrorOverlay } from "../RubatoBrowserMirrorPanel";
import { openBrowserMirrorOverlay, closeBrowserMirrorOverlay } from "~/state/rubatoBrowserMirror";

vi.mock(import("~/state/rubatoBrowserMirror"), async (original) => ({
  ...(await original()),
  postBrowserMirror: vi.fn().mockResolvedValue({}),
}));

it("keeps the browser mirror in reach after expand, minimize, restore and viewport changes", async () => {
  await page.viewport(1200, 800);
  openBrowserMirrorOverlay();
  using _close = { [Symbol.dispose]: closeBrowserMirrorOverlay };
  await using app = await render(<RubatoBrowserMirrorOverlay enabled={false} environmentId={EnvironmentId.make("mirror")} />);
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
  openBrowserMirrorOverlay();
  using _close = { [Symbol.dispose]: closeBrowserMirrorOverlay };
  await using app = await render(<RubatoBrowserMirrorOverlay enabled={false} environmentId={EnvironmentId.make("mirror")} />);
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
