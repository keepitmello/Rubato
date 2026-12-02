import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";
import { isRubatoHtmlPreviewFence, RubatoHtmlPreview } from "./RubatoHtmlPreview";

describe("isRubatoHtmlPreviewFence", () => {
  it("matches html fences with preview meta and html-preview fences only", () => {
    expect(isRubatoHtmlPreviewFence("html", 'preview title="대시보드"')).toBe(true);
    expect(isRubatoHtmlPreviewFence("html", "preview")).toBe(true);
    expect(isRubatoHtmlPreviewFence("html-preview", "")).toBe(true);
    expect(isRubatoHtmlPreviewFence("html", "")).toBe(false);
    expect(isRubatoHtmlPreviewFence("html", 'title="예제 코드"')).toBe(false);
    expect(isRubatoHtmlPreviewFence("svg", "preview")).toBe(false);
  });
});

describe("RubatoHtmlPreview", () => {
  it("renders inline HTML in an isolated sandboxed iframe, toggles code, and expands in a modal", async () => {
    await using screen = await render(
      <RubatoHtmlPreview code="<div><h1>Hello Interactive</h1></div>" title="인터랙티브 샘플" isStreaming={false}>
        <pre>{"<div><h1>Hello Interactive</h1></div>"}</pre>
      </RubatoHtmlPreview>,
    );

    await expect.element(screen.getByText("인터랙티브 샘플")).toBeVisible();
    const iframe = screen.container.querySelector("iframe")!;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.getAttribute("srcdoc")).toContain("Hello Interactive");

    // Toggle to code view
    await screen.getByRole("button", { name: "코드 보기" }).click();
    expect(screen.container.querySelector("iframe")).toBeNull();
    await expect.element(screen.getByText("<div><h1>Hello Interactive</h1></div>")).toBeVisible();

    // Toggle back to preview
    await screen.getByRole("button", { name: "미리보기" }).click();
    expect(screen.container.querySelector("iframe")).not.toBeNull();

    // Open expanded modal and close
    await screen.getByRole("button", { name: "크게 보기" }).click();
    const modal = document.querySelector("[data-rubato-html-preview-modal]");
    expect(modal).not.toBeNull();
    expect(modal!.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    (modal!.querySelector('button[aria-label="닫기"]') as HTMLButtonElement).click();
    await expect.poll(() => document.querySelector("[data-rubato-html-preview-modal]")).toBeNull();
  });

  it("shows a loading placeholder while streaming", async () => {
    await using screen = await render(
      <RubatoHtmlPreview code="<div>partial" title="로딩 중" isStreaming={true} />,
    );
    expect(screen.container.querySelector("iframe")).toBeNull();
    expect(screen.container.querySelector("[data-rubato-html-preview] .animate-pulse")).not.toBeNull();
  });
});
