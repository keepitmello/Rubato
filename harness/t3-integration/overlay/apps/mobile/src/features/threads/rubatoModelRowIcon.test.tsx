import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveRubatoGlyph } from "../../components/rubatoModelGlyph";
import type { ModelOption } from "../../lib/modelOptions";

const captured = vi.hoisted(() => ({
  providerIcons: [] as Array<{ provider: unknown; model: unknown }>,
  instanceIcons: [] as Array<{ provider: unknown; model: unknown; displayName: unknown }>,
}));

vi.mock("gt-react-native", () => ({
  useGT: () => (strings: TemplateStringsArray) => strings.join(""),
}));
vi.mock("react-native", () => ({
  Pressable: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: () => null,
}));
vi.mock("../../components/ProviderIcon", () => ({
  ProviderIcon: (props: { provider?: unknown; model?: unknown }) => {
    captured.providerIcons.push({ provider: props.provider, model: props.model });
    return null;
  },
  ProviderInstanceIcon: (props: { provider?: unknown; model?: unknown; displayName?: unknown }) => {
    captured.instanceIcons.push({
      provider: props.provider,
      model: props.model,
      displayName: props.displayName,
    });
    return null;
  },
}));

import { ModelRowContent } from "./ThreadSettingsRows.shared";

function makeOption(overrides: {
  readonly driver: string;
  readonly model: string;
  readonly providerBadge?: ModelOption["providerBadge"];
}): ModelOption {
  return {
    key: `${overrides.driver}:${overrides.model}`,
    slug: overrides.model,
    label: overrides.model,
    subtitle: "Rubato",
    providerKey: overrides.driver,
    providerLabel: "Rubato",
    providerDriver: overrides.driver,
    providerBadge: overrides.providerBadge,
    isDefault: false,
    isLegacy: false,
    capabilities: null,
    selection: {
      instanceId: overrides.driver as ModelOption["selection"]["instanceId"],
      model: overrides.model,
    },
  };
}

function renderRow(option: ModelOption, showProvider = true) {
  renderToStaticMarkup(
    <ModelRowContent
      option={option}
      selected={false}
      onPress={() => {}}
      isFavorite
      favoritesLoaded
      onToggleFavorite={() => {}}
      showProvider={showProvider}
      subtitleNumberOfLines={1}
    />,
  );
}

describe("ModelRowContent favorite model icons", () => {
  beforeEach(() => {
    captured.providerIcons.length = 0;
    captured.instanceIcons.length = 0;
  });

  it("passes the model slug to ProviderIcon so Rubato favorites resolve their vendor mark", () => {
    const cases = [
      { model: "anthropic/claude-opus-5-5", expected: { kind: "driver", driver: "claudeAgent" } },
      { model: "openai-codex/gpt-6-astra", expected: { kind: "driver", driver: "codex" } },
      {
        model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast",
        expected: { kind: "mark", mark: "deepseek" },
      },
    ] as const;

    for (const entry of cases) {
      renderRow(makeOption({ driver: "rubato-pi", model: entry.model }));
    }

    expect(captured.providerIcons).toEqual(
      cases.map((entry) => ({ provider: "rubato-pi", model: entry.model })),
    );
    for (let i = 0; i < cases.length; i += 1) {
      const icon = captured.providerIcons[i]!;
      expect(resolveRubatoGlyph(icon.provider as string, icon.model as string)).toEqual(
        cases[i]!.expected,
      );
    }
  });

  it("passes the model slug to ProviderInstanceIcon for badged multi-account favorites", () => {
    renderRow(
      makeOption({
        driver: "antigravity",
        model: "gemini-4-neon",
        providerBadge: { displayName: "main", initials: "M", showBadge: true },
      }),
    );

    expect(captured.instanceIcons).toEqual([
      { provider: "antigravity", model: "gemini-4-neon", displayName: "main" },
    ]);
    expect(
      resolveRubatoGlyph(
        captured.instanceIcons[0]!.provider as string,
        captured.instanceIcons[0]!.model as string,
      ),
    ).toEqual({ kind: "mark", mark: "gemini" });
  });

  it("renders vendor marks for Rubato models even inside the Rubato provider section", () => {
    renderRow(makeOption({ driver: "rubato-pi", model: "anthropic/claude-opus-5-5" }), false);
    renderRow(makeOption({ driver: "rubato-pi", model: "openai-codex/gpt-6-astra" }), false);

    expect(captured.providerIcons).toEqual([
      { provider: "rubato-pi", model: "anthropic/claude-opus-5-5" },
      { provider: "rubato-pi", model: "openai-codex/gpt-6-astra" },
    ]);
    expect(captured.instanceIcons).toEqual([]);
  });

  it("keeps single-vendor provider rows without a redundant row icon when showProvider is false", () => {
    renderRow(makeOption({ driver: "claudeAgent", model: "claude-opus-5-5" }), false);

    expect(captured.providerIcons).toEqual([]);
    expect(captured.instanceIcons).toEqual([]);
  });
});
