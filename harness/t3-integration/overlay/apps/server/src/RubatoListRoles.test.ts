import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import type { CompanionThreadPlacements } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { makeListRoles } from "./RubatoListRoles.ts";

const imported = (session: string) => `import:rubato:engine:${session}`;
const entries = [
  { sessionId: "room", companion: true },
  { sessionId: "lead", companionLead: true },
  { sessionId: "local" },
];

describe("Rubato shell list roles", () => {
  it("leaves imports unknown without inventory, placement access, or a settled handoff", () => {
    const roles = makeListRoles();
    const thread = { id: imported("local") };
    expect(roles.row(thread)).toBe(thread);
    roles.publish(entries, new Map(), { threadPlacements() { throw new Error("unavailable"); } }, []);
    expect(roles.row(thread)).toBe(thread);
    roles.publish(entries, new Map(), { threadPlacements: () => ({}) }, null);
    expect(roles.row(thread)).toBe(thread);
    roles.publish(entries, new Map(), { threadPlacements: () => ({}) }, ["local"]);
    expect(roles.row(thread).rubatoListRole).toBe("companion");
    expect(roles.row({ id: imported("new") })).not.toHaveProperty("rubatoListRole");
    roles.clear();
    expect(roles.row(thread)).toBe(thread);
  });

  it("classifies both routes by inventory, not model, with one fresh placement read per snapshot", () => {
    const roles = makeListRoles();
    let reads = 0;
    let placements: CompanionThreadPlacements = {};
    roles.publish(entries, new Map([["room", "legacy-room"]]), {
      threadPlacements() { reads++; return placements; },
    }, []);
    const rows = ["native", "agy", "legacy-room", imported("room"), imported("lead"), imported("local")]
      .map((id) => ({ id: ThreadId.make(id) }) as OrchestrationV2ThreadShell);
    expect(roles.snapshot(rows).map((row) => row.rubatoListRole)).toEqual([
      "ordinary", "ordinary", "room", "room", "companion", "ordinary",
    ]);
    placements = {
      lead: { mode: "ordinary", companionId: null },
      local: { mode: "companion", companionId: "other" },
    };
    reads = 0;
    const next = roles.snapshot(rows);
    expect(next.map((row) => row.rubatoListRole)).toEqual([
      "ordinary", "ordinary", "room", "room", "ordinary", "companion",
    ]);
    expect(rows.map(roles.row)).toEqual(next);
    expect(reads).toBe(1);
  });
});
