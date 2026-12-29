import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { workingAgentGroups } from "./rubatoWorkingAgents.ts";

import {
  COMPANION_IDLE_TTL_MS,
  companionLeadGroups,
  delegatedCompanionWork,
  hiddenCompanionWork,
  leadEndStatus,
  leadSaid,
  resolveCompanionThreadState,
  withoutCompanionWorkThreads,
} from "./rubatoCompanionWorkThreads.ts";

it("hides only registered work on the Mac that launched it, without changing thread data", () => {
  const work = { environmentId: "mac", id: "import:rubato:engine:lead" };
  const otherMac = { ...work, environmentId: "other" };
  const ownImport = { ...work, id: "import:rubato:engine:personal" };
  const ownThread = { ...work, id: "personal:lead" };
  const threads = [work, otherMac, ownImport, ownThread];
  const launches = new Map([["mac", new Set(["lead"])]]);
  expect(withoutCompanionWorkThreads(threads, launches, false)).toEqual([otherMac, ownImport, ownThread]);
  expect(withoutCompanionWorkThreads(threads, launches, true)).toBe(threads);
  expect(withoutCompanionWorkThreads(threads, new Map(), false)).toBe(threads);
});

it("shows promoted companion threads in the ordinary list and hides threads moved back to a companion", () => {
  const work = { environmentId: "mac", id: "import:rubato:engine:lead1" };
  const hidden = { environmentId: "mac", id: "import:rubato:engine:lead2" };
  const ordinary = { environmentId: "mac", id: "import:rubato:engine:personal" };
  const threads = [work, hidden, ordinary];
  const launches = new Map([["mac", new Set(["lead1", "lead2"])]]);
  const placements = new Map([
    [
      "mac",
      {
        lead1: { mode: "ordinary" as const, companionId: "segno" },
        lead2: { mode: "companion" as const, companionId: "other" },
      },
    ],
  ]);
  expect(withoutCompanionWorkThreads(threads, launches, false, placements)).toEqual([work, ordinary]);
  expect(resolveCompanionThreadState("lead1", "segno", placements.get("mac"))).toEqual({
    isCompanionWork: true,
    promoted: true,
    companionId: "segno",
  });
  expect(resolveCompanionThreadState("lead2", "segno", placements.get("mac"))).toEqual({
    isCompanionWork: true,
    promoted: false,
    companionId: "other",
  });
});

const store = (launched: string[], extra: Partial<Parameters<typeof hiddenCompanionWork>[1]> = {}) => ({
  launches: new Map([["mac", new Set(launched)]]),
  origins: new Map<string, ReadonlyMap<string, string>>(),
  placements: new Map(),
  ...extra,
});

it("hands the hidden work to the Working section with its companion, and nothing when work is listed", () => {
  const segno = { environmentId: "mac", id: "import:rubato:engine:lead1" };
  const rua = { environmentId: "mac", id: "import:rubato:engine:lead2" };
  const promoted = { environmentId: "mac", id: "import:rubato:engine:lead3" };
  const room = { environmentId: "mac", id: "import:rubato:engine:room" };
  const own = { environmentId: "mac", id: "personal" };
  const work = store(["lead1", "lead2", "lead3", "room"], {
    origins: new Map([["mac", new Map([["lead2", "rua"]])]]),
    placements: new Map([["mac", { lead3: { mode: "ordinary" as const, companionId: "segno" } }]]),
  });
  const threads = [segno, rua, promoted, room, own];
  expect(hiddenCompanionWork(threads, work, false, new Set([room.id]))).toEqual([
    { thread: segno, companionId: "segno" },
    { thread: rua, companionId: "rua" },
  ]);
  expect(hiddenCompanionWork(threads, work, true, new Set())).toEqual([]);
});

const lead = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  environmentId: "mac",
  createdAt: "2026-12-06T07:00:00.000Z",
  archivedAt: null as string | null,
  runtime: { status: "idle" } as { status: string } | null,
  latestRun: null as { status: string } | null,
  source: { latestVisibleMessage: null },
  ...extra,
});
const running = { status: "running" };
const companions = [{ id: "segno", title: "Segno" }, { id: "rua", title: "Rua" }];

it("groups the leads at work by companion in the companions' order, newest first", () => {
  const groups = companionLeadGroups(
    [
      { thread: lead("rua-lead", { runtime: running }), companionId: "rua" },
      { thread: lead("older", { runtime: running, createdAt: "2026-12-06T06:00:00.000Z" }), companionId: "segno" },
      { thread: lead("newer", { latestRun: running, createdAt: "2026-12-06T08:00:00.000Z" }), companionId: "segno" },
      { thread: lead("gone-lead", { runtime: running }), companionId: "gone" },
    ],
    () => [],
    companions,
  );
  expect(groups.map((group) => [group.companion.title, group.leads.map((item) => item.thread.id)])).toEqual([
    ["Segno", ["newer", "older"]],
    ["Rua", ["rua-lead"]],
    ["gone", ["gone-lead"]],
  ]);
  expect(groups[2]!.companion).toEqual({ id: "gone", title: "gone", environmentId: "mac" });
});

it("keeps each Mac's companions apart, even under one id", () => {
  const groups = companionLeadGroups(
    [
      { thread: lead("home-lead", { runtime: running }), companionId: "segno" },
      { thread: lead("office-lead", { runtime: running, environmentId: "office" }), companionId: "segno" },
    ],
    () => [],
    [
      { id: "segno", title: "Segno", environmentId: "mac" },
      { id: "segno", title: "Office Segno", environmentId: "office" },
    ],
  );
  expect(groups.map((group) => [group.companion.title, group.companion.environmentId, group.leads.map((item) => item.thread.id)])).toEqual([
    ["Segno", "mac", ["home-lead"]],
    ["Office Segno", "office", ["office-lead"]],
  ]);
});

it("keeps a resting lead while an agent it started works, drops stale (>24h) or archived ones", () => {
  const now = Date.parse("2026-12-08T10:00:00.000Z");
  const groups = companionLeadGroups(
    [
      { thread: lead("resting-with-team"), companionId: "segno" },
      { thread: lead("finished", { latestRun: { status: "completed" } }), companionId: "segno" },
      { thread: lead("archived", { runtime: running, archivedAt: "2026-12-06T09:00:00.000Z" }), companionId: "segno" },
    ],
    (thread) => (thread.id === "resting-with-team" ? ["st_owner"] : []),
    companions,
    { now },
  );
  expect(groups.map((group) => group.leads.map((item) => [item.thread.id, item.agents]))).toEqual([
    [["resting-with-team", ["st_owner"]]],
  ]);
});

it("keeps recently idle leads (<=24h), shows first 3 directly and folds the rest, and honors manual dismissal + wake-up", () => {
  const now = Date.parse("2026-12-10T12:00:00.000Z");
  const hoursAgo = (hours: number) => DateTime.formatIso(DateTime.makeUnsafe(now - hours * 60 * 60 * 1000));
  const work = [
    { thread: lead("import:rubato:e:active-1", { runtime: running, createdAt: hoursAgo(2) }), companionId: "segno" },
    { thread: lead("import:rubato:e:idle-1", { latestRun: { status: "completed", completedAt: hoursAgo(1) }, createdAt: hoursAgo(3) }), companionId: "segno" },
    { thread: lead("import:rubato:e:idle-2", { latestRun: { status: "failed", completedAt: hoursAgo(2) }, createdAt: hoursAgo(4) }), companionId: "segno" },
    { thread: lead("import:rubato:e:idle-3", { latestRun: { status: "interrupted", completedAt: hoursAgo(3) }, createdAt: hoursAgo(5) }), companionId: "segno" },
    { thread: lead("import:rubato:e:idle-4", { latestRun: { status: "completed", completedAt: hoursAgo(4) }, createdAt: hoursAgo(6) }), companionId: "segno" },
    { thread: lead("import:rubato:e:idle-5", { latestRun: { status: "completed", completedAt: hoursAgo(5) }, createdAt: hoursAgo(7) }), companionId: "segno" },
    { thread: lead("import:rubato:e:expired", { latestRun: { status: "completed", completedAt: DateTime.formatIso(DateTime.makeUnsafe(now - COMPANION_IDLE_TTL_MS - 1_000)) }, createdAt: hoursAgo(30) }), companionId: "segno" },
    { thread: lead("import:rubato:e:dismissed-still-idle", { latestRun: { status: "completed", completedAt: hoursAgo(2) }, createdAt: hoursAgo(4) }), companionId: "segno" },
    { thread: lead("import:rubato:e:dismissed-then-ran-again", { latestRun: { status: "completed", completedAt: hoursAgo(0.5) }, createdAt: hoursAgo(6) }), companionId: "segno" },
    { thread: lead("import:rubato:e:dismissed-now-active", { runtime: running, createdAt: hoursAgo(6) }), companionId: "segno" },
  ];
  const dismissedByEnvironment = new Map([
    [
      "mac",
      {
        "dismissed-still-idle": Date.parse(hoursAgo(1.5)),
        "dismissed-then-ran-again": Date.parse(hoursAgo(1)),
        "dismissed-now-active": Date.parse(hoursAgo(1)),
      },
    ],
  ]);
  const [group] = companionLeadGroups(work, () => [], companions, { now, dismissedByEnvironment });
  expect(group).toBeDefined();
  // Active leads first, then first 3 idle leads (dismissed-then-ran-again is newest at 0.5h ago!).
  expect(group!.visibleLeads.map((item) => [item.thread.id.split(":").at(-1), item.active])).toEqual([
    ["active-1", true],
    ["dismissed-now-active", true],
    ["dismissed-then-ran-again", false],
    ["idle-1", false],
    ["idle-2", false],
  ]);
  // Remaining 3 idle leads within 24h fold into overflowIdleLeads; expired & dismissed-still-idle are dropped.
  expect(group!.overflowIdleLeads.map((item) => item.thread.id.split(":").at(-1))).toEqual([
    "idle-3",
    "idle-4",
    "idle-5",
  ]);
  expect(group!.idleCount).toBe(6);
  expect(leadEndStatus({ latestRun: { status: "failed" } })).toBe("failed");
  expect(leadEndStatus({ latestRun: { status: "interrupted" } })).toBe("stopped");
  expect(leadEndStatus({ latestRun: { status: "completed" } })).toBe("completed");
});

it("reads the first line of the lead's latest reply without Markdown marks", () => {
  const said = (role: string, text: string) => leadSaid({ source: { latestVisibleMessage: { role, text } } });
  expect(said("assistant", "\n## **Review done.** Fixing `two` items\nmore")).toBe("Review done. Fixing two items");
  expect(said("assistant", "- first point")).toBe("first point");
  expect(said("user", "the brief")).toBeNull();
});

it("puts a team's members together, teams before the plain subagents", () => {
  const agent = (id: string, team: string | null) => ({ id, hostSessionId: "s", name: id, team, model: null, doing: null, cwd: null });
  const groups = workingAgentGroups([agent("solo1", null), agent("owner", "imgbox"), agent("review", "imgbox"), agent("x", "docs")]);
  expect(groups.map((group) => [group.team, group.agents.map((item) => item.id)])).toEqual([
    ["imgbox", ["owner", "review"]],
    ["docs", ["x"]],
    [null, ["solo1"]],
  ]);
});

it("groups peer work by the source companion but looks up its team by the target thread", () => {
  const room = { environmentId: "mac", threadId: "room", companionId: "segno" };
  const vm = { ...lead("mcp:launch:child"), environmentId: "vm", delegatedFrom: room };
  const work = delegatedCompanionWork([vm, { ...vm, delegatedFrom: { ...room, environmentId: "elsewhere" } }], [room]);
  const groups = companionLeadGroups(work, (thread) => thread.environmentId === "vm" ? ["owner"] : [], [
    { id: "segno", title: "Other", environmentId: "vm" }, { id: "segno", title: "Segno", environmentId: "mac" },
  ]);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.companion).toMatchObject({ title: "Segno", environmentId: "mac" });
  expect(groups[0]?.leads).toMatchObject([{ thread: vm, agents: ["owner"] }]);
});
