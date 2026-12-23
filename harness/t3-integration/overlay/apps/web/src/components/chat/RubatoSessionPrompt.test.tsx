// @vitest-environment jsdom

import type { EnvironmentId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const configs = {
  providerInstances: { agy: { environment: [{name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead"}] } },
  get: () => ({
    providers: [
      { instanceId: "rubato", driver: "rubato-pi" },
      { instanceId: "agy", driver: "antigravity" },
      { instanceId: "plain", driver: "antigravity" },
      { instanceId: "codex", driver: "codex" },
    ],
  }),
};
const MEMO = { id: "file:/Users/me/prompts/memo.md", label: "비망록-v1.3", source: "/Users/me/prompts/memo.md" };
const GONE = { id: "file:/Users/me/prompts/gone.md", label: "사라진 것", source: "/Users/me/prompts/gone.md", missing: true as const };
const HELENA = { id: "file:/Users/me/agents/helena.md", label: "헬레나", source: "/Users/me/agents/helena.md" };

vi.mock("@effect/atom-react", () => ({ useAtomValue: () => configs }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => http.navigate }));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: { get: () => configs } }));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: {}, serverEnvironment: { settingsValueAtom: () => ({}) } }));
vi.mock("./composerEventScope", () => ({ useComposerMenuProps: () => ({}) }));
vi.mock("../ui/toast", () => ({ toastManager: { add: (toast: unknown) => http.toasts.push(toast) } }));
const http = vi.hoisted(() => ({
  requests: [] as Array<{ action: string; body: Record<string, unknown> }>,
  library: [] as Array<Record<string, unknown>>,
  fail: false,
  connected: true,
  toasts: [] as unknown[],
  navigate: (() => {}) as (to: unknown) => void,
}));
vi.mock("~/state/rubatoHttp", () => ({
  postRubato: async (_environmentId: string, _route: string, action: string, body: Record<string, unknown>) => {
    http.requests.push({ action, body });
    if (http.fail) throw new Error("This Mac is not connected.");
    if (action === "list") return { prompts: http.library };
    if (action === "register") {
      const prompt = { id: `file:${body.path}`, label: "새 것", source: body.path };
      http.library = [...http.library, prompt];
      return { prompt, prompts: http.library };
    }
    if (action === "unregister") {
      http.library = http.library.filter((entry) => entry.id !== body.id);
      return { prompts: http.library };
    }
    if (action === "prepare") return { prompt: http.library.find((entry) => entry.id === body.id) };
    return {};
  },
}));
vi.mock("~/state/session", async () => {
  const Option = await import("effect/Option");
  return { usePreparedConnection: () => (http.connected ? Option.some({}) : Option.none()) };
});

import {
  chooseRubatoSessionPromptFromSlash,
  loadRubatoSessionPrompts,
  pickAndRegisterSessionPrompt,
  prepareRubatoSessionPrompt,
  RubatoSessionPromptBadge,
  rubatoSessionPromptAvailable,
  RubatoSessionPromptChip,
  RubatoSessionPromptFooter,
  rubatoSessionPromptSlashItems,
  sessionPromptChoice,
  unregisterRubatoSessionPrompt,
} from "./RubatoSessionPrompt";

const ENV = "env-1" as EnvironmentId;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(http, { requests: [], library: [MEMO, GONE, HELENA], fail: false, connected: true, toasts: [], navigate: () => {} });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const chip = () => container.querySelector("[data-rubato-session-prompt]");
const row = () => container.querySelector("[data-rubato-session-prompt-row]");
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const listed = () => http.requests.filter((request) => request.action === "list").length;

async function render(node: React.ReactNode) {
  await act(async () => root.render(node));
  await settle();
}
const renderChip = (draftKey: string, instanceId = "rubato") =>
  render(<RubatoSessionPromptChip environmentId={ENV} draftKey={draftKey} instanceId={instanceId} />);
const renderFooter = (draftKey: string | null, instanceId = "rubato") =>
  render(<RubatoSessionPromptFooter environmentId={ENV} draftKey={draftKey} instanceId={instanceId} />);

describe("which drafts can open on another prompt", () => {
  it("is a draft that runs on a Rubato model or a local agy instance", () => {
    expect(rubatoSessionPromptAvailable(ENV, "draft", "rubato")).toBe(true);
    expect(rubatoSessionPromptAvailable(ENV, "draft", "agy")).toBe(true);
    expect(rubatoSessionPromptAvailable(ENV, "draft", "plain")).toBe(false);
    expect(rubatoSessionPromptAvailable(ENV, "draft", "codex")).toBe(false);
    expect(rubatoSessionPromptAvailable(ENV, null, "rubato")).toBe(false);
  });
});

describe("the chip above the input", () => {
  it("shows nothing on Rubato's own prompt and loads the library once the Mac is connected", async () => {
    http.connected = false;
    await renderChip("draft-offline");
    expect(listed()).toBe(0);
    http.connected = true;
    await renderChip("draft-offline");
    expect(listed()).toBe(1);
    expect(chip()).toBeNull();
  });

  it("names a chosen prompt and goes back to Rubato's own with its clear button", async () => {
    await renderChip("draft-clear");
    chooseRubatoSessionPromptFromSlash(ENV, "draft-clear", `slash:prompt:${HELENA.id}`);
    await settle();
    expect(chip()?.textContent).toContain("헬레나");
    const clear = container.querySelector<HTMLButtonElement>('[data-session-prompt-action="reset"]');
    await act(async () => clear!.click());
    await settle();
    expect(sessionPromptChoice("draft-clear")).toEqual({ kind: "default" });
    expect(chip()).toBeNull();
  });

  it("starts every new draft on Rubato's own prompt", async () => {
    await renderChip("draft-first");
    chooseRubatoSessionPromptFromSlash(ENV, "draft-first", `slash:prompt:${HELENA.id}`);
    await renderChip("draft-next");
    expect(sessionPromptChoice("draft-next")).toEqual({ kind: "default" });
    expect(chip()).toBeNull();
  });
});

describe("the model picker's bottom row", () => {
  it("appears only for a Rubato draft", async () => {
    await renderFooter("draft-codex", "codex");
    expect(row()).toBeNull();
    await renderFooter(null);
    expect(row()).toBeNull();
    await renderFooter("draft-row");
    expect(row()).not.toBeNull();
    expect(row()?.querySelector("[data-session-prompt-trigger]")).not.toBeNull();
  });
});

describe("slash items", () => {
  it("names each registered prompt that still exists, for a Rubato draft only", async () => {
    await loadRubatoSessionPrompts(ENV);
    expect(rubatoSessionPromptSlashItems(ENV, "draft-slash", "rubato").map((item) => [item.label, item.command])).toEqual([
      ["/비망록-v1.3", "prompt:비망록-v1.3"],
      ["/헬레나", "prompt:헬레나"],
    ]);
    expect(rubatoSessionPromptSlashItems(ENV, "draft-slash", "codex")).toEqual([]);
    expect(rubatoSessionPromptSlashItems(ENV, null, "rubato")).toEqual([]);
    chooseRubatoSessionPromptFromSlash(ENV, "draft-slash", "slash:prompt:file:/Users/me/prompts/memo.md");
    expect(sessionPromptChoice("draft-slash")).toMatchObject({ kind: "file", label: "비망록-v1.3" });
  });
});

describe("registering and removing", () => {
  it("registers the file picked in the OS dialog by where it lives", async () => {
    vi.stubGlobal("desktopBridge", { getPathForFile: () => "/Users/me/Desktop/new.md" });
    const appended = vi.spyOn(document.body, "append");
    const pending = pickAndRegisterSessionPrompt(ENV);
    const input = appended.mock.calls.flat().find((node): node is HTMLInputElement => node instanceof HTMLInputElement);
    appended.mockRestore();
    expect(input?.type).toBe("file");
    Object.defineProperty(input!, "files", { value: [new File(["You are new."], "new.md")] });
    input!.dispatchEvent(new Event("change"));
    const entry = await pending;
    expect(entry).toMatchObject({ id: "file:/Users/me/Desktop/new.md" });
    expect(http.requests.find((request) => request.action === "register")?.body).toEqual({ path: "/Users/me/Desktop/new.md" });
    expect(input!.isConnected).toBe(false);
  });

  it("drops a draft's choice of a prompt taken off the list", async () => {
    await loadRubatoSessionPrompts(ENV);
    chooseRubatoSessionPromptFromSlash(ENV, "draft-removed", `slash:prompt:${MEMO.id}`);
    await unregisterRubatoSessionPrompt(ENV, MEMO.id);
    expect(sessionPromptChoice("draft-removed")).toEqual({ kind: "default" });
  });
});

describe("starting the conversation", () => {
  it("hands the chosen file over by id, clears the draft's choice and keeps the name on the thread", async () => {
    await loadRubatoSessionPrompts(ENV);
    chooseRubatoSessionPromptFromSlash(ENV, "draft-agy", `slash:prompt:${HELENA.id}`);
    await prepareRubatoSessionPrompt({ environmentId: ENV, draftKey: "draft-agy", threadId: "thread-agy", instanceId: "agy" });
    expect(http.requests.find((request) => request.action === "prepare")?.body).toEqual({
      instanceId: "agy", threadId: "thread-agy", id: HELENA.id,
    });
    expect(sessionPromptChoice("draft-agy")).toEqual({ kind: "default" });
    await render(<RubatoSessionPromptBadge environmentId={ENV} threadId="thread-agy" />);
    expect(container.querySelector("[data-rubato-session-prompt-badge]")?.textContent).toContain("헬레나");
  });

  it("sends nothing for Rubato's own prompt", async () => {
    await prepareRubatoSessionPrompt({ environmentId: ENV, draftKey: "draft-plain", threadId: "thread-plain", instanceId: "rubato" });
    expect(http.requests.some((request) => request.action === "prepare")).toBe(false);
  });
});
