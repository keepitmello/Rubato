import { describe, expect, it } from "vite-plus/test";

import { withCompanionWork, workingRowKeys } from "./workingAgentsModel";

const thread = (key: string) => ({ type: "v2-thread", key });
const shelf = (type: string, count = 1) => ({ type, key: type, count, expanded: true, disabled: false });
const open = { enabled: true, expanded: true };

describe("workingRowKeys", () => {
  it("is the thread rows under Working's header and no others", () => {
    const items = [thread("ready"), shelf("v2-working-shelf"), thread("w1"), thread("w2"), shelf("v2-settled-shelf"), thread("s")];
    expect([...workingRowKeys(items)]).toEqual(["w1", "w2"]);
  });
});

describe("withCompanionWork", () => {
  it("ends an open Working with the companions' leads and counts them in its header", () => {
    const items = [thread("ready"), shelf("v2-working-shelf", 2), thread("w1"), thread("w2"), shelf("v2-settled-shelf")];
    const out = withCompanionWork(items, 3, open);
    expect(out.map((item) => item.key)).toEqual([
      "ready", "v2-working-shelf", "w1", "w2", "rubato-companion-work", "v2-settled-shelf",
    ]);
    expect(out[1]).toMatchObject({ count: 5 });
  });

  it("only counts them while Working is folded", () => {
    const items = [shelf("v2-working-shelf", 1), shelf("v2-settled-shelf")];
    const out = withCompanionWork(items, 2, { enabled: true, expanded: false });
    expect(out.map((item) => item.key)).toEqual(["v2-working-shelf", "v2-settled-shelf"]);
    expect(out[0]).toMatchObject({ count: 3 });
  });

  it("opens Working for them where it would sit when no thread of the person's own works", () => {
    const items = [thread("ready"), shelf("v2-snoozed-shelf"), thread("z"), shelf("v2-settled-shelf")];
    expect(withCompanionWork(items, 1, open).map((item) => item.key)).toEqual([
      "ready", "v2-working-shelf", "rubato-companion-work", "v2-snoozed-shelf", "z", "v2-settled-shelf",
    ]);
    expect(withCompanionWork([thread("ready")], 1, open).map((item) => item.key)).toEqual([
      "ready", "v2-working-shelf", "rubato-companion-work",
    ]);
  });

  it("leaves the list alone without leads or with the shelf turned off", () => {
    const items = [thread("ready")];
    expect(withCompanionWork(items, 0, open)).toBe(items);
    expect(withCompanionWork(items, 2, { enabled: false, expanded: true })).toBe(items);
  });
});
