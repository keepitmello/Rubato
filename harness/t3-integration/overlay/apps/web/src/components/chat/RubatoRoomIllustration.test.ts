// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { segnoStageLayout, useRoomIllustration } from "./RubatoSegnoSpace";

it("starts on, remembers off across room visits, and can be restored", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  let root = createRoot(host);
  function Control() {
    const [visible, toggle] = useRoomIllustration();
    const layout = segnoStageLayout({
      right: 1920, height: 1080, columnLeft: 150, aspect: visible ? 804 / 1100 : 0,
    });
    return createElement("button", { onClick: toggle }, `${layout.showArt}/${layout.chatRoom ?? "no cap"}`);
  }
  const render = () => act(async () => root.render(createElement(Control)));
  const toggle = () => act(async () => host.querySelector("button")!.click());
  try {
    await render();
    expect(host.textContent).toMatch(/^true\/\d+$/);
    await toggle();
    expect(host.textContent).toBe("false/no cap");
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    expect(host.textContent).toBe("false/no cap");
    await toggle();
    expect(host.textContent).toMatch(/^true\/\d+$/);
  } finally {
    await act(async () => root.unmount());
    window.localStorage.clear();
    vi.unstubAllGlobals();
  }
});
