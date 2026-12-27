import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
import { toggleThreadGroupCollapse } from "@t3tools/client-runtime/state/thread-groups";
import { MOBILE_DEFAULT_STORED_LAYOUT, resolveSidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { makeRawThreadShell, makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListItems, buildThreadListRowItems } from "../threads/threadList";
import { visibleThreadList } from "./threadListVisibilityModel";

const environmentId = EnvironmentId.make("mac");
const projectId = ProjectId.make("lab");
const now = "2026-06-02T00:00:00.000Z";
const group = { id: "omo", name: "omo" };
const { modelSelection } = makeRawThreadShell({});
const thread = (title: string, remoteWorking = false) =>
  makeThreadShellFixture({ environmentId, projectId, id: ThreadId.make(title), title, remoteWorking, modelSelection });
const done = { ...thread("branding"), group };
const running = { ...thread("analysis", true), group };
const single = thread("standalone", true);
const archived = { ...thread("archived", true), group, archivedAt: now };
const settled = { ...thread("settled", true), group, settledOverride: "settled" as const };
const saved = { ...thread("saved", true), group, watchLater: true };
const input = { environmentId, now, workingShelfEnabled: true, threads: [done, single, running, archived, settled] };
const names = (threads: readonly { title: string }[]) => threads.map((t) => t.title).sort();

it("phone: the first frame and the refreshed list both keep settled, archived and companion rows out of active", () => {
  const lead = { ...running, id: ThreadId.make("import:pi:lead"), source: { ...running.source, rubatoListRole: "companion" as const } };
  const room = { ...single, id: ThreadId.make("import:agy:room"), source: { ...single.source, rubatoListRole: "room" as const } };
  const threads = [single, archived, settled, room, lead];
  for (const launches of [new Map(), new Map([[environmentId, new Set(["lead"])]])]) {
    const visible = visibleThreadList(threads, {
      launches, placements: new Map(), origins: new Map(), checked: new Map(),
    }, false, new Set(), true);
    const build = (settledShelfExpanded: boolean) => buildThreadListItems({
      ...input, threads: visible.threads, workingOnly: false, searchQuery: "", settledShelfExpanded,
      toggledGroupKeys: new Set(toggleThreadGroupCollapse([], "settled", group.id)),
    });
    expect(build(false).items.map((row) => row.thread)).toEqual([single]);
    expect(build(true).items.map((row) => row.thread)).toEqual([single, settled]);
  }
});

it("desktop: only ungrouped work goes to Working, even during a projected drop", () => {
  const result = partitionThreadList({ ...input, workingPlacement: "standalone" });
  expect(names(result.activeThreads)).toEqual(["analysis", "branding"]);
  expect(result.workingThreads).toEqual([single]);
  expect(result.settledThreads).toEqual([settled]);
  const dropped = partitionThreadList({
    ...input, workingPlacement: "standalone",
    overrideThread: (t) => t === single ? { section: "working", thread: { ...t, group } } : null,
  });
  expect(dropped.workingThreads).toEqual([]);
  expect(names(dropped.activeThreads)).toEqual(["analysis", "branding", "standalone"]);
});

it.each(["standalone", "inline"] as const)("preserves pin inheritance and parking (%s)", (workingPlacement) => {
  const pinned = { ...done, pinnedAt: now };
  const snoozed = { ...thread("snoozed", true), group, snoozedUntil: "2026-06-03T00:00:00.000Z" };
  const result = partitionThreadList({
    ...input, workingPlacement, threads: [pinned, running, snoozed, archived, settled, saved],
    overrideThread: (t) => t === saved ? { section: "snoozed", thread: t } : null,
  });
  expect(names(result.pinnedThreads)).toEqual(["analysis", "branding"]);
  expect(names(result.snoozedThreads)).toEqual(["saved", "snoozed"]);
  expect(result.settledThreads).toEqual([settled]);
  expect(result.activeThreads).toEqual([]);
  expect(result.workingThreads).toEqual([]);
});

it.each([true, false])("phone: filter keeps the heading, baseline group and drawer survive reset (automatic=%s)", (workingShelfEnabled) => {
  const build = (workingOnly: boolean) => buildThreadListItems({
    ...input, workingShelfEnabled, workingOnly, searchQuery: "", threads: [...input.threads, saved],
    settledShelfExpanded: false, unloadedSettledCount: 2,
  });
  const all = build(false);
  expect(all.liveCount).toBe(2);
  expect(all.watchLaterThreads).toEqual([saved]);
  expect(all.workingShelfHeaderIndex).toBeNull();
  expect(all.groupHeadings?.map(({ heading }) => [heading.section, heading.count])).toEqual([["active", 2]]);
  expect(all.items.map(({ thread }) => thread.group?.id)).toEqual([group.id, group.id, undefined]);
  expect(all.items.map(({ groupEnd }) => Boolean(groupEnd))).toEqual([false, true, false]);
  const filtered = build(true);
  expect(filtered.liveCount).toBe(2);
  expect(filtered.groupHeadings?.[0]?.heading.count).toBe(1);
  expect(filtered.items.map(({ thread }) => thread.title)).toEqual(["analysis", "standalone"]);
  expect(buildThreadListRowItems({ ...filtered, pendingTasks: [] }).map((row) => row.type))
    .toEqual(["list-group", "list-thread", "list-thread"]);
  expect(build(false)).toEqual(all);
});

it("phone: only visible work in scope counts, including pinned work; search still finds idle rows", () => {
  const scoped = {
    ...input, workingOnly: true, projectRefs: [{ environmentId, projectId }],
    threads: [{ ...running, pinnedAt: now }, done, { ...single, projectId: ProjectId.make("other") }],
  };
  const filtered = buildThreadListItems({ ...scoped, searchQuery: "" });
  expect(filtered.liveCount).toBe(1);
  expect(filtered.items.map((row) => row.pinned)).toEqual([true]);
  expect(buildThreadListItems({ ...scoped, searchQuery: "branding" }).items.map((row) => row.thread)).toEqual([done]);
});

it("phone: the default keeps the provider beside time and leaves the title line free", () => {
  const layout = resolveSidebarRowLayout({}, MOBILE_DEFAULT_STORED_LAYOUT);
  expect(layout.top.map((token) => token.id)).toEqual(["projectIcon", "projectName", "spacer", "pullRequest", "agents", "time"]);
  expect(layout.middle.map((token) => token.id)).toEqual(["title"]);
  expect(layout.bottom).toEqual([]);
});
