// @vitest-environment jsdom
import type { EnvironmentId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { notifySkillProposalsChanged, type SkillProposal } from "../../state/rubatoMemory";
import { RubatoSkillProposalNotice, SkillProposalsSection } from "./RubatoSkillProposals";

const app = vi.hoisted(() => ({
  env: "local", ready: false, send: vi.fn(), navigate: vi.fn(), thread: vi.fn(), toast: vi.fn(),
}));
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  useGT: () => {
    const gt = (value: unknown): unknown => Array.isArray(value) ? value.join("") : typeof value === "string" ? value : gt;
    return gt;
  },
}));
vi.mock("../../state/rubatoHttp", () => ({ rubatoHttpAccess: async () => ({ baseUrl: "http://local" }) }));
vi.mock("../../state/session", () => ({ readPreparedConnection: () => ({}) }));
vi.mock("../../rubatoI18n", () => ({ uiText: (s: string) => s, subscribeUiLanguage: () => () => {}, uiLanguage: () => "en" }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => app.navigate }));
vi.mock("../../state/rubatoCompanion", () => ({ rubatoCompanion: app, useRubatoCompanion: () => ({ companions: [{ id: "roo", title: "Roo" }] }) }));
vi.mock("../../state/rubatoSegnoMemory", () => ({ useCompanionSender: () => ({ ready: app.ready, threadId: "room", send: app.send }) }));
vi.mock("./RubatoMemorySettings", () => ({ useReadyEnvironmentId: () => app.env }));
vi.mock("./RubatoMemoryParts", () => ({ ago: () => "now", MemorySection: ({ children }: { children: ReactNode }) => <section>{children}</section> }));
vi.mock("./RubatoSettingsPatterns", () => ({ RubatoStatusTag: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("../ui/toast", () => ({ toastManager: { add: app.toast } }));
vi.mock("../ChatMarkdown", () => ({ default: ({ text }: { text: string }) => <div data-markdown="">{text}</div> }));

// Base UI checks for pending scroll-area animations when the dialog closes.
if (!Element.prototype.getAnimations) {
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [] });
  afterAll(() => { Reflect.deleteProperty(Element.prototype, "getAnimations"); });
}

const env = "local" as EnvironmentId;
const item: SkillProposal = {
  version: 2, id: "p1", state: "ready_for_user", revision: 8, publication: { revision: 2 },
  kind: "structural", operation: "note", store: "Garden", title: "Legacy", summary: "Old summary",
  origin: { workspacePath: "/garden", environment: env }, target: { checkSpec: "Open twice" },
  brief: { problem: "Repeat work.", effect: "Save time.", action: "Remember the folder", scope: "", locale: "en" },
  details: { draft: "**Memo**", change: "Reuse", guarantees: "Preserve" }, review: { recommendation: "Worth doing" },
  action: {}, decision: {}, targetScope: "user", skillName: "secret-slug", createdAt: "2026-12-24",
  evidence: [{ kind: "verifier_pass", sessionId: "hidden-id", timestamp: "", excerpt: "The folder was lost" }],
  behaviorChange: "", preservedGuarantees: "", draftContent: "", conflict: false, targetPath: null, diffLines: [],
};
const skill: SkillProposal = { ...item, kind: "skill", operation: "update", review: {}, origin: { environment: env, companionId: "roo" } };
let rows: SkillProposal[];
let host: HTMLElement;
let dispose: () => void;
const mutation = vi.fn();
function fail(code: string) { return Response.json({ error: { code } }, { status: 409 }); }
beforeEach(() => {
  app.env = env;
  app.ready = false;
  rows = [item];
  vi.resetAllMocks();
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const method = url.split("/").at(-1);
    const pending = rows.filter((p) => p.state === "ready_for_user");
    if (method === "skill-proposals-summary") return Response.json({ pendingCount: pending.length, newest: pending[0], pendingIds: pending.map((p) => p.id) });
    if (method === "skill-proposals") return Response.json({ proposals: rows });
    return mutation(method, JSON.parse(String(options.body)));
  });
  host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => act(() => root.unmount());
  render = async (node: ReactNode = <SkillProposalsSection environmentId={env} />) => { await act(async () => root.render(node)); };
});
let render: (node?: ReactNode) => Promise<void>;
afterEach(() => { dispose(); host.remove(); vi.unstubAllGlobals(); });
const queryButton = (selector: string) => document.querySelector<HTMLButtonElement>(selector);
const clickSelector = async (selector: string) => { await act(async () => queryButton(selector)!.click()); };
const refresh = async () => { await act(async () => notifySkillProposalsChanged()); };

it("keeps technical evidence folded and opens a rendered memo, not the raw draft", async () => {
  await render();
  expect(host.textContent).toContain("Garden");
  expect(host.textContent).toContain("Repeat work. Save time.");
  expect(host.textContent).toContain("Worth doing");
  expect(host.textContent).not.toMatch(/secret-slug|Legacy|Memo|was lost|PASS|\/garden/);
  expect(queryButton('[data-proposal-action="discuss"]')).toBeNull();
  await clickSelector('[data-proposal-disclosure="details"]');
  expect(host.querySelector("[data-markdown]")?.textContent).toBe("**Memo**");
  expect(host.textContent).toContain("The folder was lost");
  expect(host.textContent).not.toContain("hidden-id");
});

it("confirms the folder, goal and check before starting, then reuses the same request after an interrupted launch and remount", async () => {
  mutation.mockResolvedValueOnce(fail("lead-unavailable")).mockResolvedValueOnce(Response.json({ proposal: item }));
  await render();
  await clickSelector('[data-proposal-action="dispatch"]');
  expect(host.textContent).toContain("/garden");
  expect(host.textContent).toContain("Open twice");
  expect(host.querySelector("form")?.textContent).toContain(item.brief.action);
  await clickSelector("[data-proposal-cancel]");
  expect(document.activeElement).toBe(queryButton('[data-proposal-action="dispatch"]'));
  expect(mutation).not.toHaveBeenCalled();
  await clickSelector('[data-proposal-action="dispatch"]');
  await clickSelector('[data-proposal-confirm="dispatch"]');
  expect(host.querySelector("[role=alert]")).toBeTruthy();
  await render(null);
  await render();
  await clickSelector('[data-proposal-action="dispatch"]');
  await clickSelector('[data-proposal-confirm="dispatch"]');
  expect(mutation).toHaveBeenCalledTimes(2);
  expect(mutation).toHaveBeenCalledWith("skill-proposal-dispatch", { id: item.id, revision: item.revision, requestId: expect.any(String) });
  expect(mutation.mock.calls[0]).toEqual(mutation.mock.calls[1]);
});

it("opens only the dispatched session and allows marking it fixed once it appears", async () => {
  rows = [{ ...item, state: "in_progress", action: { sessionId: "lead" } }];
  await render();
  app.thread.mockResolvedValueOnce({ threadId: null }).mockResolvedValueOnce({ threadId: "conversation" });
  await clickSelector('[data-proposal-action="progress"]');
  expect(app.navigate).not.toHaveBeenCalled();
  expect(host.querySelector("[role=alert]")).toBeTruthy();
  await clickSelector('[data-proposal-action="progress"]');
  expect(app.thread).toHaveBeenCalledWith(env, "lead");
  expect(app.navigate).toHaveBeenCalledWith({ to: "/$environmentId/$threadId", params: { environmentId: env, threadId: "conversation" } });
  mutation.mockResolvedValueOnce(Response.json({ proposal: item }));
  await clickSelector('[data-proposal-action="fixed"]');
  expect(mutation).toHaveBeenCalledWith("skill-proposal-mark-fixed", { id: item.id, revision: item.revision });
});

it("explains that rejection only closes the proposal, without stopping the dispatched agent", async () => {
  const running = { ...item, state: "in_progress" as const, action: { sessionId: "lead" } };
  rows = [running];
  mutation.mockImplementationOnce(() => {
    rows = [{ ...running, state: "rejected", decision: { kind: "rejected" } }];
    return Response.json({ proposal: rows[0] });
  });
  await render();
  await clickSelector('[data-proposal-action="reject"]');
  const input = host.querySelector("input")!;
  expect(document.activeElement).toBe(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "  done  ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await clickSelector('[data-proposal-confirm="reject"]');
  expect(mutation).toHaveBeenCalledWith("skill-proposal-reject", { id: item.id, revision: item.revision, reason: "done" });
  expect(mutation).toHaveBeenCalledTimes(1);
  expect(queryButton('[data-proposal-action="progress"]')).toBeNull();
  await clickSelector('[data-proposal-disclosure="history"]');
  expect(host.querySelector('[data-proposal-outcome="rejected"]')).toBeTruthy();
});

it("uses operation, offers discussion only with Segno ready, and sends no workspace or excerpts", async () => {
  rows = [skill];
  app.ready = true;
  await render();
  expect(host.querySelector('[data-proposal-operation="update"]')).toBeTruthy();
  expect(host.textContent).toContain("Roo");
  expect(host.textContent).not.toContain("Segno’s review");
  await clickSelector('[data-proposal-action="discuss"]');
  expect(app.send).toHaveBeenCalledWith(expect.stringContaining(item.id));
  expect(app.send.mock.calls[0]?.[0]).not.toMatch(/was lost|Memo|garden/);
  expect(app.navigate).toHaveBeenCalledWith(expect.objectContaining({ params: { environmentId: env, threadId: "room" } }));
});

it("defers without rejecting, resumes, and reports a sync failure separately from application", async () => {
  rows = [{ ...skill, operation: "create" }];
  mutation.mockResolvedValueOnce(fail("network")).mockResolvedValueOnce(Response.json({ proposal: { decision: { agySync: "failed" } } }));
  await render();
  expect(host.querySelector('[data-proposal-operation="create"]')).toBeTruthy();
  await clickSelector('[data-proposal-action="later"]');
  expect(mutation).not.toHaveBeenCalled();
  await clickSelector('[data-proposal-action="review"]');
  await clickSelector('[data-proposal-action="approve"]');
  await clickSelector('[data-proposal-action="approve"]');
  expect(mutation).toHaveBeenCalledWith("skill-proposal-approve", { id: item.id, revision: item.revision, requestId: expect.any(String) });
  expect(mutation.mock.calls[0]).toEqual(mutation.mock.calls[1]);
  expect(app.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "warning", title: expect.stringContaining("Antigravity") }));
});

it("reloads a conflicting live diff and never permits a force apply", async () => {
  rows = [skill];
  mutation.mockResolvedValueOnce(fail("conflict")).mockResolvedValueOnce(Response.json({ ...skill, conflict: true, diffLines: [{ kind: "add", text: "Fresh" }] }));
  await render();
  await clickSelector('[data-proposal-action="approve"]');
  expect(mutation).toHaveBeenCalledWith("skill-proposal-show", { id: item.id });
  expect(host.textContent).toContain("+ Fresh");
  expect(queryButton('[data-proposal-action="approve"]')?.disabled).toBe(true);
  expect(host.textContent).not.toContain("Apply over latest");
});

it("shows an existing conflict immediately and prevents accidental application while rejecting", async () => {
  rows = [{ ...skill, conflict: true, diffLines: [{ kind: "add", text: "Changed on disk" }] }];
  await render();
  expect(host.textContent).toContain("+ Changed on disk");
  expect(queryButton('[data-proposal-action="approve"]')?.disabled).toBe(true);
  rows = [skill];
  await refresh();
  await clickSelector('[data-proposal-action="reject"]');
  expect(queryButton('[data-proposal-action="approve"]')?.disabled).toBe(true);
  await clickSelector("[data-proposal-cancel]");
  expect(queryButton('[data-proposal-action="approve"]')?.disabled).toBe(false);
  expect(mutation).not.toHaveBeenCalled();
});

it("dismisses by publication, not record revision, remaining set or another environment", async () => {
  rows = [{ ...skill, id: "batch-a" }, { ...skill, id: "batch-b" }];
  await render(<RubatoSkillProposalNotice />);
  await clickSelector('[data-proposal-action="later"]');
  rows = [{ ...skill, id: "batch-b", revision: 20 }];
  await refresh();
  expect(queryButton('[data-proposal-action="review"]')).toBeNull();
  app.env = "other";
  await render(<RubatoSkillProposalNotice />);
  expect(queryButton('[data-proposal-action="review"]')).toBeTruthy();
  app.env = env;
  rows = [{ ...skill, id: "batch-b", publication: { revision: 3 } }];
  await render(<RubatoSkillProposalNotice />);
  await clickSelector('[data-proposal-action="review"]');
  expect(queryButton('[data-proposal-action="approve"]')).toBeTruthy();
  await clickSelector('[data-proposal-action="later"]');
  expect(queryButton('[data-proposal-action="review"]')).toBeNull();
  expect(mutation).not.toHaveBeenCalled();
});

it("allows an empty reason, refreshes decisions, and does not leak a private record", async () => {
  rows = [skill, { ...item, id: "private", state: "reviewing", brief: { ...item.brief, action: "Private draft" } } as unknown as SkillProposal];
  mutation.mockImplementationOnce(() => {
    rows = [{ ...skill, state: "rejected", decision: { kind: "rejected" } }];
    return Response.json({ proposal: rows[0] });
  });
  await render();
  expect(host.textContent).not.toContain("Private draft");
  await clickSelector('[data-proposal-action="reject"]');
  await clickSelector('[data-proposal-confirm="reject"]');
  expect(mutation).toHaveBeenCalledWith("skill-proposal-reject", { id: skill.id, revision: skill.revision });
  expect(queryButton('[data-proposal-action="approve"]')).toBeNull();
  await clickSelector('[data-proposal-disclosure="history"]');
  expect(host.querySelector('[data-proposal-outcome="rejected"]')).toBeTruthy();
});
