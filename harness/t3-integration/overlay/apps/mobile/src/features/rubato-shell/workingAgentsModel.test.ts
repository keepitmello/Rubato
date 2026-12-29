import { describe, expect, it } from "vite-plus/test";
import { type WorkingAgent, workingAgentsBySession, workingMember } from "@t3tools/shared/rubatoWorkingAgents";

import {
  companionIconSvg,
  createWorkingBoardReader,
  dismissalBatches,
  reconcileWorkingAgentRows,
  selectWorkingAgentRows,
  withCompanionWork,
  workingFilterCount,
  workingInspection,
} from "./workingAgentsModel";

const thread = (key: string) => ({ type: "list-thread", key });
const shelf = (type: string, count = 1) => ({ type, key: type, count, expanded: true, disabled: false });

it("uses each Mac's last board version without losing rows when nothing changed", async () => {
  const read = createWorkingBoardReader();
  const node = { lifecycle: "live", turnOpen: true, model: null, task: null, narration: null, pendingTool: null };
  const groups = [{ kind: "agents", members: [{ ...node, open: { hostSessionId: "s", agentId: "a" } }] }];
  const first = await read("mac", async version => {
    expect(version).toBeUndefined();
    return { version: "one", groups };
  });
  expect(first.get("s")?.[0]?.id).toBe("a");
  await read("pc", async version => {
    expect(version).toBeUndefined();
    return { version: "other", groups: [] };
  });
  expect(await read("mac", async version => {
    expect(version).toBe("one");
    return { version: "one", unchanged: true };
  })).toBe(first);
  expect((await read("mac", async () => ({ version: "two", groups: [] }))).size).toBe(0);
  // A host without version support always returns a full answer.
  expect((await read("mac", async () => ({ groups }))).get("s")?.[0]?.id).toBe("a");
  await read("mac", async version => {
    expect(version).toBeUndefined();
    return { groups: [] };
  });
});

it("a board change only replaces the affected thread roster and matching lead shelf", () => {
  const base: WorkingAgent = { id: "a", hostSessionId: "s", team: null, name: null, model: null, doing: "read", cwd: null };
  const board = (ordinary: string, lead: string) => new Map<string, readonly WorkingAgent[]>([
    ["mac/ordinary", [{ ...base, doing: ordinary }]],
    ["mac/lead", [{ ...base, children: [{ ...base, id: "child", doing: lead }] }]],
  ]);
  let rows: ReadonlyMap<string, readonly WorkingAgent[]> = board("read", "poll");
  const readShelf = selectWorkingAgentRows(["mac/lead"], () => rows);
  const readEmpty = selectWorkingAgentRows([], () => rows);
  const first = rows;
  const shelf = readShelf();
  const empty = readEmpty();
  expect(reconcileWorkingAgentRows(rows, board("read", "poll"))).toBe(rows);
  rows = reconcileWorkingAgentRows(rows, board("write", "poll"));
  expect(rows.get("mac/ordinary")).not.toBe(first.get("mac/ordinary"));
  expect(rows.get("mac/lead")).toBe(first.get("mac/lead"));
  expect(readShelf()).toBe(shelf);
  expect(readEmpty()).toBe(empty);
  rows = reconcileWorkingAgentRows(rows, board("write", "done"));
  expect(readShelf().get("mac/lead")?.[0]?.children?.[0]?.doing).toBe("done");
  const removed = new Map([["pc/lead", [base]]]);
  rows = reconcileWorkingAgentRows(rows, removed);
  expect(readShelf().size).toBe(0);
  expect(readShelf()).toBe(readShelf());
  expect(rows.has("pc/lead")).toBe(true);
});

it("replaces the member rows only while its selected agent is working, including imported companion leads", () => {
  const node = { lifecycle: "live", turnOpen: true, model: null, task: null, narration: null, pendingTool: null };
  const open = { hostSessionId: "segno-lead", agentId: "st_verifier" };
  const roster = (turnOpen: boolean) => workingAgentsBySession({ groups: [
    { kind: "team", members: [{ ...node, name: "Theo", open }] },
    { kind: "agents", lead: { role: "member", open }, members: [
      { ...node, turnOpen, task: "Check notifications", open: { hostSessionId: null, agentId: "st_child" } },
    ] },
  ] }).get(open.hostSessionId)!;
  expect(workingMember(roster(true), null)).toBeUndefined();
  expect(workingMember(roster(true), open.agentId)?.children?.map((child) => child.id)).toEqual(["st_child"]);
  expect(workingMember(roster(false), open.agentId)).toBeUndefined();
});

it("drills through ordinary and companion agents and returns one level when a grandchild finishes", () => {
  const node = { lifecycle: "live", turnOpen: true, model: null, task: null, narration: null, pendingTool: null };
  for (const hostSessionId of ["thread", "segno-lead"]) {
    const owner = { hostSessionId, agentId: "owner" };
    const child = { hostSessionId: null, agentId: "child" };
    const roster = (turnOpen: boolean) => workingAgentsBySession({ groups: [
      { kind: "agents", lead: { open: child }, members: [{ ...node, turnOpen, open: { hostSessionId: null, agentId: "grandchild" } }] },
      { kind: "agents", lead: { open: owner }, members: [{ ...node, open: child }] },
      { kind: "team", members: [{ ...node, open: owner }] },
    ] }).get(hostSessionId)!;
    const path = ["owner", "child"];
    expect(workingInspection(roster(true), path).member?.children?.[0]).toMatchObject({ id: "grandchild", hostSessionId });
    expect(workingInspection(roster(false), path)).toMatchObject({ path: ["owner"], member: { id: "owner" } });
    expect(workingInspection([], path)).toEqual({ path: [], member: undefined });
  }
});

describe("withCompanionWork", () => {
  it("counts active companion leads even while their owner is collapsed, not idle history", () => {
    expect(workingFilterCount(2, [{ leads: [{}, {}], idleCount: 1 }, { leads: [{}], idleCount: 1 }])).toBe(3);
    expect(withCompanionWork([], 1)).toEqual([{ type: "rubato-companion-work", key: "rubato-companion-work" }]);
  });

  it("inserts the companion block before parked work without a Working header", () => {
    const items = [thread("ready"), shelf("list-snoozed-shelf"), thread("z"), shelf("list-settled-shelf")];
    expect(withCompanionWork(items, 1).map((item) => item.key)).toEqual([
      "ready", "rubato-companion-work", "list-snoozed-shelf", "z", "list-settled-shelf",
    ]);
    expect(withCompanionWork([thread("ready")], 1).map((item) => item.key)).toEqual([
      "ready", "rubato-companion-work",
    ]);
  });

  it("leaves the list alone without leads", () => {
    const items = [thread("ready")];
    expect(withCompanionWork(items, 0)).toBe(items);
  });
});

describe("companionIconSvg", () => {
  const svgUrl = (text: string) => `data:image/svg+xml;base64,${btoa(text)}`;
  it("draws a companion's own line icon, whoever made the companion", () => {
    const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1L23 23" stroke="currentColor"/></svg>';
    expect(companionIconSvg(svgUrl(icon))).toBe(icon);
  });
  it("leaves pictures and anything reaching outside the drawing to the picture", () => {
    expect(companionIconSvg("data:image/png;base64,AAAA")).toBeNull();
    expect(companionIconSvg(svgUrl('<svg><image href="https://x/y.png"/></svg>'))).toBeNull();
    expect(companionIconSvg(svgUrl('<svg><script>alert(1)</script></svg>'))).toBeNull();
    expect(companionIconSvg(svgUrl("<html></html>"))).toBeNull();
  });
});


it("batches dismiss-all by the actual machine even without Map.groupBy", () => {
  const lead = (environmentId: string) => ({ thread: { environmentId, id: "same" } });
  const mac = lead("mac");
  const vm = lead("vm");
  const second = lead("vm");
  const saved = Object.getOwnPropertyDescriptor(Map, "groupBy");
  try {
    Reflect.deleteProperty(Map, "groupBy");
    expect([...dismissalBatches([vm, mac, second])]).toEqual([["vm", [vm, second]], ["mac", [mac]]]);
  } finally {
    if (saved) Object.defineProperty(Map, "groupBy", saved);
  }
});
