import { ProviderInstanceId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { companionTargetModel } from "./RubatoCompanionModel.ts";

it("only appends effort for unified or registered Antigravity routes", () => {
  const selection = {
    instanceId: ProviderInstanceId.make("other"),
    model: "anthropic/claude-opus-5-5",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  expect(companionTargetModel(selection, "claudeAgent")).toBe(selection.model);
  expect(companionTargetModel(selection, undefined)).toBe(selection.model);
  const unified = { ...selection, instanceId: ProviderInstanceId.make("rubato"), model: "agy/main/gemini-4-neon" };
  expect(companionTargetModel(unified, "rubato-pi")).toBe(`${unified.model}-high`);
  const legacy = { ...selection, model: "gemini-4-neon", options: [{ id: "thought_level", value: "low" }] };
  expect(companionTargetModel(legacy, "antigravity")).toBe(`${legacy.model}-low`);
  expect(companionTargetModel({ ...legacy, model: `${legacy.model}-high` }, "antigravity")).toBe(`${legacy.model}-high`);
});
