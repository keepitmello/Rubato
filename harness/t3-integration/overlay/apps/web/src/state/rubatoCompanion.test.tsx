// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({
  calls: [] as Array<{ action: string; body: Record<string, unknown> }>,
  saved: new Map<string, object>(),
  environments: [
    {
      environmentId: "local",
      label: "This device",
      connection: { phase: "connected" as "connected" | "offline", error: null, traceId: null },
    },
  ],
  clientSettings: {} as Record<string, unknown>,
}));
vi.mock("./environments", () => ({
  usePrimaryEnvironmentId: () => "local",
  useEnvironments: () => ({
    isReady: true,
    environments: fake.environments,
    presentationById: new Map(fake.environments.map((env) => [env.environmentId, env])),
  }),
}));
vi.mock("../hooks/useSettings", () => ({
  useClientSettings: <T,>(selector?: (settings: Record<string, unknown>) => T) =>
    selector ? selector(fake.clientSettings) : (fake.clientSettings as unknown as T),
  persistClientSettingsUpdate: async (
    update: (current: Record<string, unknown>) => Record<string, unknown>,
  ) => {
    fake.clientSettings = update(fake.clientSettings);
    return fake.clientSettings;
  },
}));
vi.mock("./session", async () => {
  const Option = await import("effect/Option");
  const { Atom } = await import("effect/reactivity");
  const ready = Option.some({});
  return {
    usePreparedConnection: () => ready,
    readPreparedConnection: () => ready,
    environmentSession: { preparedConnectionAtom: Atom.family(() => Atom.make(ready)) },
  };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
// The settings page's icons read gt-react; the test renders without its provider.
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  useGT: () => (text: string | TemplateStringsArray, ...rest: unknown[]) => {
    if (typeof text !== "string") {
      return text.reduce((acc, part, idx) => acc + part + (idx < rest.length ? String(rest[idx] ?? "") : ""), "");
    }
    const values = (rest[0] as Record<string, unknown> | undefined) ?? {};
    return text.replace(/\{(\w+)\}/g, (_: string, key: string) => String(values[key]));
  },
  useMessages: () => (text: string) => text,
  T: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../components/settings/settingsLayout", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => <section><h2>{title}</h2>{children}</section>,
  SettingsRow: ({ title, control, children }: { title: string; control?: ReactNode; children?: ReactNode }) =>
    <div><span>{title}</span>{control}{children}</div>,
}));
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
// The picture control reads the room's thread store, which this test does not set up.
vi.mock("../components/settings/RubatoCompanionPicture", () => ({ RubatoCompanionPicture: () => null }));
vi.mock("./rubatoHttp", () => ({
  postRubato: async (_env: unknown, _route: string, action: string, body: Record<string, unknown>) => {
    fake.calls.push({ action, body });
    const settings = { enabled: false, heartbeat: { enabled: true }, schedule: { sources: [] } };
    if (action === "companions") return { companions: [
      { id: "segno", title: "Segno", home: "/segno", sessionId: "s1", settings: fake.saved.get("segno") ?? settings,
        activeModelSelection: { instanceId: "rubato", model: "agy/main/gemini-4-neon-xhigh" } },
      { id: "other", title: "Other", home: "/original-repo", sessionId: "s2", settings: fake.saved.get("other") ?? settings,
        activeModelSelection: { instanceId: "rubato", model: "agy/main/claude-opus-5-5" } },
    ] };
    if (action === "thread") return { threadId: body.sessionId === "s1" ? "thread-1" : "thread-2" };
    if (action === "pieces") return { pieces: [] };
    if (action === "telegram") return { telegram: null };
    if (action === "save-settings") {
      const id = String(body.companionId);
      const saved = { ...(fake.saved.get(id) ?? settings), ...(body.patch as object) };
      fake.saved.set(id, saved);
      return { id, title: "Other", home: "/original-repo", sessionId: "s2", settings: saved };
    }
    return {};
  },
}));

import { defaultCompanionAgyEffort, RubatoCompanionSettingsPanel } from "../components/settings/RubatoCompanionSettings";
import { acceptCompanionStatus, companionComposerSettings, companionForThread, companionModelSelectionForUi,
  isCompanionThread, rubatoCompanion, selectCompanion, switchCompanionHost, useCompanionHost,
  useReadyEnvironmentId, useRubatoCompanion } from "./rubatoCompanion";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  fake.saved.clear();
  fake.environments = [
    {
      environmentId: "local",
      label: "This device",
      connection: { phase: "connected", error: null, traceId: null },
    },
  ];
  fake.clientSettings = {};
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("decodes both kinds of Antigravity effort without splitting a native model", () => {
  for (const [model, id] of [
    ["agy/main/gemini-4-neon", "reasoningEffort"],
    ["gemini-4-neon", "thought_level"],
    ["agy/main/claude-opus-5-5", "reasoningEffort"],
    ["claude-sonnet-5-5", "thought_level"],
  ]) {
    expect(companionModelSelectionForUi({ instanceId: "route", model: `${model}-high` })).toEqual({
      instanceId: "route", model, options: [{ id, value: "high" }],
    });
  }
  const native = { instanceId: "rubato", model: "provider/model-high" };
  expect(companionModelSelectionForUi(native)).toEqual(native);
  const nativeClaude = { instanceId: "rubato", model: "anthropic/claude-opus-5-5-high" };
  expect(companionModelSelectionForUi(nativeClaude)).toEqual(nativeClaude);
  expect(defaultCompanionAgyEffort("agy/main/claude-opus-5-5")).toBe("high");
  expect(defaultCompanionAgyEffort("agy/sub/claude-sonnet-5-5")).toBe("high");
  expect(defaultCompanionAgyEffort("claude-sonnet-5-5")).toBe("high");
  expect(defaultCompanionAgyEffort("agy/main/gemini-4-neon")).toBe("high");
  expect(defaultCompanionAgyEffort("agy/main/gemini-helium")).toBe("high");
  expect(defaultCompanionAgyEffort("agy/main/gemini-4-hydrogen")).toBe("medium");
  expect(defaultCompanionAgyEffort("agy/main/gemini-4-carbon")).toBe("medium");
});

it.each([60_000, 3_000])("shares the %ims schedule between consumers mounted at different times", async (delay) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const roster = vi.spyOn(rubatoCompanion, "companions");
  const threads = vi.spyOn(rubatoCompanion, "thread");
  if (delay === 3_000) {
    fake.saved.set("segno", { enabled: true, heartbeat: { enabled: true }, schedule: { sources: [] } });
    threads.mockResolvedValue({ threadId: null });
  }
  function Viewer() { useRubatoCompanion(); return null; }
  const root = createRoot(document.createElement("div"));
  const show = (names: string[]) => act(async () => root.render(<>{names.map(name => <Viewer key={name} />)}</>));
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await show(["rail"]);
    await tick(delay / 2);
    const beforeOpen = roster.mock.calls.length;
    await show(["rail", "room"]);
    expect(roster).toHaveBeenCalledTimes(beforeOpen + 1);
    roster.mockClear();
    threads.mockClear();
    await tick(2 * delay);
    // One roster and its two thread lookups on each tick, not once per component.
    expect([roster.mock.calls.length, threads.mock.calls.length]).toEqual([2, 4]);
    await show(["room"]);
    await tick(delay);
    expect(roster).toHaveBeenCalledTimes(3);
    if (delay === 3_000) {
      // The engine has created the room. Leave the quicker startup cadence behind.
      threads.mockRestore();
      await tick(delay);
      roster.mockClear();
      await tick(30_000);
      expect(roster).not.toHaveBeenCalled();
      await tick(30_000);
      expect(roster).toHaveBeenCalledTimes(1);
    }
    await show([]);
    roster.mockClear();
    await tick(60_000);
    expect(roster).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

it("the rendered list switches homes and subsequent settings requests without changing the sibling", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let current!: ReturnType<typeof useRubatoCompanion>;
  function Read() { current = useRubatoCompanion(); return <RubatoCompanionSettingsPanel />; }
  dispose = () => { act(() => root.unmount()); host.remove(); };
  await act(async () => root.render(<Read />));
  await vi.waitFor(() => expect(host.querySelectorAll("[data-rubato-companion-item]")).toHaveLength(2));
  expect(isCompanionThread("thread-1")).toBe(true);
  expect(isCompanionThread("thread-2")).toBe(true);
  expect(host.querySelector('[aria-label="Thinking effort"]')?.textContent).toContain("Extra High");
  // A companion's room steers while it works, whatever Settings › Chat says; any other thread keeps it.
  const chat = { followUpBehavior: "queue" as const, timestampFormat: "locale" };
  const room = companionComposerSettings(chat, "thread-1");
  expect(room).toEqual({ ...chat, followUpBehavior: "steer" });
  expect(companionComposerSettings(chat, "thread-2")).toBe(room);
  expect(companionComposerSettings(chat, "thread-9")).toBe(chat);
  expect(companionComposerSettings(chat, undefined)).toBe(chat);
  // Each companion's current conversation is asked as its room, which the server keeps out of the archive.
  expect(fake.calls.filter(item => item.action === "thread").map(item => [item.body.sessionId, item.body.current]))
    .toEqual(expect.arrayContaining([["s1", true], ["s2", true]]));
  expect(companionForThread("thread-2")?.home).toBe("/original-repo");
  await act(async () => host.querySelector<HTMLButtonElement>('[data-rubato-companion-item="other"]')!.click());
  await vi.waitFor(() => expect(current.selectedId).toBe("other"));
  expect(current.status?.home).toBe("/original-repo");
  expect(current.threadId).toBe("thread-2");
  expect(host.querySelector("#rubato-companion")?.textContent ?? host.textContent).toContain("Other");
  expect(host.querySelector('[aria-label="Thinking effort"]')?.textContent).toContain("High");
  const reachOut = host.querySelector<HTMLElement>('#rubato-companion-life [aria-label="Reach out"]')!;
  await act(async () => reachOut.click());
  expect(fake.calls.findLast(item => item.action === "save-settings")?.body).toEqual({
    companionId: "other", patch: { heartbeat: { enabled: false } },
  });
  expect(reachOut.getAttribute("aria-checked")).toBe("false");
  expect(companionForThread("thread-1")?.settings.heartbeat.enabled).toBe(true);
  // The rail selects, then enables. Deliver the earlier roster last.
  const stale = await rubatoCompanion.companions("local" as never);
  const delayed = Promise.withResolvers<typeof stale>();
  const polls = vi.spyOn(rubatoCompanion, "companions").mockReturnValueOnce(delayed.promise);
  await act(async () => {
    selectCompanion("other");
    acceptCompanionStatus(await rubatoCompanion.saveSettings("local" as never, { enabled: true }));
  });
  expect(polls).toHaveBeenCalledTimes(2);
  await act(async () => { delayed.resolve(stale); });
  expect(current.status?.settings.enabled).toBe(true);
  expect(fake.calls.findLast(item => item.action === "save-settings")?.body.companionId).toBe("other");
  expect(fake.calls.filter(item => item.action === "save-settings" && item.body.companionId === "segno")).toHaveLength(0);
});

it("routes companion host using the useEnvironments() object contract and updates settings with a function", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  fake.environments = [
    {
      environmentId: "local",
      label: "MacBook Pro",
      connection: { phase: "connected", error: null, traceId: null },
    },
    {
      environmentId: "env-oci",
      label: "OCI Server",
      connection: { phase: "connected", error: null, traceId: null },
    },
  ];
  fake.clientSettings = { theme: "dark" };
  let ready!: ReturnType<typeof useReadyEnvironmentId>;
  let host!: ReturnType<typeof useCompanionHost>;
  function Probe() {
    ready = useReadyEnvironmentId();
    host = useCompanionHost();
    return <RubatoCompanionSettingsPanel />;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  dispose = () => { act(() => root.unmount()); container.remove(); };

  await act(async () => root.render(<Probe />));
  expect(ready).toBe("local");
  expect(host).toEqual({
    primaryEnvironmentId: "local",
    configuredHostId: null,
    resolvedHostId: "local",
    remoteOffline: false,
  });
  expect(container.querySelector("[data-rubato-companion-host]")).not.toBeNull();

  await act(async () => {
    await switchCompanionHost("env-oci" as never, "local" as never, "local" as never);
  });
  await act(async () => root.render(<Probe />));
  expect(fake.clientSettings).toEqual({ theme: "dark", rubatoCompanionHostEnvironmentId: "env-oci" });
  expect(ready).toBe("env-oci");

  fake.environments = [
    fake.environments[0]!,
    {
      environmentId: "env-oci",
      label: "OCI Server",
      connection: { phase: "offline", error: null, traceId: null },
    },
  ];
  await act(async () => root.render(<Probe />));
  expect(ready).toBeNull();
  expect(host.remoteOffline).toBe(true);

  await act(async () => {
    await switchCompanionHost("local" as never, "local" as never, "env-oci" as never);
  });
  expect(fake.clientSettings).toEqual({ theme: "dark" });
  expect("rubatoCompanionHostEnvironmentId" in fake.clientSettings).toBe(false);
});
