// The sidebar's Working section with the agents each thread runs (status-board-edits.mjs): a thread
// whose own turn ended stays in Working while an agent it started is at work, its agents are one row
// of logos under its card until it is unfolded into a line each, a line opens that agent, and the
// setting turns all of it off. The leads a companion started, which the list leaves out, sit at the
// end of Working under their companion while they run.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useCompanionAvatar, useCompanionIcon, useRubatoCompanion } from "../../state/rubatoCompanion";
import { __setCompanionWorkForTests } from "../../state/rubatoSidebarCompanionWork";
import { type BoardNode, type StatusBoard, useStatusBoard } from "../../state/rubatoStatusBoard";
import { __setSessionThreadsForTests } from "../../state/rubatoWorkingAgents";
import type { Project } from "../../types";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";
import { __resetSidebarFoldsForTests } from "./rubatoSidebarFold";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../../state/rubatoStatusBoard", { spy: true });
vi.mock("../../state/rubatoCompanion", { spy: true });
vi.mock("./SidebarChrome", () => ({ SidebarChromeHeader: () => null, SidebarChromeFooter: () => null }));

const ENV = EnvironmentId.make("local");
const NOW = Date.now();
const project: Project = {
  id: ProjectId.make("rubato-lab"),
  environmentId: ENV,
  title: "rubato-lab",
  workspaceRoot: "/projects/rubato-lab",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};
const thread = (id: string, title: string): EnvironmentThreadShell =>
  makeThreadFixture({ environmentId: ENV, id: ThreadId.make(id), projectId: project.id, title });
const member = (id: string, overrides: Partial<BoardNode>): BoardNode => ({
  id, sessionId: `${id}-session`, task: null, model: "anthropic/claude-sonnet-5-5", effort: null, status: "running",
  lifecycle: "live", turnOpen: true, pendingTool: null, lastActivityAt: NOW - 40 * 60_000, startedAt: NOW - 3_600_000,
  endedAt: null, narration: null, steps: [], toolCalls: null, messages: null, parentSessionId: null,
  open: { hostSessionId: "lead-session", agentId: id, history: true }, ...overrides,
});
const BOARD: StatusBoard = {
  version: "v1",
  clockOffset: 0,
  environmentId: ENV,
  groups: [{
    kind: "team", id: "team-imgbox", name: "imgbox", status: "active", cwd: project.workspaceRoot, startedAt: NOW - 3_600_000,
    lead: member("lead", { role: "lead", open: { hostSessionId: "lead-session", agentId: null, history: true } }),
    members: [
      member("st_verifier", { name: "verifier", role: "verifier", narration: "Comparing upload screenshots" }),
      member("st_owner", { name: "owner", role: "owner", model: "openai-codex/gpt-6.2-sol", narration: "Fixing the retry loop" }),
      member("st_done", { name: "reviewer", turnOpen: false, narration: "Reviewed" }),
    ],
    board: null,
    log: [],
  }, {
    kind: "team", id: "team-migrate", name: "migrate", status: "active", cwd: project.workspaceRoot, startedAt: NOW - 3_600_000,
    lead: member("segno-lead", { role: "lead", open: { hostSessionId: "segno-session", agentId: null, history: true } }),
    members: [
      member("st_review", {
        name: "review", role: "verifier", model: "openai-codex/gpt-6-astra", narration: "Verdict: REQUEST CHANGES",
        open: { hostSessionId: "segno-session", agentId: "st_review", history: true },
      }),
    ],
    board: null,
    log: [],
  }],
};
// Two companions someone made on this Mac: one drew its own line icon, one has only a picture.
const ICON = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2L22 22" stroke="currentColor"/></svg>')}`;
const PICTURE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const otherLead = (id: string, title: string): EnvironmentThreadShell =>
  makeThreadFixture({
    environmentId: ENV, id: ThreadId.make(`import:pi:${id}`), projectId: project.id, title,
    runtime: { status: "running", activeRunId: "run-2" } as never,
  });
// A lead Segno started: an imported thread the list leaves out, at work.
const SEGNO_LEAD = "import:pi:segno-session";
const segnoLead = (): EnvironmentThreadShell => {
  const base = makeThreadFixture({
    environmentId: ENV, id: ThreadId.make(SEGNO_LEAD), projectId: project.id, title: "N:1 member migration",
    modelSelection: { instanceId: "rubato" as never, model: "gemini-4-neon" },
    runtime: { status: "running", activeRunId: "run-1" } as never,
  });
  return {
    ...base,
    source: {
      ...base.source,
      latestVisibleMessage: { id: "m1" as never, role: "assistant", text: "Review is back, fixing two items", updatedAt: base.source.updatedAt },
    },
  };
};

async function renderSidebar(workingAgents: boolean) {
  const previous = getClientSettings();
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, rubatoWorkingAgents: workingAgents });
  localStorage.setItem("t3code:sidebar:working-expanded", "true");
  __resetSidebarFoldsForTests();
  vi.mocked(useRubatoCompanion).mockReturnValue({
    status: null, threadId: null, selectedId: "segno",
    companions: [
      { id: "segno", title: "Segno", threadId: null, conversationThreadIds: [] } as never,
      { id: "drawn", title: "Drawn", threadId: null, conversationThreadIds: [] } as never,
      { id: "pictured", title: "Pictured", threadId: null, conversationThreadIds: [] } as never,
    ],
  });
  vi.mocked(useCompanionIcon).mockImplementation((id) => (id === "drawn" ? ICON : null));
  vi.mocked(useCompanionAvatar).mockImplementation((id) => (id === "pictured" || id === "segno" ? PICTURE : null));
  __setCompanionWorkForTests({
    launches: new Map([[ENV, new Set(["segno-session", "drawn-session", "pictured-session"])]]),
    origins: new Map([[ENV, new Map([["drawn-session", "drawn"], ["pictured-session", "pictured"]])]]),
    placements: new Map(),
  });
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useQuietThreadShells).mockReturnValue([thread("lead-thread", "Upload check lead"), thread("other", "Unrelated notes"), segnoLead(), otherLead("drawn-session", "Drawn's errand"), otherLead("pictured-session", "Pictured's errand")]);
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: scopeThreadRef(ENV, ThreadId.make("other")) });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null, activeThread: null, defaultProjectRef: null, defaultProjectFallbackReady: true,
    handleNewThread: vi.fn(), routeDraftId: null, routeThreadRef: null,
  });
  vi.mocked(useStatusBoard).mockImplementation((environmentId) => (environmentId === null ? null : BOARD));
  __setSessionThreadsForTests(ENV, { "lead-session": "lead-thread", "segno-session": SEGNO_LEAD });
  const screen = await render(
    <div style={{ width: 320, height: 640, display: "flex" }}>
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    </div>,
  );
  return { screen, restore: () => __setClientSettingsForTests(previous) };
}

describe("agents under Working threads", () => {
  it("keeps a resting lead's thread in Working with its agents folded to logos, unfolds a line for each, and a line opens its agent", async () => {
    const { screen, restore } = await renderSidebar(true);
    try {
      await vi.waitFor(() => expect(screen.container.querySelector("[data-rubato-thread-agents]")).not.toBeNull());
      const list = screen.container.querySelector("[data-rubato-thread-agents]")!;
      // Its card is in Working, above the list's other thread.
      const card = list.closest("[data-sidebar-row]")!;
      expect(card.getAttribute("data-sidebar-parent")).toBe("shelf:working");
      expect(card.textContent).toContain("Upload check lead");
      // Folded: one row with a logo per agent at work and no lines, so every card keeps one height.
      const toggle = list.querySelector<HTMLButtonElement>("[data-rubato-thread-agents-toggle]")!;
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.querySelectorAll("[data-rubato-model-mark]")).toHaveLength(2);
      // Who they are, in words: a team's members are its team, not loose agents.
      expect(toggle.textContent).toContain("Team imgbox");
      expect(list.querySelector("[data-rubato-thread-agent]")).toBeNull();
      await userEvent.click(toggle);
      await vi.waitFor(() => expect(list.querySelector("[data-rubato-thread-agent]")).not.toBeNull());
      // Unfolded, the logos are on the lines only; the row above keeps the words.
      expect(toggle.querySelector("[data-rubato-model-mark]")).toBeNull();
      expect(toggle.textContent).toContain("Team imgbox");
      // Only the agents whose turn is open, each with its name and what it last said; silence is not judged.
      expect([...list.querySelectorAll("[data-rubato-thread-agent]")].map((line) => line.getAttribute("data-rubato-thread-agent"))).toEqual([
        "st_verifier",
        "st_owner",
      ]);
      expect(list.textContent).toContain("verifier");
      expect(list.textContent).toContain("Comparing upload screenshots");
      expect(list.textContent).not.toMatch(/stalled|quiet/i);

      await userEvent.click(list.querySelector('[data-rubato-thread-agent="st_owner"]')!);
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe(`/${ENV}/lead-thread`));
    } finally {
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });

  it("ends Working with the leads a companion started, under its face, one line each until unfolded", async () => {
    const { screen, restore } = await renderSidebar(true);
    try {
      await vi.waitFor(() => expect(screen.container.querySelector("[data-rubato-companion-work]")).not.toBeNull());
      const box = screen.container.querySelector("[data-rubato-companion-work]")!;
      // The lead stays out of the thread list and sits after Working's own cards.
      expect(screen.container.querySelector(`[data-sidebar-row*="${SEGNO_LEAD}"]`)).toBeNull();
      const working = [...screen.container.querySelectorAll('[data-sidebar-parent="shelf:working"]')];
      expect(working.length).toBeGreaterThan(0);
      expect(working.at(-1)!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const group = box.querySelector('[data-rubato-companion-group="segno"]')!;
      expect(group.querySelector("[data-rubato-companion-header]")!.textContent).toContain("Segno");
      const line = group.querySelector<HTMLButtonElement>("[data-rubato-companion-lead-toggle]")!;
      expect(line.textContent).toContain("N:1 member migration");
      // Folded: the lead's logo first, its team's boxed apart, nothing it said.
      expect(line.querySelectorAll("[data-rubato-model-mark]")).toHaveLength(2);
      expect(line.querySelectorAll("[data-rubato-lead-team] [data-rubato-model-mark]")).toHaveLength(1);
      expect(group.textContent).not.toContain("Review is back");

      await userEvent.click(line);
      await vi.waitFor(() => expect(group.textContent).toContain("Review is back, fixing two items"));
      expect(group.querySelector('[data-rubato-thread-agent="st_review"]')!.textContent).toContain("Verdict: REQUEST CHANGES");
      expect(group.querySelector('[data-rubato-agent-group="migrate"]')!.textContent).toContain("Team migrate");
      await userEvent.click(group.querySelector("[data-rubato-companion-lead-open]")!);
      await vi.waitFor(() => expect(decodeURIComponent(screen.router!.state.location.pathname)).toBe(`/${ENV}/${SEGNO_LEAD}`));

      // Every companion's mark: its own SVG icon first, else (the built-in companion's drawing, else)
      // its picture, whoever made it.
      const header = (id: string) => box.querySelector(`[data-rubato-companion-group="${id}"] [data-rubato-companion-header]`)!;
      expect(header("drawn").querySelector("[data-rubato-companion-svg] svg")).not.toBeNull();
      expect(header("pictured").querySelector('[data-rubato-companion-face="picture"]')).not.toBeNull();
      expect(header("segno").querySelector("[data-rubato-segno-icon]")).not.toBeNull();

      // The companion's header folds its leads away.
      await userEvent.click(group.querySelector("[data-rubato-companion-header]")!);
      await vi.waitFor(() => expect(group.querySelector("[data-rubato-companion-lead]")).toBeNull());
    } finally {
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });

  it("is T3's own Working section when the setting is off", async () => {
    const { screen, restore } = await renderSidebar(false);
    try {
      await expect.element(screen.getByText("Unrelated notes").first()).toBeInTheDocument();
      expect(screen.container.querySelector("[data-rubato-thread-agents]")).toBeNull();
      expect(screen.container.querySelector('[data-sidebar-parent="shelf:working"]')).toBeNull();
    } finally {
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });
});
