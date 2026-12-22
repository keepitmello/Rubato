import { describe, expect, it } from "vite-plus/test";

import { presentationDocument, presentationUrl, roomTasks } from "./rubatoRoomDelivery.ts";

describe("companion room delivery", () => {
  it("shows one row per task, including recent endings but not stale history", () => {
    const now = 2 * 86_400_000;
    const task = { sessionId: "a", title: "Review", summary: "Checking copy" };
    const ending = { ...task, outcome: "completed" as const, at: now - 1 };
    const finished = [{ ...ending, at: 1 }];
    expect(roomTasks({ leads: [], finished }, now)).toEqual([]);
    expect(roomTasks({
      leads: [{ ...task, state: "running", since: now }],
      finished: [ending, ...finished, { ...ending, sessionId: "b" }],
    }, now)).toEqual([
      { ...task, at: now, status: "running" },
      { ...task, sessionId: "b", at: now - 1, status: "completed" },
    ]);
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
