import { describe, expect, it } from "vite-plus/test";

import { createUiTranslator, type UiDictionary } from "../../rubatoI18n";
import korean from "@t3tools/shared/rubatoI18n.ko.json";
import { removeProjectConfirmEntries, removeProjectConfirmLines } from "./rubatoRemoveProject";

describe("removeProjectConfirmLines", () => {
  it("names the threads it deletes and keeps the files on disk", () => {
    const input = { name: "E2", paths: ["/tmp/a/E2"], threadCount: 3 };
    const entries = removeProjectConfirmEntries(input);
    const lines = removeProjectConfirmLines(input);
    expect(lines).toEqual(entries.map((entry) => entry.text));
    expect(entries.map((entry) => entry.id)).toEqual([
      "summary",
      "path",
      "history-cleared",
      "files-kept",
      "irreversible",
    ]);
    expect(entries[0]?.text).toContain("E2");
    expect(entries[0]?.text).toContain("3");
    expect(entries[1]?.text).toContain("/tmp/a/E2");
    expect(entries.every((entry) => entry.text.trim().length > 0)).toBe(true);
  });

  it("asks without a thread count when the project has none, and lists every checkout", () => {
    const entries = removeProjectConfirmEntries({ name: "E2", paths: ["/a", "/b"], threadCount: 0 });
    expect(entries.map((entry) => entry.id)).toEqual([
      "summary",
      "path",
      "path",
      "history-cleared",
      "files-kept",
      "irreversible",
    ]);
    expect(entries[0]?.text).toContain("E2");
    expect(entries[0]?.text).not.toMatch(/thread/i);
    expect(entries.filter((entry) => entry.id === "path").map((entry) => entry.text)).toEqual([
      expect.stringContaining("/a"),
      expect.stringContaining("/b"),
    ]);
    const single = removeProjectConfirmEntries({ name: "E2", paths: [], threadCount: 1 });
    expect(single[0]?.text).toContain("1");
    expect(single[0]?.text).not.toContain("threads");
    expect(single.at(-1)?.id).toBe("irreversible");
  });

  it("reads in Korean line by line", () => {
    const translator = createUiTranslator(korean as unknown as UiDictionary);
    const scenarios = [
      removeProjectConfirmEntries({ name: "E2", paths: ["/tmp/a/E2"], threadCount: 3 }),
      removeProjectConfirmEntries({ name: "jamin", paths: [], threadCount: 1 }),
      removeProjectConfirmEntries({ name: "loop", paths: [], threadCount: 0 }),
    ];
    for (const scenario of scenarios) {
      expect(scenario.some((entry) => entry.id === "files-kept")).toBe(true);
      expect(scenario.at(-1)?.id).toBe("irreversible");
      const translated = scenario.map((entry) => translator.lookup(entry.text));
      expect(translated.every((entry) => typeof entry === "string" && /[가-힣]/.test(entry))).toBe(true);
    }
    const first = scenarios[0]!.map((entry) => translator.lookup(entry.text));
    expect(first[0]).toContain("E2");
    expect(first[0]).toContain("3");
    expect(first[1]).toContain("/tmp/a/E2");
  });
});
