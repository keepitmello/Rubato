import { describe, expect, it } from "vite-plus/test";

import { presentationDocument, presentationUrl, roomTaskHeadline, roomTasks } from "./rubatoRoomDelivery.ts";

describe("companion room delivery", () => {
  it("keeps only live titles, oldest first with unknown times stable and questions prioritized", () => {
    const task = { sessionId: "a", title: "Review", summary: "Private reply" };
    const finished = [{ ...task, outcome: "completed" as const, at: Date.now() }];
    expect(roomTasks({ leads: [], finished })).toEqual([]);
    const tasks = roomTasks({ finished, leads: [
      { ...task, state: "running", since: 3 },
      { ...task, sessionId: "b", state: "asked", since: null },
      { ...task, sessionId: "c", state: "queued", since: 1 },
      { ...task, sessionId: "d", state: "running", since: null },
    ] });
    expect(tasks.map(row => row.sessionId)).toEqual(["c", "a", "b", "d"]);
    expect(tasks.every(row => !("summary" in row))).toBe(true);
    expect(roomTaskHeadline(tasks)?.sessionId).toBe("b");
    expect(roomTaskHeadline(tasks.slice(0, 2))?.sessionId).toBe("a");
  });

  it("allows only explicit https targets", () => {
    expect(presentationUrl("https://example.com/report")).toBe("https://example.com/report");
    for (const value of ["javascript:alert(1)", "//example.com", "file:///report", "https://a@b", "http://example.com", undefined]) {
      expect(presentationUrl(value)).toBeNull();
    }
  });

  it("puts the policy and palette before arbitrary documents without a host bridge", () => {
    const html = "<!doctype html><html><body><script>run()</script></body></html>";
    const output = presentationDocument(html, {
      dark: true, background: "Canvas", foreground: "CanvasText", card: "Canvas", muted: "GrayText",
      accent: "Highlight", line: "GrayText", raised: "ButtonFace", onAccent: "HighlightText",
    });
    expect(output.endsWith(html)).toBe(true);
    expect(output).toContain("default-src 'none'");
    expect(output).toContain("form-action 'none'");
    expect(output).toContain("color-scheme:dark");
    expect(output).toContain("--accent:Highlight");
    expect(output).not.toContain("postMessage");
  });
});
