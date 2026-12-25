import { expect, it } from "vite-plus/test";
import type { ServerSettings } from "@t3tools/contracts";
import { agyAccounts } from "./rubatoAgyAccounts.ts";
import {
  AGY_CLI_ACCOUNT_LABEL,
  COMPANION_GEMINI_DEFAULT_MODEL,
  companionCreateBody,
  companionGeminiStart,
  companionModelAccounts,
  scheduledAgyModelSlug,
  signedOutCompanionAccounts,
} from "./rubatoCompanionModelChoice.ts";

const instanceId = "agy-account";
const medium = `${COMPANION_GEMINI_DEFAULT_MODEL}-medium`;
const neon = "gemini-4-neon";
const settings = {
  [instanceId]: { environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" }] },
} as unknown as ServerSettings["providerInstances"];
const provider = {
  instanceId, driver: "antigravity" as const, enabled: true, installed: true,
  status: "ready" as const, availability: "available" as const,
  models: [{ slug: neon, name: "Neon" }, { slug: medium, name: "Hydrogen Medium" }],
} as unknown as Parameters<typeof companionModelAccounts>[0][number];

it("prefers Hydrogen Medium without changing the native default or an explicit model pick", () => {
  const accounts = companionModelAccounts([provider], settings);
  expect(companionGeminiStart(accounts)).toEqual({ instanceId, model: medium });
  expect(companionCreateBody(null)).toEqual({});
  expect(companionCreateBody({ instanceId, model: neon })).toEqual({ modelSelection: { instanceId, model: neon } });
  const withClaude = companionModelAccounts([{
    ...provider,
    models: [
      ...provider.models,
      { slug: "claude-opus-5-5", name: "Opus 5.5 (Antigravity)" },
      { slug: "claude-sonnet-5-5", name: "Sonnet 5.5 (Antigravity)" },
      { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
    ],
  }], settings);
  expect(withClaude[0]?.models.map((m) => m.slug)).toEqual([neon, medium, "claude-opus-5-5", "claude-sonnet-5-5"]);
});

it("does not opt into a disabled account or fall back to a different model", () => {
  expect(companionModelAccounts([{ ...provider, enabled: false }], settings)).toEqual([]);
  expect(companionModelAccounts([provider], undefined)).toEqual([]);
  const accounts = companionModelAccounts([{ ...provider, models: [provider.models[0]!] }], settings);
  expect(companionGeminiStart(accounts)).toEqual({ instanceId, model: null });
});

it("hides a signed-out isolated login even with cached models and a warning snapshot", () => {
  const id = "agy-rubato-lead-main";
  const instance = { driver: "antigravity", environment: [
    { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
    { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
  ] };
  const instances = { [id]: instance } as unknown as ServerSettings["providerInstances"];
  const snapshot = { ...provider, instanceId: id as never, status: "warning" as const, auth: { status: "unauthenticated" } };
  expect(agyAccounts([[id, instance]], new Map([[id, snapshot]]))[0]?.state).toBe("signin");
  expect(companionModelAccounts([snapshot], instances)).toEqual([]);
  expect(signedOutCompanionAccounts([snapshot], instances)).toEqual(new Set([id, "main"]));
  expect(companionModelAccounts([{ ...snapshot, auth: { status: "authenticated" } }], instances)).toHaveLength(1);
});

it("offers the agy CLI login once however many system prompts run on it, and each separate login on its own", () => {
  const agent = (value: string) => ({ name: "RUBATO_LOCAL_AGY_AGENT", value });
  const instances = {
    "agy-rubato-lead": { displayName: "Antigravity", environment: [agent("rubato-lead")] },
    "agy-helena": { displayName: "헬레나", environment: [agent("헬레나")] },
    "agy-rubato-lead-sub": {
      displayName: "Antigravity [sub]",
      environment: [agent("rubato-lead"), { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" }],
    },
    "agy-helena-sub": {
      displayName: "헬레나",
      environment: [
        agent("헬레나"),
        { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
        { name: "RUBATO_LOCAL_AGY_LOGIN", value: "agy-rubato-lead-sub" },
      ],
    },
  } as unknown as ServerSettings["providerInstances"];
  const accounts = companionModelAccounts(
    [
      { ...provider, instanceId: "agy-helena" as never, displayName: "헬레나" },
      { ...provider, instanceId: "agy-rubato-lead" as never, displayName: "Antigravity" },
      { ...provider, instanceId: "agy-helena-sub" as never, displayName: "헬레나" },
      { ...provider, instanceId: "agy-rubato-lead-sub" as never, displayName: "Antigravity [sub]" },
    ],
    instances,
  );
  expect(accounts.map((account) => [account.instanceId, account.label])).toEqual([
    ["agy-helena", AGY_CLI_ACCOUNT_LABEL],
    ["agy-rubato-lead-sub", "Antigravity [sub]"],
  ]);
});

it("builds scheduled Antigravity slugs matching engine validation for CLI and isolated profiles", () => {
  const instances = {
    "agy-cli": { environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "lead" }] },
    "agy-profile": {
      environment: [
        { name: "RUBATO_LOCAL_AGY_AGENT", value: "lead" },
        { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
      ],
    },
    "agy.1:work_a": { environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "lead" }] },
  } as unknown as ServerSettings["providerInstances"];

  expect(scheduledAgyModelSlug("agy-cli" as never, "gemini-4-neon", instances)).toBe(
    "rubato-agy-cli/agy-cli/gemini-4-neon",
  );
  expect(scheduledAgyModelSlug("agy-cli" as never, "gemini-4-hydrogen-medium", instances)).toBe(
    "rubato-agy-cli/agy-cli/gemini-4-hydrogen-medium",
  );
  expect(scheduledAgyModelSlug("agy-cli" as never, "gemini-10-flash", instances)).toBe(
    "rubato-agy-cli/agy-cli/gemini-10-flash",
  );
  expect(scheduledAgyModelSlug("agy-profile" as never, "gemini-helium", instances)).toBe(
    "rubato-agy-profile/agy-profile/gemini-helium",
  );
  expect(scheduledAgyModelSlug("agy-profile" as never, "gemini-helium-high", instances)).toBe(
    "rubato-agy-profile/agy-profile/gemini-helium-high",
  );
  expect(scheduledAgyModelSlug("agy-cli" as never, "claude-opus-5-5", instances)).toBe(
    "rubato-agy-cli/agy-cli/claude-opus-5-5",
  );
  expect(scheduledAgyModelSlug("agy-cli" as never, "claude-opus-5-5-low", instances)).toBe(
    "rubato-agy-cli/agy-cli/claude-opus-5-5-low",
  );
  expect(scheduledAgyModelSlug("agy-cli" as never, "claude-opus-5-5-medium", instances)).toBe(
    "rubato-agy-cli/agy-cli/claude-opus-5-5-medium",
  );
  expect(scheduledAgyModelSlug("agy-profile" as never, "claude-sonnet-5-5-high", instances)).toBe(
    "rubato-agy-profile/agy-profile/claude-sonnet-5-5-high",
  );
  expect(scheduledAgyModelSlug("agy.1:work_a" as never, "gemini-4-neon", instances)).toBe(
    "rubato-agy-cli/agy.1:work_a/gemini-4-neon",
  );

  // Reject uppercase, unsupported Claude effort, trailing characters, invalid instance IDs, and legacy models.
  for (const [id, model] of [
    ["agy-cli", "Gemini-4-Neon"],
    ["agy-cli", "CLAUDE-OPUS-5-5"],
    ["agy-cli", "claude-opus-5-5-minimal"],
    ["agy-cli", "claude-opus-5-5-xhigh"],
    ["agy-cli", "claude-sonnet-5-5-max"],
    ["agy-cli", "gemini-4-neon/extra"],
    ["agy-cli", "gemini-4-neon\n"],
    ["bad id", "gemini-4-neon"],
    ["a/b", "gemini-4-neon"],
    ["", "gemini-4-neon"],
    ["agy-cli", "gemini-3-pro"],
    ["agy-cli", "claude-opus-4-6"],
  ] as const) {
    expect(scheduledAgyModelSlug(id as never, model, instances), `${id}/${model}`).toBeNull();
  }
});
