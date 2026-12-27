import type { ModelSelection, ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { deriveEffectiveComposerModelState } from "../../composerDraftStore";
import { getComposerProviderState } from "./composerProviderState";
import { withEngineRouteModel } from "./rubatoEngineRouteModel";

const capabilities = (optionDescriptors: unknown[]) => ({ optionDescriptors }) as never;
const rubato = {
  instanceId: "rubato", driver: "rubato-pi", displayName: "Rubato", enabled: true, installed: true, status: "ready",
  models: [
    { slug: "anthropic/claude-opus-5-5", name: "Opus 5.5", isCustom: false, isDefault: true,
      capabilities: capabilities([{ id: "reasoningEffort", label: "Reasoning", type: "select",
        options: [{ id: "medium", label: "Medium" }, { id: "high", label: "High", isDefault: true }], currentValue: "high" }]) },
  ],
} as unknown as ServerProvider;
const sub = {
  instanceId: "agy-rubato-lead-sub", driver: "antigravity", displayName: "Antigravity [sub]", enabled: true, installed: true,
  status: "ready",
  models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false,
    capabilities: capabilities([{ id: "thought_level", label: "Thinking", type: "select", role: "reasoning",
      options: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "high", label: "High" }] }]) }],
} as unknown as ServerProvider;
const providers = [rubato, sub];
const routed: ModelSelection = { instanceId: "rubato" as never, model: "agy/sub/gemini-4-neon",
  options: [{ id: "thought_level", value: "medium" }] };

describe("a Rubato thread on an engine-hosted Antigravity route (rubatoEngineRouteModel.ts)", () => {
  it.each([
    ["agy/main/gemini-4-neon", "Neon 4"],
    ["agy/default/gemini-4-neon", "Neon 4"],
    ["rubato-agy-cli/agy-rubato-lead/gemini-4-neon", "Neon 4"],
    ["agy/default/gemini-helium", "Helium 4"],
    ["agy/sub2/gemini-helium", "Helium 4 [sub2]"],
    ["agy/main/gemini-4-carbon-high", "Carbon 4"],
    ["agy/main/gemini-4-argon", "Argon 4"],
    ["agy/main/gemini-4-hydrogen", "Hydrogen 4"],
  ])("uses the picker name for a scheduled or companion-created %s even before discovery", (model, name) => {
    for (const list of [[rubato], providers]) {
      const shown = withEngineRouteModel(list, { ...routed, model });
      expect(shown[0]!.models.at(-1)).toMatchObject({ slug: model, name });
    }
  });

  it("uses the live account label without rewriting an older profile route", () => {
    const model = "rubato-agy-profile/agy-rubato-lead-sub/gemini-4-neon";
    const row = { ...sub.models[0]!, slug: "agy/agy-rubato-lead-sub/gemini-4-neon", name: "Neon 4 [회사]" };
    const shown = withEngineRouteModel([{ ...rubato, models: [row] }, sub], { ...routed, model });
    expect(shown[0]!.models.at(-1)).toMatchObject({ slug: model, name: row.name });
  });

  it("shows the route's model, account and effort instead of Rubato's default", () => {
    const resolve = (list: ReadonlyArray<ServerProvider>) => deriveEffectiveComposerModelState({
      draft: null, threadStarted: true, providers: [...list], selectedProvider: "rubato-pi" as never,
      selectedInstanceId: "rubato" as never, threadModelSelection: routed, projectModelSelection: null, settings: {} as never,
    }).selectedModel;
    // The reported fault: Rubato's catalog has no route, so the composer showed and sent its default.
    expect(resolve(providers)).toBe("anthropic/claude-opus-5-5");
    expect(resolve(withEngineRouteModel(providers, routed))).toBe("agy/sub/gemini-4-neon");
    const shown = withEngineRouteModel(providers, routed);
    const state = deriveEffectiveComposerModelState({
      draft: null, threadStarted: true, providers: [...shown], selectedProvider: "rubato-pi" as never,
      selectedInstanceId: "rubato" as never, threadModelSelection: routed, projectModelSelection: null, settings: {} as never,
    });
    expect(state.selectedModel).toBe("agy/sub/gemini-4-neon");
    const model = shown[0]!.models.find((item) => item.slug === state.selectedModel)!;
    expect(model.name).toBe("Neon 4 [sub]");
    const composer = getComposerProviderState({ provider: "rubato-pi" as never, model: state.selectedModel,
      models: shown[0]!.models, promptInjectionState: "none",
      modelOptions: state.modelOptions?.["rubato" as never] });
    // The send carries the thread's own selection, so the engine's route is not asked to change.
    expect(composer.modelOptionsForDispatch).toEqual([{ id: "thought_level", value: "medium" }]);
    // The route runs at one effort: that is the only one offered.
    const descriptor = model.capabilities?.optionDescriptors?.[0];
    expect(descriptor).toMatchObject({ id: "thought_level", currentValue: "medium", options: [{ id: "medium", label: "Medium" }] });
  });

  it("shows and sends whichever effort the route runs at, listed or not", () => {
    const listed = ((sub.models[0]!.capabilities as unknown as { optionDescriptors: Array<{ options: Array<{ id: string; label: string }> }> })
      .optionDescriptors[0]!.options);
    for (const { id, label } of [...listed, { id: "xhigh", label: "Xhigh" }, { id: "off", label: "Off" }]) {
      const selection: ModelSelection = { ...routed, options: [{ id: "thought_level", value: id }] };
      const shown = withEngineRouteModel(providers, selection);
      const model = shown[0]!.models.find((item) => item.slug === routed.model)!;
      expect(model.capabilities?.optionDescriptors).toMatchObject([{ currentValue: id, options: [{ id, label, isDefault: true }] }]);
      const state = deriveEffectiveComposerModelState({
        draft: null, threadStarted: true, providers: [...shown], selectedProvider: "rubato-pi" as never,
        selectedInstanceId: "rubato" as never, threadModelSelection: selection, projectModelSelection: null, settings: {} as never,
      });
      const composer = getComposerProviderState({ provider: "rubato-pi" as never, model: state.selectedModel,
        models: shown[0]!.models, promptInjectionState: "none", modelOptions: state.modelOptions?.["rubato" as never] });
      expect([state.selectedModel, composer.modelOptionsForDispatch]).toEqual([routed.model, [{ id: "thought_level", value: id }]]);
    }
  });

  it("names an instance-form route by its settings name and leaves every other thread's list as it was", () => {
    const instance = withEngineRouteModel(providers,
      { instanceId: "rubato" as never, model: "rubato-agy-profile/agy-rubato-lead-sub/gemini-4-neon" });
    expect(instance[0]!.models.at(-1)!.name).toBe("Neon 4 [sub]");
    expect(instance[0]!.models.at(-1)!.capabilities?.optionDescriptors).toEqual([]);
    expect(withEngineRouteModel(providers, { instanceId: "rubato" as never, model: "anthropic/claude-opus-5-5" })).toBe(providers);
    expect(withEngineRouteModel(providers, { instanceId: "agy-rubato-lead-sub" as never, model: "gemini-4-neon" })).toBe(providers);
    expect(withEngineRouteModel(providers, null)).toBe(providers);
    const claudeRouted = withEngineRouteModel(providers, {
      instanceId: "rubato" as never,
      model: "agy/sub/claude-opus-5-5",
      options: [{ id: "thought_level", value: "high" }],
    });
    expect(claudeRouted[0]!.models.at(-1)).toMatchObject({
      slug: "agy/sub/claude-opus-5-5",
      name: "Opus 5.5 (Antigravity) [sub]",
      subProvider: "Antigravity",
    });
    const claudeDefault = withEngineRouteModel(providers, {
      instanceId: "rubato" as never,
      model: "agy/default/claude-sonnet-5-5",
      options: [{ id: "thought_level", value: "medium" }],
    });
    expect(claudeDefault[0]!.models.at(-1)?.name).toBe("Sonnet 5.5 (Antigravity)");
  });

  it("preserves ordinary unified Pi-AGY catalog entries with full selectable reasoningEffort options", () => {
    const unifiedRubato = {
      ...rubato,
      models: [
        ...rubato.models,
        {
          slug: "agy/main/gemini-4-neon",
          name: "Neon 4",
          subProvider: "agy",
          isCustom: false,
          capabilities: capabilities([{
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium" },
              { id: "high", label: "High", isDefault: true },
            ],
            currentValue: "high",
          }]),
        },
      ],
    } as unknown as ServerProvider;
    const unifiedProviders = [unifiedRubato, sub];
    const ordinarySelection: ModelSelection = {
      instanceId: "rubato" as never,
      model: "agy/main/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "medium" }],
    };
    expect(withEngineRouteModel(unifiedProviders, ordinarySelection)).toBe(unifiedProviders);
  });
});
