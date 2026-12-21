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
  it("renders a headerless inline HTML preview with a caption and floating expand button", async () => {
    await using screen = await render(
      <RubatoHtmlPreview code="<div><h1>Hello Interactive</h1></div>" title="인터랙티브 샘플" isStreaming={false} />,
    );

    const caption = screen.container.querySelector("figcaption");
    expect(caption?.textContent).toBe("인터랙티브 샘플");
    const iframe = screen.container.querySelector("iframe")!;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.getAttribute("srcdoc")).toContain("Hello Interactive");

    // Only the floating expand button exists (no code toggle or top header bar)
    expect(screen.container.querySelectorAll("button")).toHaveLength(1);
    expect(screen.container.querySelector("button")?.getAttribute("aria-label")).toBe("크게 보기");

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
