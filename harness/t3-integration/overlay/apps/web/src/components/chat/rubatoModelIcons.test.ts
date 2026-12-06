import type { ProviderDriverKind } from "@t3tools/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { iconForProviderModel, subProviderLabel } from "./rubatoModelIcons";

const rubato = "rubato-pi" as ProviderDriverKind;

describe("rubatoModelIcons", () => {
  it("names a model row's route by its company, not the id it was registered under", () => {
    expect(subProviderLabel("openai-codex")).toBe("OpenAI");
    expect(subProviderLabel("anthropic")).toBe("Anthropic");
    expect(subProviderLabel("agy")).toBe("Antigravity");
    expect(subProviderLabel("opengateway")).toBe("OpenGateway");
  });

  it("draws Grok with the xAI mark, not the Rubato fallback", () => {
    for (const slug of ["xai/_", "xai/grok-4.7"]) {
      const Icon = iconForProviderModel(rubato, { slug });
      expect(Icon).not.toBeNull();
      const markup = renderToStaticMarkup(createElement(Icon!));
      // The Rubato mark is an embedded PNG; the xAI mark is drawn as paths.
      expect(markup).toContain("<path");
      expect(markup).not.toContain("data:image/png");
    }
  });
});
