import { describe, expect, it } from "vite-plus/test";
import { workingAgentsBySession, workingMember } from "@t3tools/shared/rubatoWorkingAgents";

import { companionIconSvg, withCompanionWork, workingInspection, workingRowKeys } from "./workingAgentsModel";

const thread = (key: string) => ({ type: "list-thread", key });
const shelf = (type: string, count = 1) => ({ type, key: type, count, expanded: true, disabled: false });
const open = { enabled: true, expanded: true };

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

describe("workingRowKeys", () => {
  it("is the thread rows under Working's header and no others", () => {
    const items = [thread("ready"), shelf("list-working-shelf"), thread("w1"), thread("w2"), shelf("list-settled-shelf"), thread("s")];
    expect([...workingRowKeys(items)]).toEqual(["w1", "w2"]);
  });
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
  it("ends an open Working with the companions' leads and counts them in its header", () => {
    const items = [thread("ready"), shelf("list-working-shelf", 2), thread("w1"), thread("w2"), shelf("list-settled-shelf")];
    const out = withCompanionWork(items, 3, open);
    expect(out.map((item) => item.key)).toEqual([
      "ready", "list-working-shelf", "w1", "w2", "rubato-companion-work", "list-settled-shelf",
    ]);
    expect(out[1]).toMatchObject({ count: 5 });
  });

  it("only counts them while Working is folded", () => {
    const items = [shelf("list-working-shelf", 1), shelf("list-settled-shelf")];
    const out = withCompanionWork(items, 2, { enabled: true, expanded: false });
    expect(out.map((item) => item.key)).toEqual(["list-working-shelf", "list-settled-shelf"]);
    expect(out[0]).toMatchObject({ count: 3 });
  });

  it("opens Working for them where it would sit when no thread of the person's own works", () => {
    const items = [thread("ready"), shelf("list-snoozed-shelf"), thread("z"), shelf("list-settled-shelf")];
    expect(withCompanionWork(items, 1, open).map((item) => item.key)).toEqual([
      "ready", "list-working-shelf", "rubato-companion-work", "list-snoozed-shelf", "z", "list-settled-shelf",
    ]);
    expect(withCompanionWork([thread("ready")], 1, open).map((item) => item.key)).toEqual([
      "ready", "list-working-shelf", "rubato-companion-work",
    ]);
  });

  it("leaves the list alone without leads or with the shelf turned off", () => {
    const items = [thread("ready")];
    expect(withCompanionWork(items, 0, open)).toBe(items);
    expect(withCompanionWork(items, 2, { enabled: false, expanded: true })).toBe(items);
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
