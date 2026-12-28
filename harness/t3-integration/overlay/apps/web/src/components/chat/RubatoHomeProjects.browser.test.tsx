import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { HomeProjectsLayout } from "./RubatoHomeProjects";

it("keeps late-mounted projects below the draft in both hero height modes", async () => {
  // Upstream ChatView puts the project row before the composer in DOM order.
  const draft = (height: number, show: boolean) => (
    <div
      data-chat-composer-overlay="true"
      style={{ height: "calc(100vh - 48px)" }}
      className="pointer-events-none flex flex-col before:basis-[max(0px,calc(50%-5rem))] *:shrink-0 [@media(max-height:34rem)]:before:basis-[max(0px,calc(100%-12rem))]"
    >
      {show && (
        <HomeProjectsLayout>
          <button className="pointer-events-auto block h-8 w-full">Projects</button>
          <div style={{ height: 107 }} />
        </HomeProjectsLayout>
      )}
      <div data-chat-composer-stack="true" className="pointer-events-auto relative z-10" style={{ height }} />
    </div>
  );
  await page.viewport(960, 540);
  await using screen = await render(draft(140, false));
  const overlay = screen.container.querySelector<HTMLElement>("[data-chat-composer-overlay]")!;
  for (const [height, stack] of [[540, 140], [540, 80], [410, 220], [545, 140], [900, 140]] as const) {
    await page.viewport(960, height);
    await screen.rerender(draft(stack, true));
    const tab = overlay.querySelector("button")!;
    const composer = overlay.querySelector("[data-chat-composer-stack]")!;
    expect(tab.getBoundingClientRect().top - composer.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(24);
    if (height === 540) expect(overlay.scrollHeight).toBe(overlay.clientHeight);
    tab.scrollIntoView({ block: "nearest" });
    const rect = tab.getBoundingClientRect();
    expect(document.elementFromPoint(rect.left + 20, rect.top + 12)).toBe(tab);
  }
  await screen.rerender(draft(140, false));
  expect(getComputedStyle(overlay).overflowY).toBe("visible");
});
