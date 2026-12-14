import { describe, expect, it } from "vite-plus/test";

import {
  addNote,
  EMPTY_ALLOCATION,
  findAllocationModel,
  replaceRule,
  resolveAllocationModelName,
  resolveWorkerGroupCaption,
  SEAT_FOLLOWS,
  seatLists,
  seatSpreadsQuota,
  shouldShowQuotaSpread,
  splitNotesAndRules,
  withSeat,
  withSeatSpreadQuota,
} from "./RubatoAgentAllocation.logic";

describe("resolveAllocationModelName", () => {
  const catalogue = [
    { slug: "agy/agy-rubato-lead-main/gemini-4-neon", name: "Gemini 4 Neon" },
    { slug: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5" },
  ];

  it("matches exact catalogue slugs", () => {
    expect(resolveAllocationModelName("anthropic/claude-opus-5-5", catalogue)).toBe("Claude Opus 5.5");
  });

  it("matches canonical AGY /main/ and -sub slugs against the catalogue", () => {
    expect(resolveAllocationModelName("agy/main/gemini-4-neon", catalogue)).toBe("Gemini 4 Neon");
    expect(resolveAllocationModelName("anthropic/claude-opus-5-5-sub", catalogue)).toBe("Claude Opus 5.5");
    expect(findAllocationModel("agy/main/gemini-4-neon", catalogue)?.slug).toBe(
      "agy/agy-rubato-lead-main/gemini-4-neon",
    );
  });

  it("humanizes unknown slugs instead of leaking raw provider paths", () => {
    expect(resolveAllocationModelName("openai-codex/gpt-6-3-astra", [])).toBe("GPT 6.3 Astra");
    expect(resolveAllocationModelName("anthropic/claude-fable-5-2", [])).toBe("Claude Fable 5.2");
  });
});

describe("quota spread helpers", () => {
  it("defaults spreadQuota to true when omitted and respects false", () => {
    expect(seatSpreadsQuota({ usual: [], reserve: [] })).toBe(true);
    expect(seatSpreadsQuota({ usual: [], reserve: [], spreadQuota: true })).toBe(true);
    expect(seatSpreadsQuota({ usual: [], reserve: [], spreadQuota: false })).toBe(false);
  });

  it("shows quota spread only when 2+ usual models exist", () => {
    expect(shouldShowQuotaSpread({ usual: [], reserve: [] })).toBe(false);
    expect(
      shouldShowQuotaSpread({
        usual: [{ model: "anthropic/claude-opus-5-5", effort: "high" }],
        reserve: [],
      }),
    ).toBe(false);
    expect(
      shouldShowQuotaSpread({
        usual: [
          { model: "anthropic/claude-opus-5-5", effort: "high" },
          { model: "agy/main/gemini-4-neon", effort: "medium" },
        ],
        reserve: [],
      }),
    ).toBe(true);
  });

  it("updates spreadQuota without mutating model lists", () => {
    const seat = {
      usual: [
        { model: "a", effort: null },
        { model: "b", effort: "medium" as const },
      ],
      reserve: [{ model: "c", effort: null }],
      spreadQuota: true,
    };
    const updated = withSeatSpreadQuota(seat, false);
    expect(updated.spreadQuota).toBe(false);
    expect(updated.usual).toEqual(seat.usual);
    expect(updated.reserve).toEqual(seat.reserve);
  });
});

describe("notes and exception rules splitting", () => {
  it("splits notes and exception rules while preserving original indices", () => {
    const rules = [
      { kind: "fixed" as const, work: "Design", model: "anthropic/claude-opus-5-5", effort: "high" as const },
      { kind: "note" as const, text: "Use Gemini Carbon for background tasks" },
      { kind: "approval" as const, models: ["anthropic/claude-fable-5-2"] },
      { kind: "note" as const, text: "Prefer Astra medium for code reviews" },
    ];
    const { notes, exceptionRules } = splitNotesAndRules(rules);
    expect(notes).toEqual([
      { index: 1, rule: rules[1] },
      { index: 3, rule: rules[3] },
    ]);
    expect(exceptionRules).toEqual([
      { index: 0, rule: rules[0] },
      { index: 2, rule: rules[2] },
    ]);

    const edited = replaceRule({ ...EMPTY_ALLOCATION, rules }, notes[0]!.index, {
      kind: "note",
      text: "Updated note",
    });
    expect(edited.rules[1]).toEqual({ kind: "note", text: "Updated note" });
    expect(edited.rules[0]).toEqual(rules[0]);
  });

  it("addNote trims text and ignores blank input", () => {
    expect(addNote(EMPTY_ALLOCATION, "   ")).toBe(EMPTY_ALLOCATION);
    const next = addNote(EMPTY_ALLOCATION, "  Use Neon for quick checks  ");
    expect(next.rules).toEqual([{ kind: "note", text: "Use Neon for quick checks" }]);
    expect(next.seats.workerMain).toBeNull();
    expect(next.seats.workerLight).toBeNull();
  });
});

describe("unified Browser & Computer use seats", () => {
  it("resolves untouched workerMain/workerLight from defaults without materializing them on unrelated edits", () => {
    expect(SEAT_FOLLOWS.workerMain).toBeNull();
    expect(SEAT_FOLLOWS.workerLight).toBeNull();

    const defaults = {
      ...EMPTY_ALLOCATION,
      seats: {
        ...EMPTY_ALLOCATION.seats,
        workerMain: {
          usual: [{ model: "anthropic/claude-sonnet-5-5", effort: "high" as const }],
          reserve: [{ model: "openai-codex/gpt-6.2-sol", effort: "high" as const }],
          spreadQuota: true,
        },
        workerLight: {
          usual: [{ model: "anthropic/claude-haiku-5-5", effort: "high" as const }],
          reserve: [],
          spreadQuota: true,
        },
      },
    };

    expect(seatLists(EMPTY_ALLOCATION, defaults, "workerMain")).toEqual(defaults.seats.workerMain);
    expect(seatLists(EMPTY_ALLOCATION, defaults, "workerLight")).toEqual(defaults.seats.workerLight);

    const withLeadEdit = withSeat(EMPTY_ALLOCATION, "leadMain", {
      usual: [{ model: "anthropic/claude-opus-5-5", effort: "high" }],
      reserve: [],
      spreadQuota: true,
    });
    const withNoteEdit = addNote(withLeadEdit, "Prefer Neon for quick checks");
    expect(withNoteEdit.seats.workerMain).toBeNull();
    expect(withNoteEdit.seats.workerLight).toBeNull();
  });

  it("resolves the 4th group caption for every browser backend and computer-use combination", () => {
    expect(resolveWorkerGroupCaption({ browserBackend: "ego", computerUseSupported: true })).toBe(
      "When controlling the browser or desktop apps",
    );
    expect(resolveWorkerGroupCaption({ browserBackend: "aside", computerUseSupported: true })).toBe(
      "Desktop apps (Aside uses its own browser models)",
    );
    expect(resolveWorkerGroupCaption({ browserBackend: "ego", computerUseSupported: false })).toBe(
      "Built-in browser (ego lite)",
    );
    expect(resolveWorkerGroupCaption({ browserBackend: "aside", computerUseSupported: false })).toBeNull();
  });
});
