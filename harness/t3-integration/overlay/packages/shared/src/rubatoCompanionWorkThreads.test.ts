import { expect, it } from "vite-plus/test";

import { resolveCompanionThreadState, withoutCompanionWorkThreads } from "./rubatoCompanionWorkThreads.ts";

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
