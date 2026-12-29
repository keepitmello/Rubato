import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { RubatoSetupAssistant } from "./RubatoSetupAssistant";
import { RubatoWelcomeAgents } from "./RubatoWelcomeAgents";
import { ANTIGRAVITY_ACP_NAV_ID } from "../settings/rubatoProviderNames";

const env = EnvironmentId.make("local");
const state = vi.hoisted(() => ({
  providers: ["openai-codex/native", "agy/main/gemini"],
  threads: [] as { id: string; environmentId: string; archivedAt?: string }[],
  catalog: vi.fn(), send: vi.fn(), scratch: vi.fn(), scan: vi.fn(), complete: vi.fn(), navigate: vi.fn(),
}));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { serverEnvironment: { providersValueAtom: () => state.catalog() ?? Atom.make([{
    driver: "rubato-pi", enabled: true, instanceId: "rubato",
    models: state.providers.map(slug => ({ slug })),
  }]) } };
});
vi.mock("../../state/entities", () => ({ useVisibleThreadShells: () => state.threads }));
vi.mock("../../state/threads", () => ({ threadEnvironment: { startTurn: state.send } }));
vi.mock("../../state/projects", () => ({ projectEnvironment: { openScratch: state.scratch } }));
vi.mock("../../state/use-orchestration-command", () => ({ useOrchestrationCommand: (fn: unknown) => fn }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => async () => ({}) }));
vi.mock("../../state/rubatoAgentAllocation", () => ({ rubatoAgentAllocation: { status: async () => null } }));
vi.mock("../../state/rubatoOnboarding", () => ({
  rubatoOnboarding: { scan: state.scan, language: async () => undefined }, useRubatoOnboarding: () => ({ refresh: async () => null }),
}));
vi.mock("../../hooks/useSettings", () => ({ usePrimarySettings: () => ({
  defaultModelSelection: { instanceId: "rubato", model: state.providers[0] },
  defaultRuntimeMode: "approval-required",
}) }));
vi.mock("../../onboarding/firstRun", () => ({ completeOnboarding: state.complete }));
vi.mock("../../rubatoI18n", () => ({ subscribeUiLanguage: () => () => {}, uiLanguage: () => "ko" }));
vi.mock("../settings/RubatoPhoneConnectWizard", () => ({ RubatoPhoneConnectWizard: () => null }));
vi.mock("../settings/RubatoProvidersSettings", () => ({}));
vi.mock("../chat/rubatoModelIcons", () => ({ iconForProviderModel: () => null }));
vi.mock("../../state/session", () => ({}));
vi.mock("@tanstack/react-router", async importOriginal => ({
  ...await importOriginal<typeof import("@tanstack/react-router")>(),
  useRouter: () => ({ state: { location: { href: "/welcome" } }, navigate: state.navigate }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  state.threads = [];
  state.scratch.mockResolvedValue({ _tag: "Success", value: { id: "scratch" } });
  state.send.mockResolvedValue({ _tag: "Success" });
  state.scan.mockResolvedValue({ items: [], job: null });
});

function welcome(provider?: string) {
  const agents = {
    loading: false, ready: Boolean(provider), connected: false,
    agents: provider ? [{ name: provider, id: provider, state: "ready", provider: null }] : [],
    agy: { state: provider === ANTIGRAVITY_ACP_NAV_ID ? "ready" : "absent" },
  } as unknown as Parameters<typeof RubatoWelcomeAgents>[0]["agents"];
  return <RubatoWelcomeAgents environmentId={env} agents={agents} firstRun />;
}

for (const [provider, model] of [["openai-codex", state.providers[0]], [ANTIGRAVITY_ACP_NAV_ID, state.providers[1]]] as const) {
  it(`first ${provider} login sends one turn without a project and Settings reopens it`, async () => {
    await using screen = await render(welcome());
    expect(state.send).not.toHaveBeenCalled();
    await screen.rerender(welcome(provider));
    await vi.waitFor(() => expect(state.navigate).toHaveBeenCalledTimes(1));
    const { input } = state.send.mock.calls[0]![0];
    expect(input.bootstrap.createThread).toMatchObject({
      title: "Rubato 시작하기", projectId: "scratch", runtimeMode: "approval-required",
      modelSelection: { instanceId: "rubato", model },
    });
    expect(input.message.text).toMatch(/설정.*프로젝트.*가져오기 전에.*rubato-onboarding/);
    expect(input.titleSeed).toBeUndefined();
    expect(state.complete).toHaveBeenCalledOnce();
    state.threads.push({ id: input.threadId, environmentId: env });
    await screen.rerender(<RubatoSetupAssistant environmentId={env} connected={["agy"]}>manual</RubatoSetupAssistant>);
    screen.container.querySelector<HTMLButtonElement>('[data-onboarding-action="resume"]')!.click();
    expect(state.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ params: { environmentId: env, threadId: input.threadId } }));
    expect(state.send).toHaveBeenCalledOnce();
    expect(state.scratch).toHaveBeenCalledOnce();
    expect(state.scan).not.toHaveBeenCalled();
  });
}

it("waits for the new ACP catalog instead of starting on a stale native model", async () => {
  const registry = AtomRegistry.make();
  const engine = { driver: "rubato-pi", enabled: true, instanceId: "rubato" };
  const catalog = Atom.make([{ ...engine, models: [{ slug: state.providers[0]! }] }]);
  state.catalog.mockReturnValueOnce(catalog);
  const view = (id?: string) => <RegistryContext.Provider value={registry}>{welcome(id)}</RegistryContext.Provider>;
  await using screen = await render(view());
  await screen.rerender(view(ANTIGRAVITY_ACP_NAV_ID));
  await vi.waitFor(() => expect(state.catalog).toHaveBeenCalled());
  expect(state.scratch).not.toHaveBeenCalled();
  registry.set(catalog, [{ ...engine, models: [{ slug: state.providers[1]! }] }]);
  await vi.waitFor(() => expect(state.send).toHaveBeenCalledOnce());
  expect(state.send.mock.calls[0]![0].input.modelSelection.model).toBe(state.providers[1]);
  registry.dispose();
});

it("keeps both manual sections folded and does not mount or scan the picker until asked", async () => {
  await using screen = await render(
    <RubatoSetupAssistant environmentId={env} connected={["agy"]}><p>설정 상세</p></RubatoSetupAssistant>,
  );
  expect(screen.container.textContent).toContain("대화로 Rubato 설정하기");
  expect(screen.container.textContent).toContain("가져오기 전에 먼저 물어봅니다");
  expect(screen.container.querySelector('[data-onboarding-action="start"]')?.textContent).toContain("설정 대화 시작하기");
  expect(screen.container.textContent).not.toContain("설정 상세");
  expect(state.scan).not.toHaveBeenCalled();
  expect(state.send).not.toHaveBeenCalled();
  screen.container.querySelector<HTMLButtonElement>('[data-manual-section="setup"]')!.click();
  await expect.element(screen.getByText("설정 상세")).toBeVisible();
  expect(state.scan).not.toHaveBeenCalled();
  screen.container.querySelector<HTMLButtonElement>('[data-manual-section="import"]')!.click();
  await vi.waitFor(() => expect(screen.container.querySelector('[data-import-state="empty"]')).not.toBeNull());
  expect(state.scan).toHaveBeenCalledOnce();
});

it("does not auto-launch on a revisit, and retries a failed first turn without completing Welcome early", async () => {
  state.send.mockResolvedValueOnce({ _tag: "Failure" });
  await using screen = await render(welcome("openai-codex"));
  const start = screen.container.querySelector<HTMLButtonElement>('[data-onboarding-action="start"]')!;
  expect(state.send).not.toHaveBeenCalled();
  start.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(state.complete).not.toHaveBeenCalled();
  start.click();
  await vi.waitFor(() => expect(state.navigate).toHaveBeenCalledOnce());
  expect(state.send).toHaveBeenCalledTimes(2);
});
