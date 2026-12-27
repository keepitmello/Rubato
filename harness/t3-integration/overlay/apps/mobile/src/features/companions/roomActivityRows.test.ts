import { describe, expect, it } from "vite-plus/test";

import { roomActivityRows, roomSpans, type RoomSpanSummary } from "./roomInner";
import { roomItems, type RoomMessageInput } from "./roomModel";

const message = (id: string, role: RoomMessageInput["role"], at: number, streaming = false): RoomMessageInput =>
  ({ id, role, text: id, createdAt: new Date(at).toISOString(), streaming });
const quiet: RoomSpanSummary = { thinking: 2, text: 4, tools: 6, wakes: 0, messages: 0, from: 0, to: 10 };
const activity = { ...quiet, wakes: 1 };

describe("companion room activity rows", () => {
  it("leaves ordinary chat bubbles and their separators free of empty activity controls as the reply streams", () => {
    const first = message("person", "user", 0);
    const reply = message("reply", "assistant", 1_000, true);
    for (const text of ["h", "hello"]) {
      const items = roomItems([first, { ...reply, text }], [], 2_000);
      const spans = roomSpans(items, { writing: true, partial: false });
      expect(roomActivityRows(items, spans.before, [null, quiet]).size).toBe(0);
      expect(spans.tail.placement).toBe("live");
    }
  });

  it("opens the right span from a separator, a person's uninterrupted bubble, and a companion reply", () => {
    const messages = [
      message("first", "user", 0), message("again", "user", 1_000), message("reply", "assistant", 1_001),
      message("next", "user", 3_600_000),
    ];
    const items = roomItems(messages, [], 3_700_000);
    const { before } = roomSpans(items, { writing: false, partial: false });
    const rows = roomActivityRows(items, before, [activity, { ...quiet, messages: 1 }, activity, null]);
    expect([...rows.keys()]).toEqual(["separator:first", "again", "reply"]);
    expect(rows.get("separator:first")).toBe(before.get("first"));
    expect(rows.get("again")).toBe(before.get("again"));
    expect(rows.get("reply")).toBe(before.get("reply"));
    const later = roomActivityRows(items, before, [null, null, null, activity]);
    expect([...later.keys()]).toEqual(["separator:next"]);
    expect(later.get("separator:next")).toBe(before.get("next"));
  });
});
