// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { resolveCompanionRoomLayout } from "./rubatoCompanionRoomLayout";
import { useRoomIllustration } from "./RubatoSegnoSpace";

it("starts on, remembers off across room visits, and can be restored", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  let root = createRoot(host);
  function Control() {
    const [visible, toggle] = useRoomIllustration();
    const layout = resolveCompanionRoomLayout({
      rootWidth: 1920,
      rootHeight: 1080,
      artAspect: visible ? 804 / 1100 : 0,
      panelPreferredOpen: false,
      panelOverlayOpen: false,
    });
    return createElement("button", { onClick: toggle }, `${layout.showArt}/${layout.artWidth}`);
  }
  const render = () => act(async () => root.render(createElement(Control)));
  const toggle = () => act(async () => host.querySelector("button")!.click());
  try {
    await render();
    expect(host.textContent).toMatch(/^true\/[1-9]\d*$/);
    await toggle();
    expect(host.textContent).toBe("false/0");
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    expect(host.textContent).toBe("false/0");
    await toggle();
    expect(host.textContent).toMatch(/^true\/[1-9]\d*$/);
  } finally {
    await act(async () => root.unmount());
    window.localStorage.clear();
    vi.unstubAllGlobals();
  }
});
