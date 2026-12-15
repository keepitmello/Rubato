// The sidebar's Working section with the agents each thread runs (status-board-edits.mjs): a thread
// whose own turn ended stays in Working while an agent it started is at work, its agents are one row
// of logos under its card until it is unfolded into a line each, a line opens that agent, and the
// setting turns all of it off. The leads a companion started, which the list leaves out, sit at the
// end of Working under their companion while they run.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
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
import { readAgentTranscript } from "../../state/rubatoAgents";
import { RubatoAgentsPanel } from "../RubatoAgentsPanel";
import { deriveAgentPanelModel, rubatoAgentsFromSessionState } from "../rubatoAgentPanelModel";
import { setOpenedInPanel } from "../../rubatoPanelViews";
import type { Project } from "../../types";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";
import { __resetSidebarFoldsForTests } from "./rubatoSidebarFold";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../../state/rubatoStatusBoard", { spy: true });
vi.mock("../../state/rubatoAgents", { spy: true });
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
      member("st_done", { name: "reviewer", lifecycle: "ended", turnOpen: false, narration: "Reviewed" }),
    ],
    board: null,
    log: [],
  }, {
    kind: "agents", id: "owner-work", name: null, status: null, cwd: project.workspaceRoot, startedAt: NOW - 100_000,
    lead: member("owner-session", { role: "member", open: { hostSessionId: "lead-session", agentId: "st_owner", history: true } }),
    members: [
      member("st_ios", { task: "Check iOS startup", narration: "Reading logs", model: "google/gemini-4-carbon", startedAt: NOW - 85_000 }),
      member("st_android", { task: "Trace Android links", model: "openai-codex/gpt-6.1-terra", startedAt: NOW - 69_000 }),
      member("st_ended", { task: "Finished earlier", lifecycle: "ended", turnOpen: false }),
    ],
    board: null, log: [],
  }, {
    kind: "agents", id: "verification", name: null, status: null, cwd: project.workspaceRoot, startedAt: NOW - 80_000,
    lead: member("verifier-session", { role: "member", open: { hostSessionId: "segno-session", agentId: "st_review", history: true } }),
    members: [member("st_repeat", { task: "Reproduce double tap", model: "google/gemini-4-carbon",
      open: { hostSessionId: null, agentId: "st_repeat", history: true, reason: "nested" } })],
    board: null, log: [],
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

async function renderSidebar(workingAgents: boolean, settings: Partial<typeof DEFAULT_CLIENT_SETTINGS> = {}, companionOnly = false) {
  const previous = getClientSettings();
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, rubatoWorkingAgents: workingAgents, ...settings });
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
  vi.mocked(useQuietThreadShells).mockReturnValue(companionOnly ? [segnoLead()] : [thread("lead-thread", "Upload check lead"), thread("other", "Unrelated notes"), segnoLead(), otherLead("drawn-session", "Drawn's errand"), otherLead("pictured-session", "Pictured's errand")]);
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
  it("keeps a resting lead's thread in Working with its agents inside its card, folded to logos, unfolding a line for each", async () => {
    const { screen, restore } = await renderSidebar(true);
    try {
      await vi.waitFor(() => expect(screen.container.querySelector("[data-rubato-thread-agents-toggle]")).not.toBeNull());
      const toggle = screen.container.querySelector<HTMLButtonElement>("[data-rubato-thread-agents-toggle]")!;
      // Inside its card, which is in Working, above the list's other thread.
      const card = toggle.closest<HTMLElement>("[data-sidebar-row]")!;
      expect(card.getAttribute("data-sidebar-parent")).toBe("shelf:working");
      expect(card.textContent).toContain("Upload check lead");
      // Folded: a logo per agent at work and who they are, no lines, so the card keeps its height.
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.querySelectorAll("[data-rubato-model-mark]")).toHaveLength(2);
      expect(toggle.textContent).toContain("Team imgbox");
      expect(card.querySelector("[data-rubato-thread-agent]")).toBeNull();
      const before = screen.router!.state.location.pathname;
      await userEvent.click(toggle);
      await vi.waitFor(() => expect(card.querySelector("[data-rubato-thread-agent]")).not.toBeNull());
      // Unfolded inside the card: the logos are on the lines only; the toggle keeps the words.
      expect(toggle.querySelector("[data-rubato-model-mark]")).toBeNull();
      expect(toggle.textContent).toContain("Team imgbox");
      // The click unfolded the agents and did not open the thread.
      expect(screen.router!.state.location.pathname).toBe(before);
      // Live members only, each with its name and what it last said; silence is not judged.
      const lines = card.querySelector("[data-rubato-thread-agents]")!;
      expect([...lines.querySelectorAll("[data-rubato-thread-agent]")].map((line) => line.getAttribute("data-rubato-thread-agent"))).toEqual([
        "st_verifier",
        "st_owner",
      ]);
      expect(lines.textContent).toContain("Comparing upload screenshots");
      expect(lines.textContent).not.toMatch(/stalled|quiet/i);

      const count = lines.querySelector('[data-rubato-member-work="st_owner"]')!;
      expect(count.textContent).toBe("2");
      expect(lines.textContent).not.toContain("Check iOS startup");
      const height = card.getBoundingClientRect().height;
      await userEvent.click(count);
      await vi.waitFor(() => expect(lines.textContent).toContain("Check iOS startup"));
      expect(lines.textContent).not.toContain("Comparing upload screenshots");
      expect(card.getBoundingClientRect().height).toBe(height);
      expect(screen.router!.state.location.pathname).toBe(before);
      await userEvent.click(card.querySelector('[aria-label="Back to team"]')!);
      await vi.waitFor(() => expect(lines.textContent).toContain("Comparing upload screenshots"));
      await userEvent.click(lines.querySelector('[data-rubato-thread-agent="st_owner"]')!);
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe(`/${ENV}/lead-thread`));
    } finally {
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });

  it("keeps Working visible when the only work is a companion lead", async () => {
    const { screen, restore } = await renderSidebar(true, {}, true);
    try {
      await vi.waitFor(() => {
        const dock = screen.container.querySelector("[data-rubato-working-dock]");
        expect(dock?.textContent).toContain("N:1 member migration");
        expect(screen.container.textContent).not.toContain("No threads yet");
      });
    } finally {
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });

  it("ends Working with the leads a companion started, under its mark, as cards that open the lead", async () => {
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
      const lead = group.querySelector<HTMLElement>("[data-rubato-companion-lead]")!;
      // A card: its project, its status, its title, its team folded, its model's logo in the corner.
      expect(lead.textContent).toContain("rubato-lab");
      expect(lead.textContent).toContain("Working");
      expect(lead.textContent).toContain("N:1 member migration");
      expect(lead.querySelectorAll("[data-rubato-model-mark]")).toHaveLength(2);
      expect(group.textContent).not.toContain("Review is back");
      // Folded, it is as tall as the person's own Working card, team or not.
      const ownCard = working[0]!.querySelector<HTMLElement>('[style*="--sidebar-card-height"]')!;
      expect(lead.getBoundingClientRect().height).toBe(ownCard.getBoundingClientRect().height);

      // Its team unfolds inside it: what the lead last said first, then its agents; one team, no heading.
      const before = screen.router!.state.location.pathname;
      await userEvent.click(lead.querySelector("[data-rubato-thread-agents-toggle]")!);
      await vi.waitFor(() => expect(lead.textContent).toContain("Review is back, fixing two items"));
      expect(lead.querySelector('[data-rubato-thread-agent="st_review"]')!.textContent).toContain("Verdict: REQUEST CHANGES");
      expect(lead.querySelector('[data-rubato-agent-group="migrate"] p')).toBeNull();
      await userEvent.click(lead.querySelector('[data-rubato-member-work="st_review"]')!);
      await vi.waitFor(() => expect(lead.textContent).toContain("Reproduce double tap"));
      expect(lead.textContent).not.toContain("Review is back");
      expect(lead.textContent).not.toContain("Check iOS startup");
      await userEvent.click(lead.querySelector('[aria-label="Back to team"]')!);
      await vi.waitFor(() => expect(lead.textContent).toContain("Review is back"));
      expect(screen.router!.state.location.pathname).toBe(before);
      // The lead's line opens its conversation.
      await userEvent.click(lead.querySelector("[data-rubato-companion-lead-said]")!);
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

  it("draws Working's threads and the companions' leads as two lines or one when the person picks it", async () => {
    for (const density of ["mid", "slim"] as const) {
      const { screen, restore } = await renderSidebar(true, { rubatoWorkingDensity: density, rubatoCompanionDensity: density });
      try {
        await vi.waitFor(() => expect(screen.container.querySelector("[data-rubato-companion-work]")).not.toBeNull());
        const toggle = screen.container.querySelector<HTMLElement>('[data-sidebar-parent="shelf:working"] [data-rubato-thread-agents-toggle]')!;
        const card = toggle.closest<HTMLElement>("[data-sidebar-row]")!;
        expect(card.getAttribute("data-testid")).toBe(density === "slim" ? "sidebar-row-slim" : "sidebar-row-card");
        expect(screen.container.querySelector("[data-rubato-companion-work]")!.getAttribute("data-density")).toBe(density);
        // Folded the same: logos, and on two lines who they are; slim keeps only the logos.
        expect(toggle.querySelectorAll("[data-rubato-model-mark]")).toHaveLength(2);
        expect(toggle.textContent?.includes("Team imgbox")).toBe(density === "mid");
      } finally {
        await screen[Symbol.asyncDispose]();
        restore();
      }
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

it("shows member work on entry, preserves folds and returns from a child to the surface that opened it", async () => {
  const threadId = ThreadId.make("lead-thread");
  const key = scopedThreadKey(scopeThreadRef(ENV, threadId));
  setOpenedInPanel("agents", key, null);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useStatusBoard).mockReturnValue(BOARD);
  const startedAt = new Date(NOW - 360_000).toISOString();
  const common = { startedAt, updatedAt: startedAt, status: "running" } as const;
  const agents = rubatoAgentsFromSessionState({
    speedIndex: null, cache: null,
    teams: [{ teamRunId: "team", name: "Notifications", members: ["st_owner", "st_verifier"], board: null }],
    agents: [
      { ...common, taskId: "st_owner", title: "Mobile links", memberName: "Mina", role: "owner", model: "openai-codex/gpt-6.1-sol", activity: "Checking startup order" },
      { ...common, taskId: "st_verifier", title: "Verify routing", memberName: "Theo", role: "verifier", model: "google/gemini-4-carbon", activity: "Checking the back button" },
      { ...common, taskId: "st_direct", title: "Review copy", model: "google/gemini-4-carbon", activity: "Comparing labels" },
    ],
  });
  vi.mocked(readAgentTranscript).mockImplementation(async ({ taskId }) => ({
    version: taskId, found: true, controllable: true,
    items: taskId === "st_owner" ? [
      { kind: "user", text: "Check notification links", at: NOW - 180_000 },
      { kind: "assistant", text: "I’ll check both platforms.", message: 0, at: NOW - 150_000 },
      { kind: "tool", id: "call", name: "Agent", title: "Agent", itemType: "dynamic_tool_call", input: "{}", output: "started", message: 0, at: NOW - 85_000,
        child: { id: "st_ios", task: "Check iOS startup", model: null, status: "running" } },
    ] : [{ kind: "user", text: "Trace notification delivery", at: NOW - 80_000 }],
  }));
  const screen = await render(
    <div style={{ width: 368, height: 620 }} className="bg-background text-foreground">
      <RubatoAgentsPanel model={deriveAgentPanelModel({ agents })} environmentId={ENV} threadId={threadId} cwd={project.workspaceRoot} />
    </div>,
  );
  const button = (selector: string) => screen.container.querySelector<HTMLButtonElement>(selector)!;
  try {
    const toggle = button('[data-rubato-agent-row] button[aria-expanded]');
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.container.textContent).not.toContain("Finished earlier");
    expect(screen.container.querySelector("footer")?.textContent).toContain("2 members · 3 subagents working");
    await userEvent.click(button('button:has([title="Trace Android links"])'));
    await vi.waitFor(() => expect(readAgentTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "st_android", cwd: project.workspaceRoot }), undefined, true,
    ));
    expect(screen.container.querySelector('[aria-label="Message to this agent"]')).toBeNull();
    await userEvent.click(button('[aria-label="Back to agents"]'));
    await userEvent.click(toggle);
    expect(button('button:has([title="Trace Android links"])')).toBeNull();
    await userEvent.click(button('button[aria-label^="Mina:"]'));
    await vi.waitFor(() => expect(button('[aria-label="Open Check iOS startup"]')).not.toBeNull());
    await userEvent.click(button('[aria-label="Open Check iOS startup"]'));
    await vi.waitFor(() => expect(readAgentTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "st_ios", cwd: project.workspaceRoot }), undefined, true,
    ));
    await userEvent.click(button('[aria-label="Back to member conversation"]'));
    expect(button('[aria-label="Open Check iOS startup"]').getBoundingClientRect().height).toBeGreaterThan(0);
    await userEvent.click(button('[aria-label="Back to agents"]'));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  } finally {
    setOpenedInPanel("agents", key, null);
    await screen[Symbol.asyncDispose]();
  }
});
