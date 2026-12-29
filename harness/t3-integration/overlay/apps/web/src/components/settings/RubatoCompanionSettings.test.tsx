// @vitest-environment jsdom
// Settings › Companion as the person uses it (intent companion-manage): the list always shows and
// makes a new companion, the cards read the companion's own words and open its room with a draft,
// the Telegram row shows only for a profile with Telegram, and Advanced still edits every piece.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({
  calls: [] as Array<{ action: string; body: Record<string, unknown> }>,
  navigate: vi.fn(async () => undefined),
  setPrompt: vi.fn(),
  companions: [] as Array<Record<string, unknown>>,
  created: false,
  confirm: vi.fn(async (_message: string) => true),
}));
vi.mock("../../confirmDialog", () => ({ requestConfirmDialog: (message: string) => fake.confirm(message) }));
vi.mock("../../state/environments", () => ({ usePrimaryEnvironmentId: () => "local" }));
vi.mock("../../state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/session")>();
  const Option = await import("effect/Option");
  const ready = Option.some({});
  return { ...actual, usePreparedConnection: () => ready };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.navigate }));
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  useGT: () => (text: string | TemplateStringsArray, ...rest: unknown[]) => {
    if (Array.isArray(text)) {
      return text.reduce((acc, part, idx) => acc + part + (idx < rest.length ? String(rest[idx]) : ""), "");
    }
    const values = (rest[0] as Record<string, unknown> | undefined) ?? {};
    return String(text).replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
  },
  useMessages: () => (text: string) => text,
  T: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./settingsLayout", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => <section><h2>{title}</h2>{children}</section>,
  SettingsRow: ({ id, title, status, control, children }: { id?: string; title: string; status?: ReactNode; control?: ReactNode; children?: ReactNode }) =>
    <div id={id}><span>{title}</span>{status}{control}{children}</div>,
}));
vi.mock("./RubatoCompanionPicture", () => ({ RubatoCompanionPicture: () => <div data-testid="picture" /> }));
vi.mock("./RubatoMemorySettings", () => ({
  DreamModelsEditor: ({ title, models, description }: { title: string; models: unknown[]; description: ReactNode }) => <div>{title}{models.length ? "Personal model" : description}</div>,
  useRubatoModels: () => [{ slug: "fixture/global", name: "Shared model" }, { slug: "fixture/local", name: "Personal model" }],
}));
vi.mock("../../state/rubatoMemory", () => ({
  rubatoMemory: { dreamCenter: async () => ({ targets: [{ kind: "companion", companionId: "segno", models: [{ model: "fixture/global" }] }] }) },
}));
vi.mock("../../composerDraftStore", () => ({ useComposerDraftStore: { getState: () => ({ setPrompt: fake.setPrompt }) } }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../../state/rubatoHttp", () => ({
  postRubato: async (_env: unknown, _route: string, action: string, body: Record<string, unknown>) => {
    fake.calls.push({ action, body });
    if (action === "companions") return { companions: fake.companions };
    if (action === "create") {
      fake.created = true;
      fake.companions = [...fake.companions, row("c-new", null, { sessionId: "s-new", onboarding: { items: [] }, madeInApp: true })];
      return { companion: { id: "c-new", sessionId: null } };
    }
    if (action === "delete") {
      fake.companions = fake.companions.filter((entry) => entry.id !== body.companionId);
      return { ok: true, id: body.companionId, removedHome: true };
    }
    if (action === "thread") return { threadId: `thread-${String(body.sessionId)}` };
    if (action === "summaries")
      return body.companionId === "segno"
        ? { who: { rows: [{ key: "line", text: "겉은 늑대, 속은 강아지" }] }, me: null, updatedAt: null }
        : { who: null, me: null, updatedAt: null };
    if (action === "pieces")
      return {
        pieces: ["soul", "user", "companion", "work", "tools"].map((id) => ({
          id,
          title: `Piece ${id}`,
          description: "",
          editable: id !== "tools",
          defaultText: id === "work" ? "" : `${id} text`,
          ...(id === "companion" ? {
            personalText: "override text",
            overridesDefault: true,
            defaultChanged: true,
            majorUpdate: true,
            baseText: "old default",
            pendingUpdates: [{ id: "comp-v2", kind: "major", version: "0.2.24", note: "Gardener Dream alignment" }],
          } : {}),
        })),
        reviewRequested: null,
      };
    if (action === "acknowledge-update") {
      return {
        pieces: ["soul", "user", "companion", "work", "tools"].map((id) => ({
          id,
          title: `Piece ${id}`,
          description: "",
          editable: id !== "tools",
          defaultText: id === "work" ? "" : `${id} text`,
          ...(id === "companion" ? { personalText: "override text", overridesDefault: true } : {}),
        })),
        acknowledged: { id: body.id, outcome: "acknowledged", resolvedIds: ["comp-v2"] },
      };
    }
    if (action === "telegram")
      return { telegram: { settings: { enabled: false, approvalRequired: true }, bot: { token: null }, pairing: { status: "unpaired" },
        handoff: {}, home: "/h", waiting: [], recent: [] } };
    if (action === "avatar") return { avatar: null };
    if (action === "save-settings") {
      const target = fake.companions.find((entry) => entry.id === body.companionId) ?? fake.companions[0];
      const patch = (body.patch ?? {}) as Record<string, unknown>;
      const prevSettings = (target?.settings ?? settings) as Record<string, unknown>;
      const nextSettings = {
        ...prevSettings,
        ...patch,
        ...(patch.prompts ? { prompts: { ...(prevSettings.prompts as Record<string, unknown> | undefined), ...(patch.prompts as Record<string, unknown>) } } : {}),
      };
      return { ...target, settings: nextSettings };
    }
    return {};
  },
}));

const settings = { enabled: true, heartbeat: { enabled: true },
  schedule: { sources: [] }, call: { effort: "conversation" } };
function row(id: string, title: string | null, extra: Record<string, unknown> = {}) {
  return { id, title, home: `/${id}`, sessionId: `s-${id}`, settings,
    profile: { callsUser: "하루", since: "2026-10-20" }, avatarVersion: null, onboarding: null, telegram: false, ...extra };
}

import { RubatoCompanionSettingsPanel } from "./RubatoCompanionSettings";

let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  fake.calls.length = 0;
  fake.navigate.mockClear();
  fake.setPrompt.mockClear();
});
afterEach(() => {
  dispose?.();
  vi.unstubAllGlobals();
});

async function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () => root.render(<RubatoCompanionSettingsPanel />));
  return host;
}
const button = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll("button")].find((each) => each.textContent?.trim() === text);

it("lists a single companion too, with its card in its own words and a way to change it by talking", async () => {
  fake.companions = [row("segno", "Segno")];
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelectorAll("[data-rubato-companion-item]")).toHaveLength(1));
  expect(host.querySelector("[data-rubato-companion-new]")?.textContent).toContain("New companion");
  await vi.waitFor(() => expect(host.textContent).toContain("겉은 늑대, 속은 강아지"));
  expect(host.querySelector("#rubato-companion-who h2")?.textContent).toBe("Who Segno is");
  expect(host.textContent).toContain("Calls you 하루");
  const profile = host.querySelector<HTMLElement>("[data-rubato-companion-profile]")!;
  expect(profile.textContent).toContain("Turn Segno on");
  expect(button(profile, "Talk")).toBeTruthy();
  expect(profile.nextElementSibling?.textContent).toContain("Conversation model");
  // Segno has no Telegram in its profile: no Telegram row, even while the product answers a status.
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-voice")).not.toBeNull());
  expect(host.querySelector("#rubato-companion-telegram")).toBeNull();
  expect(host.textContent).toContain("Keeping your schedule");
  expect(host.querySelector('[id^="rubato-companion-heartbeat"], #rubato-companion-greetings')).toBeNull();
  expect(host.textContent).not.toMatch(/heartbeat|random timing offset|night and morning greetings/i);
  const life = host.querySelector("#rubato-companion-life")!;
  expect(life.querySelectorAll('[role="switch"]')).toHaveLength(1);
  expect(life.querySelector('[aria-label="Reach out"]')?.getAttribute("aria-checked")).toBe("true");
  expect(life.querySelector('[role="combobox"]')).toBeNull();
  await act(async () => button(host.querySelector<HTMLElement>("#rubato-companion-who")!, "Change by talking")!.click());
  expect(fake.setPrompt).toHaveBeenCalledWith(expect.objectContaining({ threadId: "thread-s-segno" }), "About the card on who you are: ");
  expect(fake.navigate).toHaveBeenCalledWith({ to: "/$environmentId/$threadId", params: { environmentId: "local", threadId: "thread-s-segno" } });
  // The card it has not written yet offers to ask for it instead.
  await act(async () => button(host.querySelector<HTMLElement>("#rubato-companion-me")!, "Ask it to sum up")!.click());
  expect(fake.setPrompt).toHaveBeenLastCalledWith(expect.anything(), "Could you sum up what you know about me for your card?");
  expect(fake.calls.some((call) => call.action === "save-piece")).toBe(false);
});

it.each([false, true])("edits Dream selection with a companion override: %s", async (override) => {
  const dream = { models: override ? [{ model: "fixture/local" }] : [], docs: { cadence: "weekly", roots: [] } };
  fake.companions = [row("segno", "Segno", { settings: { ...settings, dream } })];
  const host = await mount();
  const text = () => host.querySelector("[data-rubato-companion-dream-models]")?.textContent;
  await vi.waitFor(() => expect(text()).toContain(override ? "Personal model" : "Shared model"));
  expect(text()).not.toContain("fixture/");
  expect(host.textContent).toContain("Dream models");
  expect(host.textContent).toContain("Every week");
  expect(host.querySelector("#rubato-companion-dream [role=combobox]")).toBeTruthy();
  await act(async () => button(host, "Open Memory (Dream)")!.click());
  expect(fake.navigate).toHaveBeenCalledWith({ to: "/memory", search: { view: "dream" } });
});

it("keeps every piece editable under Advanced, and Full text opens the card's piece there", async () => {
  fake.companions = [row("segno", "Segno")];
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-me")).not.toBeNull());
  expect(host.querySelector("#rubato-companion-piece-soul")).toBeNull();
  await act(async () => button(host.querySelector<HTMLElement>("#rubato-companion-me")!, "Full text")!.click());
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-piece-user textarea")).not.toBeNull());
  expect(host.querySelector("#rubato-companion-piece-soul")).not.toBeNull();
  expect(host.querySelector("#rubato-companion-piece-tools")).not.toBeNull();
  expect(host.querySelector<HTMLTextAreaElement>("#rubato-companion-piece-user textarea")?.value).toBe("user text");
});

it("shows Telegram only for a profile that has it, and switching never touches the other companion", async () => {
  fake.companions = [row("segno", "Segno"), row("roo", "Roo", { telegram: true })];
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelectorAll("[data-rubato-companion-item]")).toHaveLength(2));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-rubato-companion-item="roo"]')!.click());
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-companion-detail="roo"]')).not.toBeNull());
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-telegram")).not.toBeNull());
  expect(fake.calls.filter((call) => call.action === "save-settings")).toHaveLength(0);
});

it("makes a new companion from the list and opens its room once it is awake", async () => {
  fake.companions = [row("segno", "Segno")];
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelector("[data-rubato-companion-new]")).not.toBeNull());
  await act(async () => host.querySelector<HTMLButtonElement>("[data-rubato-companion-new]")!.click());
  await vi.waitFor(() => expect(host.querySelector("[data-rubato-builtin-create-submit]")).not.toBeNull());
  await act(async () => host.querySelector<HTMLButtonElement>("[data-rubato-builtin-create-submit]")!.click());
  await vi.waitFor(() => expect(fake.navigate).toHaveBeenCalledWith({ to: "/$environmentId/$threadId", params: { environmentId: "local", threadId: "thread-s-new" } }));
  expect(fake.calls.find((call) => call.action === "create")?.body).toEqual({});
  // Nameless until its onboarding names it: "New companion" with a "?" face, selected.
  const item = host.querySelector('[data-rubato-companion-item="c-new"]')!;
  expect(item.textContent).toContain("New companion");
  expect(item.querySelector("[data-rubato-companion-face]")?.textContent).toBe("?");
  expect(item.getAttribute("aria-current")).toBe("true");
});

it("deletes a companion only after the person confirms, and never offers it for the built-in one", async () => {
  fake.companions = [row("segno", "Segno"), row("roo", "Roo"), row("c-x", "Kit", { madeInApp: true })];
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-companion-detail="segno"]')).not.toBeNull());
  expect(host.querySelector("#rubato-companion-delete")).toBeNull();

  // A hand-registered companion only leaves the list; saying no changes nothing.
  await act(async () => host.querySelector<HTMLButtonElement>('[data-rubato-companion-item="roo"]')!.click());
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-delete")).not.toBeNull());
  fake.confirm.mockResolvedValueOnce(false);
  await act(async () => button(host.querySelector<HTMLElement>("#rubato-companion-delete")!, "Remove…")!.click());
  expect(fake.confirm).toHaveBeenLastCalledWith(expect.stringContaining("its own folder stays on disk"));
  expect(fake.calls.some((call) => call.action === "delete")).toBe(false);

  // An app-made one is deleted with its folder once confirmed, and leaves the list.
  await act(async () => host.querySelector<HTMLButtonElement>('[data-rubato-companion-item="c-x"]')!.click());
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-companion-detail="c-x"]')).not.toBeNull());
  await act(async () => button(host.querySelector<HTMLElement>("#rubato-companion-delete")!, "Delete…")!.click());
  expect(fake.confirm).toHaveBeenLastCalledWith(expect.stringContaining("app folder is deleted"));
  await vi.waitFor(() => expect(fake.calls.find((call) => call.action === "delete")?.body).toEqual({ companionId: "c-x" }));
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-companion-item="c-x"]')).toBeNull());
});

it("shows major update badges, companion override warning, cumulative notes, and Keep mine acknowledge action", async () => {
  fake.companions = [row("segno", "Segno")];
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelector("[data-rubato-companion-advanced]")).not.toBeNull());
  await act(async () => button(host.querySelector<HTMLElement>("[data-rubato-companion-advanced]")!, "Advanced")!.click());
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-piece-companion")).not.toBeNull());
  const rowEl = host.querySelector<HTMLElement>("#rubato-companion-piece-companion")!;
  expect(rowEl.textContent).toContain("Overrides defaults");
  expect(rowEl.textContent).toContain("Major update");
  await act(async () => button(rowEl, "Edit")!.click());
  expect(rowEl.querySelector("[data-rubato-companion-override]")).not.toBeNull();
  expect(rowEl.querySelector("[data-rubato-companion-updates]")?.textContent).toContain("Gardener Dream alignment");
  await act(async () => rowEl.querySelector<HTMLButtonElement>('[data-rubato-companion-ack="companion"]')!.click());
  expect(fake.calls.find((call) => call.action === "acknowledge-update")?.body).toEqual({ companionId: "segno", id: "companion" });
});

it("renders Voice calls controls cleanly for same-as-chat and dedicated voice-call model states", async () => {
  const callVoiceModels = [
    { model: "agy/gemini-helium", name: "Helium", provider: "agy", group: "Antigravity" },
    { model: "anthropic/claude-haiku-5-5", name: "Haiku 5.5", provider: "anthropic", group: "Anthropic" },
  ];
  fake.companions = [
    row("segno", "Segno", {
      calls: true,
      callEfforts: ["conversation", "low", "medium", "high"],
      voiceModelEfforts: ["low", "medium", "high"],
      callVoiceModels,
      settings: { ...settings, call: { effort: "medium", voiceModel: null } },
    }),
    row("roo", "Roo", {
      calls: true,
      callEfforts: ["conversation", "low", "medium", "high"],
      voiceModelEfforts: ["low", "medium", "high"],
      callVoiceModels,
      settings: { ...settings, call: { effort: "medium", voiceModel: { model: "agy/gemini-helium", effort: "low" } } },
    }),
  ];
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-call")).not.toBeNull());
  const sameSection = host.querySelector("#rubato-companion-call")!;
  expect(sameSection.textContent).toContain("Voice calls");
  expect(sameSection.querySelector("#rubato-companion-call-voice-model")?.textContent).toContain("Same as chat");
  expect(sameSection.querySelector("#rubato-companion-call-effort")).not.toBeNull();
  expect(sameSection.querySelector("#rubato-companion-call-voice-effort")).toBeNull();

  // Switching to companion with dedicated voiceModel shows model label + dedicated effort row.
  await act(async () => host.querySelector<HTMLButtonElement>('[data-rubato-companion-item="roo"]')!.click());
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-companion-detail="roo"]')).not.toBeNull());
  const dedicatedSection = host.querySelector("#rubato-companion-call")!;
  expect(dedicatedSection.querySelector("#rubato-companion-call-voice-model")?.textContent).toContain("Helium");
  expect(dedicatedSection.querySelector("#rubato-companion-call-voice-effort")?.textContent).toContain("Low");
  expect(dedicatedSection.querySelector("#rubato-companion-call-effort")).toBeNull();
});

it("toggles automatic prompt update proposals under Advanced for product companions only", async () => {
  fake.companions = [
    row("segno", "Segno", { settings: { ...settings, prompts: { autoProposeUpdates: true } } }),
    row("roo", "Roo", { settings: { ...settings, prompts: { autoProposeUpdates: true } } }),
  ];
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-companion-item="segno"]')).not.toBeNull());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-rubato-companion-item="segno"]')!.click());
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-companion-detail="segno"]')).not.toBeNull());
  await vi.waitFor(() => expect(host.querySelector("[data-rubato-companion-advanced]")).not.toBeNull());
  await act(async () => button(host.querySelector<HTMLElement>("[data-rubato-companion-advanced]")!, "Advanced")!.click());
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-auto-prompt-updates")).not.toBeNull());
  const toggle = host.querySelector<HTMLElement>('#rubato-companion-auto-prompt-updates [role="switch"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle.click());
  expect(fake.calls.find((call) => call.action === "save-settings")?.body).toEqual({
    companionId: "segno",
    patch: { prompts: { autoProposeUpdates: false } },
  });

  // Hand-registered private companion (not built-in segno and not madeInApp) hides the product-default toggle.
  await act(async () => host.querySelector<HTMLButtonElement>('[data-rubato-companion-item="roo"]')!.click());
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-companion-detail="roo"]')).not.toBeNull());
  await act(async () => button(host.querySelector<HTMLElement>("[data-rubato-companion-advanced]")!, "Advanced")!.click());
  await vi.waitFor(() => expect(host.querySelector("#rubato-companion-piece-soul")).not.toBeNull());
  expect(host.querySelector("#rubato-companion-auto-prompt-updates")).toBeNull();
});


it("keeps the model visible but hides room actions and empty summaries while off", async () => {
  fake.companions = [row("segno", "Segno", { settings: { ...settings, enabled: false } })];
  const host = await mount();
  await vi.waitFor(() => expect(host.textContent).toContain("Conversation model"));
  expect(button(host, "Talk")).toBeUndefined();
  expect(host.textContent).not.toContain("No summary yet.");
  expect(host.querySelector("[data-rubato-inactive-row]")?.textContent).toContain("Full text");
  expect(button(host, "Ask it to sum up")).toBeUndefined();
});
