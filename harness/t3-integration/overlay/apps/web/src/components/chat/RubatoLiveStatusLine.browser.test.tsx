import { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";
import { expect, it } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { RubatoLiveStatusLine } from "./RubatoLiveStatusLine";

it("holds one row through label transitions in every palette at narrow width", async () => {
  await using screen = await render(<RubatoLiveStatusLine />);
  const host = screen.container;
  host.style.width = "160px";
  const line = host.querySelector<HTMLElement>("[data-rubato-live-status]")!;
  const height = line.offsetHeight;
  expect(height).toBeGreaterThan(0);
  for (const theme of BUILT_IN_THEMES) {
    for (const colors of [theme.colors, theme.variants!.dark!]) {
      host.style.setProperty("--primary", colors.accent);
      host.style.setProperty("--foreground", colors.text);
      host.style.setProperty("--muted-foreground", colors.mutedForeground);
      host.style.backgroundColor = colors.canvas;
      host.style.color = colors.accent;
      await screen.rerender(
        <RubatoLiveStatusLine
          label={`${theme.label} ${"정산_12월.csv".repeat(8)} 읽는 중`}
          icon={<svg width="15" height="15" viewBox="-8 -8 16 16" />}
          accentIcon
        />,
      );
      const icon = line.querySelector<HTMLElement>("[data-live-icon]")!;
      expect(icon).not.toBeNull();
      expect(getComputedStyle(icon).color).toBe(getComputedStyle(host).color);
      expect(line.offsetHeight).toBe(height);
      expect(host.scrollWidth).toBe(host.clientWidth);
      expect(line.querySelector("[data-out]")).not.toBeNull();
      await screen.rerender(<RubatoLiveStatusLine />);
      expect(host.scrollWidth).toBe(host.clientWidth);
      expect(line.offsetHeight).toBe(height);
      expect(getComputedStyle(line.querySelector("i")!).backgroundColor).toBe(getComputedStyle(host).color);
    }
  }
});
