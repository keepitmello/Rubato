import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { cacheConfirmation, prepareDraft, type SendContext } from "./rubatoComposerSend";
import { confirmRubatoColdCacheSend } from "./RubatoColdCacheConfirm";
import { prepareRubatoSessionPrompt } from "./RubatoSessionPrompt";

vi.mock("./RubatoColdCacheConfirm", () => ({ confirmRubatoColdCacheSend: vi.fn() }));
vi.mock("./RubatoSessionPrompt", () => ({ prepareRubatoSessionPrompt: vi.fn() }));
vi.mock("./RubatoStepRewind", () => ({ landRubatoStepRewind: vi.fn() }));
vi.mock("~/state/rubatoCompanion", () => ({ isCompanionThread: vi.fn() }));

const cold: SendContext = {
  routeThreadKey: "test:thread",
  phase: "ready",
  isServerThread: true,
  rubatoCache: {
    state: "cold",
    warming: { mode: "off", enabled: false, active: false },
  },
};

it("only prompts a single-model resume, never a detached cold send", async () => {
  const here = () => true;
  expect(cacheConfirmation({ ...cold, isServerThread: false }, undefined, false, here)).toBeNull();
  expect(cacheConfirmation({ ...cold, phase: "running" }, undefined, false, here)).toBeNull();
  expect(cacheConfirmation({ ...cold, rubatoCache: null }, undefined, false, here)).toBeNull();
  expect(cacheConfirmation(cold, 42, false, here)).toBeNull();
  expect(cacheConfirmation(cold, undefined, true, here)).toBeNull();
  await expect(cacheConfirmation(cold, undefined, false, () => false)).resolves.toBe(false);
  expect(confirmRubatoColdCacheSend).not.toHaveBeenCalled();
  vi.mocked(confirmRubatoColdCacheSend).mockResolvedValueOnce(true);
  await expect(cacheConfirmation(cold, undefined, false, here)).resolves.toBe(true);
  expect(confirmRubatoColdCacheSend).toHaveBeenCalledWith({
    threadKey: cold.routeThreadKey,
    cache: cold.rubatoCache,
    contextWindow: null,
  });
});

it("routes a rejected prompt handoff into draft recovery and clears failure on retry", async () => {
  const draft = {
    environmentId: EnvironmentId.make("local"),
    draftKey: "draft",
    threadId: "thread",
    instanceId: "instance",
  };
  vi.mocked(prepareRubatoSessionPrompt)
    .mockRejectedValueOnce(new Error("prompt unavailable"))
    .mockResolvedValueOnce(undefined);
  expect((await prepareDraft(draft))?._tag).toBe("Failure");
  expect(prepareRubatoSessionPrompt).toHaveBeenCalledWith(draft);
  expect(await prepareDraft(draft)).toBeNull();
});
