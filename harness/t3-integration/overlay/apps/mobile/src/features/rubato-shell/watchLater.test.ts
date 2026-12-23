import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import { expect, it } from "vite-plus/test";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListItems, buildThreadListRowItems, threadListRowsAreEqual } from "../threads/threadList";
import { NO_SNOOZE_SHELF } from "../threads/threadList";
import { watchLaterCopy } from "./watchLaterCopy";
import { withCompanionWork } from "./workingAgentsModel";

const environmentId = EnvironmentId.make("mac");
const projectId = ProjectId.make("p");
const make = (title: string) => makeThreadShellFixture({ environmentId, projectId, id: ThreadId.make(title), title });
const saved = { ...make("saved"), watchLater: true };
const now = "2026-06-02T00:00:00.000Z";
const input = {
  environmentId, now, searchQuery: "", snoozeEnvironmentIds: NO_SNOOZE_SHELF,
  threads: [
    { ...make("legacy"), snoozedUntil: "2026-06-03T00:00:00.000Z" },
    { ...make("pinned"), pinnedAt: now }, saved,
    { ...make("settled"), settledOverride: "settled" as const },
    { ...make("archived"), watchLater: true, archivedAt: now },
    { ...make("remote"), watchLater: true, environmentId: EnvironmentId.make("other") },
  ],
};
const layout = buildThreadListItems(input);
const rows = (expanded = false) => buildThreadListRowItems({
  ...layout, pendingTasks: [], watchLaterExpanded: expanded, settledShelfExpanded: true,
});
const labels = (items: ReturnType<typeof rows>) => items.map((row) =>
  row.type === "list-thread" ? row.item.thread.title : row.type,
);

it("places the closed drawer above pins, with old snoozes accessible and companion work before settled", () => {
  expect(rows()[0]).toMatchObject({ type: "watch-later", count: 1, expanded: false });
  expect(labels(rows())).toEqual(["watch-later", "pinned", "legacy", "list-settled-shelf", "settled"]);
  const list = withCompanionWork(rows(), 1);
  expect(list.map((row) => row.type)).toEqual([
    "watch-later", "list-thread", "list-thread", "rubato-companion-work",
    "list-settled-shelf", "list-thread",
  ]);
});

it("uses single-line folder rows, ending the rail only on the last saved thread", () => {
  expect(labels(rows(true))).toEqual(["watch-later", "saved", "pinned", "legacy", "list-settled-shelf", "settled"]);
  expect(threadListRowsAreEqual(rows()[0]!, rows(true)[0]!)).toBe(false);
  const expanded = buildThreadListRowItems({
    ...layout, watchLaterThreads: [saved, { ...make("second"), watchLater: true }],
    pendingTasks: [], watchLaterExpanded: true,
  });
  expect(expanded.slice(1, 4)).toMatchObject([
    { item: { variant: "folder", groupEnd: false, snoozed: false } },
    { item: { variant: "folder", groupEnd: true, snoozed: false } },
    { item: { variant: "card", pinned: true } },
  ]);
  expect(threadListRowsAreEqual(rows(true)[1]!, expanded[1]!)).toBe(false);
});

it("search reaches saved threads while project filters still limit membership", () => {
  const search = buildThreadListItems({ ...input, searchQuery: "saved" });
  expect(search.items.map((item) => item.thread)).toEqual([saved]);
  const other = buildThreadListItems({ ...input, projectRefs: [{ environmentId, projectId: ProjectId.make("other") }] });
  expect(buildThreadListRowItems({ ...other, pendingTasks: [] })).toEqual([]);
});

it("uses the active app language for captions missing from the pinned GT catalog", () => {
  const ko = watchLaterCopy("ko-KR");
  for (const key of ["Watch Later", "Later", "Projects shown", "Unsettle"] as const) {
    expect(ko(key)).toBe(dictionary.exact[key]);
  }
  expect(ko("Unsave")).toMatch(/[가-힣]/);
  expect(watchLaterCopy("en")("Watch Later")).toBe("Watch Later");
});
