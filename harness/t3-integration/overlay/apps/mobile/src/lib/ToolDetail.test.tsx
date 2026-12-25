// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ToolDetail } from "./ToolDetail";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => <button onClick={onPress}>{children}</button>,
}));
vi.mock("../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("../features/companions/copy", () => ({ phoneLocale: () => "ko-KR" }));
vi.mock("./useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));

it("opens the unmodified payload on demand and keeps ordinary output in the original renderer", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const text = ' { "toolSummary":"internal", "path":"a.txt" } ';
  act(() => root.render(<ToolDetail text={text}>fallback</ToolDetail>));
  expect(host.textContent).toBe("경로  a.txt원문 보기");
  act(() => host.querySelector("button")!.click());
  expect(host.textContent).toContain(`원문 접기${text}`);
  act(() => host.querySelector("button")!.click());
  expect(host.textContent).not.toContain("internal");
  act(() => root.render(<ToolDetail text="exit 1">fallback</ToolDetail>));
  expect(host.textContent).toBe("fallback");
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
