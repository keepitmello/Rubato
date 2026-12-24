import { describe, expect, it } from "@effect/vitest";

import type { MemoryFileEntry, MemoryStoreSummary, ProjectChanges, UserMemoryView } from "../../state/rubatoMemory";
import type { SegnoAboutLine, SegnoMemoryView } from "../../state/rubatoSegnoMemory";
import {
  changePhrases,
  fallbackTopics,
  filterQuestions,
  foldNeeds,
  insightLanguage,
  listedStores, projectStores,
  memoryAddress,
  memorySearch,
  memorySearchFor,
  needsYou,
  oldestRef,
  placeCompanionLines,
  projectLine,
  questionTitle,
  relativeTime, dreamGlance, inlineMarkdown, leadAndRest, recordName, weekTotals } from "./RubatoMemoryPage.logic";

const store = (name: string, fields: Partial<MemoryStoreSummary> = {}): MemoryStoreSummary => ({
  store: name,
  repo: `/m/${name}/repo`,
  roots: null,
  home: null,
  files: 3,
  empty: false,
  lastChangeAt: null,
  lastRun: null,
  enabled: true,
  running: null,
  ...fields,
});

const line = (id: string, text: string, kind: "user" | "us" = "user", sent?: string): SegnoAboutLine => ({
  id, text, kind, refs: null, file: `memory/${kind}.md`, updatedAt: "2026-11-07T00:00:00Z", ...(sent ? { sent } : {}),
});

const segno = (fields: Partial<SegnoMemoryView> = {}): SegnoMemoryView => ({
  id: "segno",
  title: "Segno",
  home: "/h/.rubato/companion",
  exists: true,
  status: null,
  questions: {
    path: "memory/to-ask.md",
    updatedAt: null,
    items: [
      { id: "ask-1", text: "Mail keeps failing. New password?", refs: "꿈 10-22~11-07", proposal: false },
      { id: "ask-2", text: "Add a line to my prompt?", refs: "daily 11-03", proposal: true },
      { id: "ask-3", text: "Already answered", refs: null, proposal: false, sent: "2026-11-09T00:00:00Z" },
    ],
  },
  about: [line("user-a", "Dislikes paid API models"), line("user-b", "Hands over logins too"), line("us-c", "Calls me 하루", "us")],
  records: [],
  weekly: [],
  entities: [],
  dream: null,
  ...fields,
});

const user: Pick<UserMemoryView, "topics"> = {
  topics: [{ id: "constraints", title: "Constraints", items: [{ path: "constraints/approve-paid-runs.md", text: "Ask before paid runs", summarized: true, conclusion: [], scope: [], evidence: [], updatedAt: null }] }],
};

describe("needsYou", () => {
  it("puts open questions first, then overlaps, proposals, failed dreams and empty stores", () => {
    const items = needsYou({
      improvements: 0,
      targets: [{ kind: "companion", title: "Segno", companionId: "segno", enabled: true, running: false, lastAt: null, lastStatus: "failed", error: null }],
      segno: segno({ dream: { lastRunAt: "2026-11-09T04:07:23+09:00", lastStatus: "failed", reason: "every model failed", attempts: [], blocks: {} } }),
      overlaps: [{ line: "user-a", shared: "constraints/approve-paid-runs.md", relation: "overlap", note: "both about money" }],
      user,
      stores: [store("rubato"), store("segno", { files: 0, empty: true }), store("demo-site", { lastRun: { runId: "r1", status: "failed", reason: "merge failed", attempts: [], landed: false } })],
      dismissed: new Set(),
    });
    expect(items.map((item) => item.kind)).toEqual(["question", "overlap", "proposal", "dream-failed", "dream-failed", "empty-stores"]);
    // A question the person already answered waits for Segno, not for them.
    expect(items.filter((item) => item.kind === "question").map((item) => item.id)).toEqual(["ask-1"]);
    const overlap = items.find((item) => item.kind === "overlap");
    expect(overlap && overlap.kind === "overlap" ? [overlap.line, overlap.shared] : null).toEqual(["Dislikes paid API models", "Ask before paid runs"]);
  });

  it("leaves out what the person put away and overlaps whose lines are gone", () => {
    const items = needsYou({
      improvements: 0,
      targets: [],
      segno: segno(),
      overlaps: [{ line: "user-gone", shared: "constraints/approve-paid-runs.md", relation: "same", note: "" }],
      user,
      stores: [store("quiet", { files: 0, empty: true })],
      dismissed: new Set(["ask-1", "empty:quiet"]),
    });
    expect(items.map((item) => item.id)).toEqual(["ask-2"]);
  });
});

describe("foldNeeds", () => {
  it("keeps at most two of a kind so the other kinds show, then fills up in order", () => {
    const items = ["q1", "q2", "q3", "q4", "o1", "o2", "o3", "p1", "e1"].map((id) => ({ id, kind: id[0]! }));
    expect(foldNeeds(items).map((item) => item.id)).toEqual(["q1", "q2", "o1", "p1", "e1"]);
    expect(foldNeeds(items.filter((item) => item.kind === "q")).map((item) => item.id)).toEqual(["q1", "q2", "q3", "q4"]);
  });
});

describe("a project's week", () => {
  const project: Pick<ProjectChanges, "files"> = {
    files: [
      { path: "decisions/a.md", change: "modified", kind: "decision", title: "App rewind keeps the session" },
      { path: "decisions/b.md", change: "modified", kind: "decision", title: null },
      { path: "decisions/c.md", change: "added", kind: "decision", title: "Why files go through reply" },
      { path: "reference/d.md", change: "deleted", kind: "reference", title: null },
      { path: "notes/why-it-folds.md", change: "added", kind: "other", title: null },
    ],
  };
  it("reads as counts per kind, zeros left out", () => {
    expect(changePhrases(project)).toEqual([
      { phrase: "{0} decisions changed", n: 2 },
      { phrase: "{0} new decisions", n: 1 },
      { phrase: "{0} notes changed", n: 1 },
      { phrase: "{0} removed", n: 1 },
    ]);
  });
  it("falls back to the questions themselves, never a deleted one", () => {
    expect(fallbackTopics(project, 3)).toEqual({ titles: ["App rewind keeps the session", "b", "Why files go through reply"], more: 1 });
  });
  it("uses the summary line only when it was written for this week", () => {
    const ready = { projects: { status: "ready" as const, value: { lines: { rubato: "되감기 · 파일" } } } };
    expect(projectLine(ready, "rubato")).toBe("되감기 · 파일");
    expect(projectLine({ projects: { ...ready.projects, status: "working", stale: true } }, "rubato")).toBeNull();
    expect(projectLine(null, "rubato")).toBeNull();
  });
});

describe("placeCompanionLines", () => {
  it("puts a line that overlaps a shared one right after it, once, and keeps the rest apart", () => {
    const lines = [line("user-a", "a"), line("user-b", "b")];
    const placed = placeCompanionLines(
      lines,
      [
        { line: "user-a", shared: "constraints/approve-paid-runs.md", relation: "overlap", note: "" },
        { line: "user-a", shared: "preferences/other.md", relation: "same", note: "" },
        { line: "user-b", shared: "gone.md", relation: "same", note: "" },
      ],
      new Set(["constraints/approve-paid-runs.md", "preferences/other.md"]),
    );
    expect([...placed.besideShared.entries()].map(([path, entries]) => [path, entries.map((entry) => entry.line.id)])).toEqual([
      ["constraints/approve-paid-runs.md", ["user-a"]],
    ]);
    expect(placed.alone.map((entry) => entry.id)).toEqual(["user-b"]);
  });
});

describe("questions", () => {
  const now = Date.parse("2026-11-09T12:00:00Z");
  const files: MemoryFileEntry[] = [
    { path: "decisions/app-rewind.md", description: "How rewind works", title: "App rewind does not change the session", kind: "decision", changedAt: "2026-11-09T03:00:00Z", writer: "session" },
    { path: "reference/cua.md", description: "Computer use backend", title: null, kind: "reference", changedAt: "2026-10-01T00:00:00Z", writer: "dream" },
    { path: "decisions/old-thing.md", description: null, title: null, kind: "decision", changedAt: null, writer: null },
  ];
  it("filter by kind, by recent change and by words, newest first", () => {
    expect(filterQuestions(files, "all", "", now).map((file) => file.path)).toEqual(["decisions/app-rewind.md", "reference/cua.md", "decisions/old-thing.md"]);
    expect(filterQuestions(files, "decision", "", now).map((file) => file.path)).toEqual(["decisions/app-rewind.md", "decisions/old-thing.md"]);
    expect(filterQuestions(files, "recent", "", now).map((file) => file.path)).toEqual(["decisions/app-rewind.md"]);
    expect(filterQuestions(files, "all", "computer BACKEND", now).map((file) => file.path)).toEqual(["reference/cua.md"]);
  });
  it("read as their question", () => {
    expect(files.map(questionTitle)).toEqual(["App rewind does not change the session", "Computer use backend", "old thing"]);
  });
});

describe("relativeTime", () => {
  it("follows the interface language each time, so a switch to Korean is not stuck in English", () => {
    const now = Date.parse("2026-11-09T12:00:00Z");
    const enFmt = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
    const koFmt = new Intl.RelativeTimeFormat("ko", { numeric: "auto" });
    expect(relativeTime("2026-11-09T00:00:00Z", "en", now)).toBe(enFmt.format(-12, "hour"));
    expect(relativeTime("2026-11-09T00:00:00Z", "ko", now)).toBe(koFmt.format(-12, "hour"));
    expect(relativeTime("2026-11-07T12:00:00Z", "ko", now)).toBe(koFmt.format(-2, "day"));
    expect(relativeTime("2026-11-09T12:00:00Z", "en", now)).toBe(enFmt.format(0, "second"));
    expect(relativeTime(null, "ko", now)).toBe("");
  });
});

describe("small readings", () => {
  it("asks for summaries in the interface language", () => {
    expect(insightLanguage("ko")).toBe("Korean");
    expect(insightLanguage("en")).toBe("English");
    expect(insightLanguage(null)).toBe("English");
  });
  it("does not list a store that holds nothing", () => {
    expect(listedStores([store("a"), store("b", { files: 0, empty: true })]).map((entry) => entry.store)).toEqual(["a"]);
  });
  it("finds the oldest date a question mentions", () => {
    expect(oldestRef([{ refs: "daily 10-22·10-23" }, { refs: "대화 10-20 07:07" }, { refs: null }])).toBe("10-20");
    expect(oldestRef([{ refs: null }])).toBeNull();
  });
});

describe("memory page address", () => {
  it("keeps the known keys and drops the rest", () => {
    expect(memorySearch({ view: "projects", store: "rubato", file: "decisions/x.md", other: "1" })).toEqual({
      view: "projects",
      store: "rubato",
      file: "decisions/x.md",
    });
    expect(memorySearch({ view: "nowhere", record: "" })).toEqual({});
    expect(memorySearch({ view: "home" })).toEqual({});
  });

  it("reads a store the router parsed as a number", () => {
    expect(memorySearch({ view: "projects", store: 2026 })).toEqual({ view: "projects", store: "2026" });
  });

  it("opens About me with no address", () => {
    expect(memoryAddress({})).toEqual({ view: "me", project: null, segno: null });
  });

  it("writes only the open view's target", () => {
    const project = { store: "rubato", file: "decisions/x.md" };
    const segno = { path: "people/a.md" };
    const selected = { view: "segno", record: "memory/areas/habits.md", companion: "roo" };
    expect(memorySearchFor(memoryAddress(memorySearch(selected)))).toEqual(selected);
    expect(memorySearchFor({ view: "projects", project, segno })).toEqual({
      view: "projects",
      store: "rubato",
      file: "decisions/x.md",
    });
    expect(memorySearchFor({ view: "segno", project, segno })).toEqual({ view: "segno", record: "people/a.md" });
    expect(memorySearchFor({ view: "home", project, segno })).toEqual({});
  });

  it("lands where it left off", () => {
    const search = { view: "projects", store: "rubato", file: "decisions/x.md" } as const;
    expect(memorySearchFor(memoryAddress(memorySearch(search)))).toEqual(search);
  });
});

describe("the overview's summary cards", () => {
  it("counts the week's answers by kind and who saved them", () => {
    const totals = weekTotals([
      { writers: { dream: 2, session: 1, you: 0 }, files: [{ path: "a.md", change: "added", kind: "decision", title: null }, { path: "b.md", change: "modified", kind: "reference", title: null }] },
      { writers: { dream: 0, session: 0, you: 1 }, files: [{ path: "c.md", change: "deleted", kind: "skill", title: null }] },
      { writers: { dream: 0, session: 0, you: 0 }, files: [] },
    ]);
    expect(totals).toEqual({ files: 3, projects: 2, kinds: { decision: 1, reference: 1, other: 1 }, writers: { dream: 2, session: 1, you: 1 } });
  });

  it("combines all projects including first-run failures with the other upkeep targets", () => {
    const store = (name: string, extra: object) => ({ store: name, enabled: true, lastRun: null, running: null, empty: false, files: 3, ...extra });
    const glance = dreamGlance([
      store("a", { lastRun: { runId: "1", status: "done", finishedAt: "2026-12-08T10:00:00Z", attempts: [], landed: true } }),
      store("b", { lastRun: { runId: "2", status: "failed", finishedAt: "2026-12-09T01:00:00Z", attempts: [], landed: false } }),
      store("c", { enabled: false, running: { source: "gui" } }),
      store("empty", { empty: true, files: 0, lastRun: { runId: "3", status: "failed", finishedAt: "2026-12-10T00:00:00Z", attempts: [], landed: false } }),
    ], [
      { kind: "user", title: "Shared memory", enabled: true, running: false, lastAt: null, lastStatus: null, error: "Not available" },
      { kind: "docs", title: "Roo", enabled: true, running: true, lastAt: "2026-12-12T01:00:00Z", lastStatus: "done", error: null },
    ]);
    expect(glance).toEqual({ lastAt: "2026-12-12T01:00:00Z", failed: ["b", "empty", "Shared memory"], running: ["c", "Roo"], on: 4 });
  });

  it("names a companion record by its day, week or file", () => {
    expect(recordName("memory/2026-12-07.md")).toEqual({ kind: "daily", label: "12-07" });
    expect(recordName("memory/diary/2026-12-07.md")).toEqual({ kind: "diary", label: "12-07" });
    expect(recordName("memory/weekly/2026-W44.md")).toEqual({ kind: "weekly", label: "W44" });
    expect(recordName("memory/entities/도윤.md")).toEqual({ kind: "entity", label: "도윤" });
    expect(recordName("memory/status.md")).toEqual({ kind: "other", label: "status" });
  });
});

describe("a companion's notes read as text", () => {
  it("turns bold, code and links into pieces and leaves the rest as written", () => {
    expect(inlineMarkdown("**라이브 2개 org:** `sampleapp_m1` 반영, [사용자 기억](user.md)에서 본다 * 1")).toEqual([
      { kind: "strong", text: "라이브 2개 org:" },
      { kind: "text", text: " " },
      { kind: "code", text: "sampleapp_m1" },
      { kind: "text", text: " 반영, 사용자 기억에서 본다 * 1" },
    ]);
    expect(inlineMarkdown("plain")).toEqual([{ kind: "text", text: "plain" }]);
    // Code inside bold stays in the bold piece; the row reads it again for the code.
    expect(inlineMarkdown("**`S-2883` 재제작:** 끝")).toEqual([{ kind: "strong", text: "`S-2883` 재제작:" }, { kind: "text", text: " 끝" }]);
  });

  it("takes a leading bold label as the title and the rest as its summary", () => {
    expect(leadAndRest("**레포 분리 완료 (12-07):** `sampleapp` 분리 완료.")).toEqual({ lead: "레포 분리 완료 (12-07)", rest: "`sampleapp` 분리 완료." });
    expect(leadAndRest("**기타 유지/백로그**: 공방 보류")).toEqual({ lead: "기타 유지/백로그", rest: "공방 보류" });
    expect(leadAndRest("코드스미스 확인이 **필요**하다.")).toEqual({ lead: null, rest: "코드스미스 확인이 **필요**하다." });
    expect(leadAndRest("**굵은 줄만**")).toEqual({ lead: null, rest: "**굵은 줄만**" });
  });
});

it("keeps project names independent of companion identity and excludes only home roots", () => {
  expect(projectStores([
    store("renamed", { roots: ["/home/app/"] }), store("other", { roots: ["c:/Home/Work"] }),
    store("segno", { roots: ["/home/applications"] }), store("linked", { shared: true, roots: ["/home/app", "/repo"] }),
    store("empty", { empty: true }), store("home", { home: true }),
  ], ["/home/app", "C:\\Home\\Work"]).map((item) => item.store)).toEqual(["segno", "linked"]);
});
it("round trips proposal and companion dream links", () => {
  for (const url of [{ view: "proposals" }, { view: "segno", companion: "roo", settings: "dream" }]) {
    expect(memorySearchFor(memoryAddress(memorySearch(url)))).toEqual(url);
  }
});
