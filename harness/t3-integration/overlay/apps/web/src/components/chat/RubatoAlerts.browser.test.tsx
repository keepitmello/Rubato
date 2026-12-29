import { BUILT_IN_THEMES, rubatoAlertPalette, type RubatoAlertKind } from "@t3tools/shared/themePalettes";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "../../index.css";
import { applyThemePalette } from "../../themePalette";
import ChatMarkdown from "../ChatMarkdown";
import "./RubatoSegnoChat.css";

const sample = `> [!NOTE]
> The backup runs overnight.

> [!TIP]
> Save this view for next time.

> [!IMPORTANT]
> Which branch should we keep?

> [!WARNING]
> The preview link expires today.

> [!CAUTION]
> Deleting this folder removes all drafts.

★ Insight ───
Both views use the same file.
───`;

it("frames a centered label with two hairlines across thread and room surfaces", async () => {
  await page.viewport(960, 540);
  const root = document.documentElement;
  const wasDark = root.classList.contains("dark");
  const previous = root.dataset.themeId;
  await using screen = await render(
    <div className="bg-background text-foreground" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", padding: 24, minHeight: "100vh", gap: 32, alignItems: "start" }}>
      <div>
        <ChatMarkdown cwd={undefined} text={sample} renderInsights />
        <div className="bg-message" style={{ marginTop: 24, padding: 12 }}>
          <ChatMarkdown cwd={undefined} text={"> [!NOTE]\n> Back up the original first."} className="user-message-markdown" />
        </div>
      </div>
      <div data-rubato-segno-room="">
        <div data-side="segno"><div data-rubato-segno-bubble="">
          <ChatMarkdown cwd={undefined} text={sample} renderInsights lineBreaks />
        </div></div>
        <div data-side="me" style={{ display: "flex", justifyContent: "end", marginTop: 12 }}>
          <div data-rubato-segno-bubble="">
            <ChatMarkdown cwd={undefined} text={"> [!IMPORTANT]\n> Keep the release branch."} className="text-inherit" lineBreaks parseRawHtml={false} />
          </div>
        </div>
      </div>
    </div>,
  );
  const blocks = screen.container.querySelectorAll<HTMLElement>("[data-markdown-alert]");
  expect(blocks).toHaveLength(14);
  const probe = document.createElement("span");
  screen.container.append(probe);
  const rgb = (color: string) => {
    probe.style.color = color;
    return getComputedStyle(probe).color;
  };
  try {
    for (const { id } of BUILT_IN_THEMES) {
      for (const appearance of ["light", "dark"] as const) {
        root.classList.toggle("dark", appearance === "dark");
        applyThemePalette(id, appearance);
        const palette = rubatoAlertPalette(id, appearance);
        for (const block of blocks) {
          const label = block.querySelector<HTMLElement>("[data-markdown-alert-label]")!;
          expect(label.textContent).toBeTruthy();
          expect(getComputedStyle(block).borderInlineStartWidth).toBe("0px");
          expect(getComputedStyle(block).paddingInlineStart).toBe("0px");
          expect(getComputedStyle(block.lastElementChild!).textAlign).toBe("center");
          for (const side of ["::before", "::after"]) {
            expect(getComputedStyle(label, side).backgroundImage).toContain("linear-gradient");
            expect(parseFloat(getComputedStyle(label, side).width), `${id} ${appearance} ${block.textContent} ${label.clientWidth}`).toBeGreaterThan(0);
          }
          const [ink, mark, userInk, userMark] = palette[block.dataset.markdownAlert as RubatoAlertKind];
          const user = block.closest(".user-message-markdown");
          const sent = block.closest('[data-side="me"]') && getComputedStyle(block.closest("[data-rubato-segno-bubble]")!).color;
          expect(getComputedStyle(label).color).toBe(sent ?? rgb(user ? userInk : ink));
          expect(getComputedStyle(label.querySelector("svg")!).color).toBe(sent ?? rgb(user ? userMark : mark));
        }
        if (import.meta.env.VITE_RUBATO_SCREENSHOTS && ["ocean", "manuscript", "nocturne"].includes(id)) {
          await page.viewport(id === "ocean" ? 768 : 960, 680);
          await page.screenshot({ path: `rb-alerts-${id}-${appearance}.png` });
        }
      }
    }
  } finally {
    probe.remove();
    root.classList.toggle("dark", wasDark);
    applyThemePalette(previous ?? "ocean", wasDark ? "dark" : "light");
  }
});

it("keeps long and structured alert bodies leading-aligned", async () => {
  const text = [`> [!TIP]\n> ${"Longer prose. ".repeat(12)}`, "> [!TIP]\n> First.\n>\n> Second.", "> [!NOTE]\n> - One\n> - Two", "> [!NOTE]\n> ```\n> code\n> ```"].join("\n\n");
  await using screen = await render(<ChatMarkdown cwd={undefined} text={text} />);
  const bodies = screen.container.querySelectorAll("[data-markdown-alert] > :not([data-markdown-alert-label])");
  expect(bodies.length).toBeGreaterThanOrEqual(5);
  for (const body of bodies) expect(getComputedStyle(body).textAlign).not.toBe("center");
});
