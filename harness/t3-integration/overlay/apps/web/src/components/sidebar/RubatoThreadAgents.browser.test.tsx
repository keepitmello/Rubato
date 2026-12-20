// The sidebar's Working section with the agents each thread runs (status-board-edits.mjs): a thread
// whose own turn ended stays in Working while an agent it started is at work, its agents are one row
// of logos under its card until it is unfolded into a line each, a line opens that agent, and the
// setting turns all of it off. The leads a companion started, which the list leaves out, sit at the
// end of Working under their companion while they run.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId, type ServerProvider } from "@t3tools/contracts";
import {
  AGY_CHILD_MODEL_SLUGS, type AgentControlState, type AgentHierarchyNode,
} from "@t3tools/shared/rubatoAgentTranscript";
import { createModelCapabilities } from "@t3tools/shared/model";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { useCompanionAvatar, useCompanionIcon, useRubatoCompanion } from "../../state/rubatoCompanion";
import { __setCompanionWorkForTests } from "../../state/rubatoSidebarCompanionWork";
import { type BoardNode, type StatusBoard, useStatusBoard } from "../../state/rubatoStatusBoard";
import { __setSessionThreadsForTests } from "../../state/rubatoWorkingAgents";
import { messageAgent, readAgentTranscript, setAgentModel, stopAgent } from "../../state/rubatoAgents";
import { IDLE_REFRESH_MS, LIVE_REFRESH_MS, useAgentTranscript } from "../RubatoAgentSession";
import { RubatoAgentsPanel } from "../RubatoAgentsPanel";
import { deriveAgentPanelModel, memberLaunchAgent, rubatoAgentsFromSessionState } from "../rubatoAgentPanelModel";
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

async function renderSidebar(
  workingAgents: boolean,
  settings: Partial<typeof DEFAULT_CLIENT_SETTINGS> = {},
  { companionOnly = false, lead = thread("lead-thread", "Upload check lead"), board = BOARD }:
    { companionOnly?: boolean; lead?: EnvironmentThreadShell; board?: StatusBoard } = {},
) {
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
    launches: new Map([[ENV, new Set(["just-finished", "segno-session", "drawn-session", "pictured-session"])]]),
    origins: new Map([[ENV, new Map([["drawn-session", "drawn"], ["pictured-session", "pictured"]])]]),
    placements: new Map(),
  });
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useProjects).mockReturnValue([project]);
  const justFinished = {
    ...otherLead("just-finished", "Just finished"),
    runtime: null,
    latestRun: { status: "completed", completedAt: new Date().toISOString() } as never,
  };
  vi.mocked(useQuietThreadShells).mockReturnValue(companionOnly ? [segnoLead()] : [
    lead, thread("other", "Unrelated notes"),
    segnoLead(), justFinished, otherLead("drawn-session", "Drawn's errand"), otherLead("pictured-session", "Pictured's errand"),
  ]);
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: scopeThreadRef(ENV, ThreadId.make("other")) });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null, activeThread: null, defaultProjectRef: null, defaultProjectFallbackReady: true,
    handleNewThread: vi.fn(), routeDraftId: null, routeThreadRef: null,
  });
  vi.mocked(useStatusBoard).mockImplementation((environmentId) => (environmentId === null ? null : board));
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

describe("agent logos outside Working", () => {
  const lead = {
    ...makeThreadFixture({
      environmentId: ENV, id: ThreadId.make("lead-thread"), projectId: project.id, title: "Upload check lead",
      modelSelection: { instanceId: "rubato" as never, model: "gemini-4-neon" },
    }),
    runningSubagentCount: 1,
  };
  for (const [name, members, mark = "logo"] of [
    ["one agent after the lead replied", [member("st_solo", { model: "openai-codex/gpt-6.3-astra" })]],
    ["two agents using the same model", [member("st_a", {}), member("st_b", {})]],
    ["an agent with no model yet", [member("st_unknown", { model: null })], "generic"],
    ["only completed agents", []],
  ] as const) {
    it(`shows one logo per live agent for ${name}`, async () => {
      const group = {
        ...BOARD.groups[0]!, kind: "agents" as const, name: null,
        members: [...members, member("st_done", { lifecycle: "ended", turnOpen: false })],
      };
      const { screen, restore } = await renderSidebar(true, { sidebarWorkingShelfEnabled: false }, {
        lead: { ...lead, runningSubagentCount: members.length }, board: { ...BOARD, groups: [group] },
      });
      try {
        const title = screen.getByText(lead.title).first();
        await expect.element(title).toBeVisible();
        const card = title.element().closest("[data-sidebar-row]")!;
        expect(card.getAttribute("data-sidebar-parent")).not.toBe("shelf:working");
        expect(card.querySelectorAll("[data-rubato-model-mark]")).toHaveLength(members.length);
        if (members.length) expect(card.querySelector(`[data-rubato-model-mark="${mark}"]`)).not.toBeNull();
        expect(card.querySelector(".lucide-bot, [data-rubato-thread-agents-toggle]")).toBeNull();
      } finally {
        await screen[Symbol.asyncDispose]();
        restore();
      }
    });
  }

  it("keeps the accessible count without a robot while the board has no matching session", async () => {
    const { screen, restore } = await renderSidebar(true, {}, { lead, board: { ...BOARD, groups: [] } });
    try {
      const title = screen.getByText(lead.title).first();
      await expect.element(title).toBeVisible();
      const card = title.element().closest("[data-sidebar-row]")!;
      expect(card.querySelector('[aria-label="1 subagent running"]')?.textContent).toBe("1");
      expect(card.querySelector(".lucide-bot")).toBeNull();
    } finally {
      await screen[Symbol.asyncDispose]();
      restore();
    }
  });
});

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
    const { screen, restore } = await renderSidebar(true, {}, { companionOnly: true });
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
      expect(box.textContent).not.toContain("Just finished");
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

const piModel = "openai-codex/gpt-6.1-terra";
const piChoice = "anthropic/claude-opus-5-5";
const catalogue = {
  driver: "rubato-pi", instanceId: "rubato", displayName: "Rubato",
  enabled: true, installed: true, status: "ready", auth: { status: "authenticated" },
  models: [
    { slug: piModel, name: "Terra" },
    { slug: piChoice, name: "Opus 5.5" },
    { slug: "agy/main/gemini-4-neon", name: "Neon 4" },
    { slug: "agy/sub/gemini-4-neon", name: "Neon 4 [sub]" },
  ].map((model) => ({
    ...model, isCustom: false, capabilities: createModelCapabilities({
      optionDescriptors: [{
        id: "reasoningEffort", type: "select", label: "Reasoning effort", currentValue: "high",
        options: [{ id: "low", label: "Low" }, { id: "high", label: "High" }],
      }],
    }),
  })),
} as unknown as ServerProvider;

it("controls a nested agent from the panel or a launch card and drills back with drafts and folds intact", async () => {
  await page.viewport(1120, 800);
  const threadId = ThreadId.make("lead-thread");
  const key = scopedThreadKey(scopeThreadRef(ENV, threadId));
  setOpenedInPanel("agents", key, null);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useStatusBoard).mockReturnValue(BOARD);
  vi.mocked(useEnvironmentProviders).mockReturnValue(new Map([[ENV, [catalogue]]]));
  const android = { environmentId: ENV, threadId, cwd: project.workspaceRoot, taskId: "st_android" };
  let control: AgentControlState = {
    model: piModel, effort: "high", status: "idle", runner: "pi", controllable: true, canSetModel: true,
  };
  let iosControl: AgentControlState = {
    model: AGY_CHILD_MODEL_SLUGS[0], effort: "xhigh", runner: "agy", status: "running",
    controllable: true, canSetModel: true,
  };
  let deepAttached = true;
  vi.mocked(messageAgent).mockImplementation(async ({ taskId }) => {
    if (taskId === "st_deep") deepAttached = false;
    else control = { ...control, status: "running" };
    return { outcome: "sent" };
  });
  vi.mocked(stopAgent).mockImplementation(async () => {
    const { pendingModel, pendingEffort, ...current } = control;
    control = {
      ...current, status: "idle", model: pendingModel ?? current.model,
      ...(pendingEffort ? { effort: pendingEffort } : {}),
    };
    return { outcome: "stopped" };
  });
  vi.mocked(setAgentModel).mockImplementation(async ({ taskId }, model, effort) => {
    if (taskId === "st_ios") {
      iosControl = { ...iosControl, model, ...(effort ? { effort } : {}) };
      return { outcome: "updated", model, control: iosControl };
    }
    control = control.status === "running"
      ? { ...control, pendingModel: model, ...(effort ? { pendingEffort: effort } : {}) }
      : { ...control, model, ...(effort ? { effort } : {}) };
    return { outcome: "updated", model, pending: Boolean(control.pendingModel), control };
  });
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
    version: taskId, found: true, controllable: taskId !== "st_deep" || deepAttached,
    ...(taskId === "st_android" ? { control }
      : taskId === "st_deep" ? { control: {
          model: piModel, runner: "pi", status: "idle",
          controllable: deepAttached, canSetModel: false,
        } as const }
      : taskId === "st_ios" ? { control: iosControl } : {}),
    items: taskId === "st_owner" ? [
      { kind: "user", text: "Check notification links", at: NOW - 180_000 },
      { kind: "assistant", text: "I’ll check both platforms.", message: 0, at: NOW - 150_000 },
      { kind: "tool", id: "call", name: "Agent", title: "Agent", itemType: "dynamic_tool_call", input: "{}", output: "started", message: 0, at: NOW - 85_000,
        child: { id: "st_ios", task: "Check iOS startup", model: null, status: "running" } },
    ] : taskId === "st_ios" ? [
      { kind: "user", text: "Trace startup", at: NOW - 80_000 },
      { kind: "tool", id: "deep", name: "Agent", title: "Agent", itemType: "dynamic_tool_call", input: "{}", output: "started", message: 0, at: NOW - 55_000,
        child: { id: "st_deep", task: "Audit cold start", model: null, status: "completed" } },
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
    const field = page.getByRole("textbox", { name: "Message to this agent" });
    await expect.element(field).toBeVisible();
    // The board says running, but the agent itself is idle.
    expect(button('[aria-label="Stop generation"]')).toBeNull();
    const picker = () => button("[data-chat-provider-model-picker]");
    await userEvent.click(picker());
    const popup = () => document.querySelector("[data-model-picker-content]");
    const pick = async (name: string) => {
      await vi.waitFor(() => expect(popup()?.textContent).toContain(name));
      const row = [...popup()!.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent?.includes(name));
      expect(row, popup()?.textContent ?? "Picker closed").toBeDefined();
      await userEvent.click(row!);
    };
    await pick("Opus 5.5");
    expect(popup()?.textContent).not.toContain("Neon");
    await vi.waitFor(() => expect(setAgentModel).toHaveBeenCalledWith(android, piChoice, "high"));
    await page.getByText("Low", { exact: true }).click();
    await vi.waitFor(() => expect(setAgentModel).toHaveBeenCalledWith(android, piChoice, "low"));
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.container.textContent).toContain("opus-5-5 · low"));
    await field.fill("Please continue");
    await userEvent.click(button('[aria-label="Submit message"]'));
    await vi.waitFor(() => expect(messageAgent).toHaveBeenCalledWith(android, "Please continue"));
    await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
    await userEvent.click(picker());
    await pick("Terra");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Model change will apply after the current turn.")).toBeVisible();
    expect(screen.container.textContent).toContain("opus-5-5 · low");
    await userEvent.click(button('[aria-label="Stop generation"]'));
    await vi.waitFor(() => expect(stopAgent).toHaveBeenCalledWith(android));
    await vi.waitFor(() => expect(screen.container.textContent).toContain("gpt-6.1-terra · low"));
    expect(screen.container.textContent).not.toContain("Model change will apply");
    await userEvent.click(button('[aria-label="Back to agents"]'));
    await userEvent.click(toggle);
    expect(button('button:has([title="Trace Android links"])')).toBeNull();
    await userEvent.click(button('button[aria-label^="Mina:"]'));
    await vi.waitFor(() => expect(button('[aria-label="Open Check iOS startup"]')).not.toBeNull());
    await userEvent.click(button('[aria-label="Open Check iOS startup"]'));
    await vi.waitFor(() => expect(readAgentTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "st_ios", cwd: project.workspaceRoot }), undefined, true,
    ));
    await expect.element(field).toBeVisible();
    await field.fill("Keep this draft");
    const panel = screen.container.firstElementChild as HTMLElement;
    for (const width of [300, 368]) {
      panel.style.width = `${width}px`;
      const rect = panel.getBoundingClientRect();
      const stop = button('[aria-label="Stop generation"]').getBoundingClientRect();
      expect(picker().getBoundingClientRect().right).toBeLessThanOrEqual(stop.left);
      expect(stop.right).toBeLessThanOrEqual(rect.right);
      expect(stop.bottom).toBeLessThanOrEqual(rect.bottom);
    }
    await userEvent.click(picker());
    vi.mocked(setAgentModel).mockRejectedValueOnce(new Error("Model unavailable"));
    await pick("Gemini 4 Carbon");
    expect(popup()?.textContent).not.toContain("Opus");
    await userEvent.keyboard("{Escape}");
    expect(setAgentModel).toHaveBeenCalledWith({ ...android, taskId: "st_ios" }, AGY_CHILD_MODEL_SLUGS[1], "high");
    await expect.element(page.getByText("Model unavailable")).toBeVisible();
    await userEvent.click(picker());
    await pick("Gemini 4 Carbon");
    await vi.waitFor(() => expect(screen.container.textContent).toContain("gemini-4-carbon · high"));
    expect(document.querySelector('[data-effort-level="Extra High"]')).toBeNull();
    await page.getByText("Low", { exact: true }).click();
    await userEvent.keyboard("{Escape}");
    expect(setAgentModel).toHaveBeenCalledWith({ ...android, taskId: "st_ios" }, AGY_CHILD_MODEL_SLUGS[1], "low");
    expect(screen.container.textContent).not.toContain("Model unavailable");
    await userEvent.click(button('[aria-label="Open Audit cold start"]'));
    await expect.element(field).toBeVisible();
    const deepest = field.element().closest("form")!;
    expect(deepest.querySelector("[data-chat-provider-model-picker]")).toBeNull();
    await field.fill("One more check");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(messageAgent).toHaveBeenCalledWith(
      { ...android, taskId: "st_deep" }, "One more check",
    ));
    const notice = page.getByText("The conversation that started this agent has ended; read only.");
    await expect.element(notice).toBeVisible();
    expect(getComputedStyle(notice.element()).paddingBottom).toBe("12px");
    expect(notice.element().getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(screen.container.getBoundingClientRect().bottom + 1);
    expect(notice.element().parentElement?.querySelector("textarea")).toBeNull();
    await userEvent.click(button('[aria-label="Back to member conversation"]'));
    await expect.element(field).toHaveValue("Keep this draft");
    await userEvent.click(button('[aria-label="Back to member conversation"]'));
    expect(button('[aria-label="Open Check iOS startup"]').getBoundingClientRect().height).toBeGreaterThan(0);
    await userEvent.click(button('[aria-label="Back to agents"]'));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  } finally {
    setOpenedInPanel("agents", key, null);
    await screen[Symbol.asyncDispose]();
  }
}, 20_000);

it.each([300, 368])("navigates the work flow without leaving hidden conversations at %ipx", async (width) => {
  await page.viewport(1120, 800);
  const threadId = ThreadId.make(`flow-${width}`);
  const key = scopedThreadKey(scopeThreadRef(ENV, threadId));
  const owner = memberLaunchAgent({ id: "st_owner", task: "Mobile links", status: "running", model: piModel });
  const nodes: AgentHierarchyNode[] = [
    { id: "home", parentId: null, kind: "companion", label: "Segno", threadId: "home-thread" },
    { id: "lead", parentId: "home", kind: "lead", label: "Lead", threadId },
    { id: "owner", parentId: "lead", kind: "agent", label: "Mina", role: "owner", taskId: owner.id },
    { id: "ios", parentId: "owner", kind: "agent", label: "Check iOS startup", taskId: "st_ios" },
    { id: "android", parentId: "owner", kind: "agent", label: "Trace Android links", taskId: "st_android" },
    { id: "deep", parentId: "ios", kind: "agent", label: "Audit cold start", taskId: "st_deep", model: piModel, status: "completed" },
  ];
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useStatusBoard).mockReturnValue(BOARD);
  vi.mocked(readAgentTranscript).mockImplementation(async ({ taskId }) => ({
    version: taskId, found: true, controllable: false,
    contextUsage: { usedTokens: 7300, contextWindow: 10000, percent: 73 },
    hierarchy: { currentId: nodes.find((node) => node.taskId === taskId)!.id, nodes },
    items: taskId === owner.id ? [
      { kind: "user", text: "Trace notification links", at: NOW - 100_000 },
      { kind: "tool", id: "call", name: "Agent", title: "Agent", itemType: "dynamic_tool_call",
        input: "{}", output: "started", message: 0, at: NOW - 85_000,
        child: { id: "st_ios", task: "Check iOS startup", model: null, status: "running" } },
    ] : [{ kind: "user", text: `Conversation for ${taskId}`, at: NOW - 80_000 }],
  }));
  const screen = await render(
    <div style={{ width, height: 620 }} className="bg-background text-foreground">
      <RubatoAgentsPanel model={deriveAgentPanelModel({ agents: [owner] })}
        environmentId={ENV} threadId={threadId} cwd={project.workspaceRoot} />
    </div>,
  );
  const panel = screen.container.firstElementChild as HTMLElement;
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const flow = button("Work flow");
  const checkBounds = (element: Element) => {
    const box = element.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    expect(box.width).toBeGreaterThan(0);
    expect(box.left).toBeGreaterThanOrEqual(bounds.left - 1);
    expect(box.right).toBeLessThanOrEqual(bounds.right + 1);
  };
  try {
    const row = page.getByRole("button", { name: /^Mobile links: open conversation/ });
    await row.click();
    await button("Open Check iOS startup").click();
    await expect.element(button("Mina")).toBeVisible();
    // The same owner is still the panel's root. This jump must dismiss its recursive child.
    await button("Mina").click();
    await expect.element(button("Open Check iOS startup")).toBeVisible();
    expect(panel.querySelector('[aria-label="Back to member conversation"]')).toBeNull();
    await button("Open Check iOS startup").click();
    await expect.element(button("Next sibling")).toBeVisible();
    const header = flow.element().parentElement!;
    expect(header.textContent).toContain("MinaCheck iOS startup");
    expect(header.textContent).toContain("1/2");
    for (const name of ["Mina", "Previous sibling", "Next sibling", "Work flow"]) {
      checkBounds(button(name).element());
    }
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
    expect(panel.textContent).not.toMatch(/context usage|73%|7,?300/i);
    await button("Next sibling").click();
    await expect.element(page.getByText("Conversation for st_android")).toBeVisible();
    expect(flow.element().parentElement!.textContent).toContain("2/2");
    expect(panel.querySelector('[aria-label="Back to member conversation"]')).toBeNull();
    await flow.click();
    const dialog = page.getByRole("dialog", { name: "Work flow" });
    await expect.element(dialog).toBeVisible();
    checkBounds(dialog.element());
    expect(dialog.element().querySelector('[aria-current="true"]')?.textContent).toContain("Trace Android links");
    expect(dialog.element().textContent).not.toMatch(/context usage|73%|7,?300/i);
    await dialog.getByRole("button", { name: /Audit cold start/ }).click();
    await expect.element(page.getByText("Conversation for st_deep")).toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(button("Check iOS startup")).toBeVisible();
    await flow.click();
    await dialog.getByRole("button", { name: /^Lead/ }).click();
    await expect.element(row).toBeVisible();
    expect(panel.querySelector('[aria-label="Work flow"]')).toBeNull();
  } finally {
    setOpenedInPanel("agents", key, null);
    await screen[Symbol.asyncDispose]();
  }
}, 20_000);

it("resumes live reads after an idle agent is woken remotely, even with an unchanged file", async () => {
  const target = { environmentId: ENV, threadId: "lead", cwd: project.workspaceRoot, taskId: "st_idle" };
  let running = false;
  const read = vi.mocked(readAgentTranscript).mockClear().mockImplementation(async (_, version, live) => ({
    found: true, version: "v1", controllable: true, unchanged: Boolean(version),
    control: {
      model: piModel, runner: "pi", status: running ? "running" : "idle",
      controllable: true, canSetModel: false,
    },
    ...(live ? { writing: [{ kind: "assistant" as const, text: "Live answer", message: 0, writing: true }] } : {}),
  }));
  function Probe() {
    const transcript = useAgentTranscript(target, false, "idle");
    return <span>{transcript.items.at(-1)?.kind}</span>;
  }
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  try {
    const screen = await render(<Probe />, { router: false });
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(IDLE_REFRESH_MS - 1); });
      expect(read).toHaveBeenLastCalledWith(target, "v1", false);
      running = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(read).toHaveBeenLastCalledWith(target, "v1", true);
      expect(screen.container.textContent).toBe("assistant");
      const count = read.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS); });
      expect(read).toHaveBeenCalledTimes(count + 1);
    } finally {
      await screen[Symbol.asyncDispose]();
    }
    const count = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(IDLE_REFRESH_MS);
    expect(read).toHaveBeenCalledTimes(count);
  } finally {
    vi.useRealTimers();
  }
});
