import { describe, expect, it } from "vite-plus/test";
import { RUBATO_VOICE_MARK } from "@t3tools/contracts";
import dictionary from "@t3tools/shared/rubatoI18n.ko.json";

import {
  arrivals,
  GROUP_GAP_MS,
  personText,
  previewText,
  splitFileLines,
  splitHtmlFileLines,
  SEPARATOR_GAP_MS,
  segnoChatItems,
  segnoDays,
  segnoDaysThrough,
  segnoDrawStart,
  segnoIsWriting,
  segnoLive,
  segnoLiveLabel,
  segnoLiveStatus,
  sameSegnoLive,
  segnoSpans,
  segnoTurnMarks,
  segnoTurnStart,
  segnoTypingLines,
  spanDuration,
  WAKE_LABELS,
  type SegnoChatMessageInput,
} from "./rubatoSegnoRoom";

const base = new Date(2026, 9, 21, 9, 0, 0).getTime();
const message = (
  id: string,
  role: SegnoChatMessageInput["role"],
  offsetMs: number,
  text = id,
): SegnoChatMessageInput => ({
  id,
  role,
  text,
  createdAt: new Date(base + offsetMs).toISOString(),
  streaming: false,
});

const bubbles = (items: ReturnType<typeof segnoChatItems>) =>
  items.flatMap((item) =>
    item.kind === "bubble"
      ? [`${item.side}:${item.id}:${item.groupStart ? "start" : ""}${item.groupEnd ? "end" : ""}`]
      : [`time:${item.id}`],
  );

describe("Segno's chat room", () => {
  it("draws what the person spoke without its voice mark, underlined, and what they typed as typed", () => {
    const items = segnoChatItems([
      message("d", "user", 0, `${RUBATO_VOICE_MARK}받아쓴 말`),
      message("t", "user", 1_000, "[voice] 텔레그램 음성"),
      message("k", "user", 2_000, "친 말"),
    ]).flatMap((item) => (item.kind === "bubble" ? [[item.text, item.voiced]] : []));
    expect(items).toEqual([["받아쓴 말", true], ["텔레그램 음성", true], ["친 말", false]]);
  });
  it("places restored Telegram history by its original time, not its append order", () => {
    const items = segnoChatItems([message("new", "assistant", 30_000), message("old", "user", 0)]);
    expect(items.filter(item => item.kind === "bubble").map(item => item.id)).toEqual(["old", "new"]);
  });
  it("puts the person on the right and Segno on the left, one time line at the top", () => {
    const items = segnoChatItems([message("a", "user", 0), message("b", "assistant", 30_000)]);
    expect(bubbles(items)).toEqual(["time:separator:a", "me:a:startend", "segno:b:startend"]);
  });

  it("groups one side's messages close together; only the last carries the tail", () => {
    const items = segnoChatItems([
      message("a", "assistant", 0),
      message("b", "assistant", 20_000),
      message("c", "assistant", 40_000),
      message("d", "user", 60_000),
    ]);
    expect(bubbles(items)).toEqual([
      "time:separator:a",
      "segno:a:start",
      "segno:b:",
      "segno:c:end",
      "me:d:startend",
    ]);
  });

  it("starts a new group after a pause, and a time line after a long gap", () => {
    const items = segnoChatItems([
      message("a", "user", 0),
      message("b", "user", GROUP_GAP_MS + 1),
      message("c", "user", GROUP_GAP_MS + 1 + SEPARATOR_GAP_MS),
    ]);
    expect(bubbles(items)).toEqual([
      "time:separator:a",
      "me:a:startend",
      "me:b:startend",
      "time:separator:c",
      "me:c:startend",
    ]);
  });

  it("leaves out system lines and empty messages", () => {
    const items = segnoChatItems([message("a", "system", 0), message("b", "assistant", 1_000, "  "), message("c", "user", 2_000)]);
    expect(bubbles(items)).toEqual(["time:separator:c", "me:c:startend"]);
  });

  it("shows the typing bubble the whole time the person's turn runs, answered or not", () => {
    const asked = segnoChatItems([message("a", "assistant", 0), message("b", "user", 10_000)]);
    const answered = segnoChatItems([message("a", "user", 0), message("b", "assistant", 10_000)]);
    expect(segnoIsWriting(asked, true)).toBe(true);
    expect(segnoIsWriting(asked, false)).toBe(false);
    expect(segnoIsWriting(answered, true)).toBe(true);
    expect(segnoIsWriting([], true)).toBe(false);
  });

  it("shows the running tool with its mark, holds the latest finished tool, and thinks before any tool", () => {
    const ko = (text: string) => (dictionary.exact as Record<string, string>)[text] ?? text;
    const file = { kind: "file", act: "read", label: "정산_12월.csv", running: true, at: 1 };
    const search = { kind: "search", act: "search", label: "threads.com", running: true, at: 2 };
    expect(segnoLiveStatus(segnoLive({ work: null, steps: [] }), ko)).toEqual({
      label: undefined,
      mark: null,
      running: false,
    });
    expect(segnoLiveStatus(segnoLive({ work: null, steps: [{ ...file, running: false }] }), ko)).toEqual({
      label: "정산_12월.csv 읽음",
      mark: "file",
      running: false,
    });
    expect(segnoLiveStatus(segnoLive({ work: "file", steps: [file, { ...search, running: false }] }), ko)).toEqual({
      label: "정산_12월.csv 읽는 중",
      mark: "file",
      running: true,
    });
    expect(segnoLiveStatus(segnoLive({ work: "search", steps: [file, search] }), ko)).toEqual({
      label: "threads.com 찾는 중",
      mark: "search",
      running: true,
    });
    expect(segnoLiveLabel(segnoLive({ work: "search", steps: [search] }), (text) => text)).toBe("Searching threads.com");
    expect(segnoLiveStatus(segnoLive({ work: "file" }), ko)).toEqual({
      label: "작업 중…",
      mark: "file",
      running: true,
    });
  });

  it("opens the typing bubble to the turn's latest steps, a thinking line last while no tool runs", () => {
    const step = (label: string, at: number, running = false) => ({ kind: "file", act: "read", label, running, at });
    const thinking = segnoLive({ work: null, steps: [step("a.md", 1), step("b.md", 2), step("c.md", 3), step("d.md", 4)] });
    expect(segnoTypingLines(thinking).map((line) => [line.verb, line.label, line.now])).toEqual([
      ["Read", "b.md", false],
      ["Read", "c.md", false],
      ["Read", "d.md", false],
      ["Thinking it over", "", true],
    ]);
    const working = segnoLive({ work: "search", steps: [step("a.md", 1), { kind: "search", act: "search", label: "정산", running: true, at: 2 }] });
    expect(segnoTypingLines(working).map((line) => [line.mark, line.verb, line.now])).toEqual([
      ["file", "Read", false],
      ["search", "Searching", true],
    ]);
    expect(segnoLive({ work: "x", steps: [{ act: "dance", label: "y", at: 1 }, { label: 3 }] })).toEqual({
      work: "other",
      steps: [{ kind: "other", act: "other", label: "y", running: false, at: 1 }],
    });
    expect(sameSegnoLive(thinking, segnoLive({ work: null, steps: thinking.steps }))).toBe(true);
    expect(sameSegnoLive(thinking, working)).toBe(false);
  });

  it("words every step line in Korean with the step's own words first", () => {
    const exact = (dictionary as { exact: Record<string, string> }).exact;
    for (const act of ["search", "read", "write", "run", "other"])
      for (const running of [true, false]) {
        const [line] = segnoTypingLines(segnoLive({ work: running ? "other" : null, steps: [{ kind: "other", act, label: "x", running, at: 1 }] }));
        expect(exact[`${line!.verb} <0/>`]).toMatch(/^<0\/> /);
      }
  });

  it("starts the person's turn at their latest message", () => {
    expect(segnoTurnStart(segnoChatItems([message("a", "user", 0), message("b", "assistant", 1_000), message("c", "user", 2_000)]))).toBe(base + 2_000);
    expect(segnoTurnStart(segnoChatItems([message("b", "assistant", 1_000)]))).toBeNull();
  });

  it("draws the latest days that have messages, and cuts them by day", () => {
    const day = 24 * 60 * 60_000;
    // Four days with messages, and a quiet week between the first and the rest.
    const items = segnoChatItems([
      message("d0", "user", -10 * day),
      message("d1a", "user", -2 * day),
      message("d1b", "assistant", -2 * day + 60_000),
      message("d2", "user", -day),
      message("d3a", "user", 0),
      message("d3b", "assistant", 60_000),
    ]);
    const start = segnoDrawStart(items, 3);
    expect(items[start]).toMatchObject({ kind: "separator", id: "separator:d1a" });
    expect(segnoDrawStart(items, 4)).toBe(0);
    expect(segnoDrawStart(items, 9)).toBe(0);
    expect(segnoDays(items, start).map((range) => items.slice(range.from, range.to).filter((item) => item.kind === "bubble").map((item) => item.id))).toEqual([
      ["d1a", "d1b"],
      ["d2"],
      ["d3a", "d3b"],
    ]);
    const first = items.findIndex((item) => item.id === "d0");
    expect(segnoDaysThrough(items, first)).toBe(4);
    expect(segnoDrawStart(items, segnoDaysThrough(items, first))).toBeLessThanOrEqual(first);
  });

  it("springs in only bubbles newer than what the room knew; earlier history loads in still", () => {
    const known = { ids: new Set(["b", "c"]), latest: 200 };
    expect(arrivals([{ id: "a", at: 100 }, { id: "b", at: 150 }, { id: "c", at: 200 }], known)).toEqual([]);
    expect(arrivals([{ id: "a", at: 100 }, { id: "c", at: 200 }, { id: "d", at: 260 }], known)).toEqual(["d"]);
    expect(arrivals([{ id: "d", at: 260 }, { id: "e", at: 260 }], known)).toEqual(["e"]);
  });
});

describe("the person's pictures", () => {
  const image = { type: "image", id: "img-1", name: "image.png", mimeType: "image/png", sizeBytes: 10 } as const;
  const file = { type: "file", id: "file-1", name: "notes.pdf", mimeType: "application/pdf", sizeBytes: 10 } as const;

  it("drops the picture's context link from the words and keeps other links as their label", () => {
    expect(personText("이거 봐 ![image.png](t3-context://v1/image/image_275a022f)")).toBe("이거 봐");
    expect(personText("[notes.pdf](t3-context://v1/file/file_1) 읽어 줘")).toBe("notes.pdf 읽어 줘");
  });

  it("draws pictures in the bubble and lists only the other files by name", () => {
    const [bubble] = segnoChatItems([
      { id: "m1", role: "user", text: "![image.png](t3-context://v1/image/image_1)", createdAt: "2026-10-21T10:00:00Z", streaming: false, attachments: [image, file] },
    ]).filter((item) => item.kind === "bubble");
    expect(bubble).toMatchObject({ text: "", images: [image], attachmentNames: ["notes.pdf"] });
  });
});

describe("files that came by path", () => {
  it("takes the person's messenger files out of the words and keeps them to draw", () => {
    const [bubble] = segnoChatItems([
      { id: "t1", role: "user", text: "이거 봐\n\n![1-a.jpg](</home/received/1-a.jpg>)\n\n[b.pdf](</home/received/b.pdf>)", createdAt: "2026-10-21T10:00:00Z", streaming: false },
    ]).filter((item) => item.kind === "bubble");
    expect(bubble).toMatchObject({
      text: "이거 봐",
      files: "![1-a.jpg](</home/received/1-a.jpg>)\n\n[b.pdf](</home/received/b.pdf>)",
    });
  });

  it("leaves the person's own words alone, links and blank lines included", () => {
    const words = "봐 [이거](</tmp/x.png>) 어때\n\n\n둘째 줄";
    expect(splitFileLines(words)).toEqual({ words, files: "" });
  });

  it("keeps the companion's file lines in its words, for its markdown to draw", () => {
    const text = "만들었어\n\n![shot.png](</out/shot.png>)";
    const [bubble] = segnoChatItems([
      { id: "s1", role: "assistant", text, createdAt: "2026-10-21T10:00:00Z", streaming: false },
    ]).filter((item) => item.kind === "bubble");
    expect(bubble).toMatchObject({ text, files: "" });
  });

  it("reads a file line as its name in a preview", () => {
    expect(previewText("만들었어\n\n![shot.png](</out/shot.png>)\n\n[page.html](</out/page.html>)")).toBe(
      "만들었어\n\nshot.png\n\npage.html",
    );
  });
});

describe("the room's timeline at its left edge", () => {
  it("marks each turn at the person's first bubble, with the companion's answer before the person speaks again", () => {
    const items = segnoChatItems([
      message("hello", "assistant", 0, "좋은 아침"),
      message("ask", "user", 60_000, "폴라리스 빼고"),
      message("more", "user", 70_000, "나머지만 세션 띄워"),
      message("ok", "assistant", 120_000, "고쳤어"),
      message("done", "assistant", 130_000, "네 개 띄웠어"),
      message("next", "user", 200_000, "고마워"),
    ]);
    const marks = segnoTurnMarks(items);
    expect(marks.map((mark) => [mark.id, mark.userText, mark.assistantText])).toEqual([
      ["ask", "폴라리스 빼고\n나머지만 세션 띄워", "고쳤어\n네 개 띄웠어"],
      ["next", "고마워", null],
    ]);
    expect(items[marks[0]!.rowIndex]).toMatchObject({ kind: "bubble", id: "ask" });
  });

  it("names a turn of only pictures and files by their names", () => {
    const image = { type: "image", id: "img-1", name: "image.png", mimeType: "image/png", sizeBytes: 10 } as const;
    const items = segnoChatItems([
      { id: "pic", role: "user", text: "![image.png](t3-context://v1/image/image_1)", createdAt: "2026-10-21T10:00:00Z", streaming: false, attachments: [image] },
    ]);
    expect(segnoTurnMarks(items)).toMatchObject([{ id: "pic", userText: "image.png", assistantText: null }]);
  });
});

describe("the work between bubbles (user f8828a9f)", () => {
  const items = segnoChatItems([message("a", "user", 0), message("b", "assistant", 60_000), message("c", "user", 120_000)]);
  const at = (offset: number) => base + offset;

  it("puts the work behind a reply above it, work that led to no reply on its own line, and what runs now last", () => {
    const spans = segnoSpans(items, { writing: false, partial: false });
    expect(spans.boundaries).toEqual([at(0), at(60_000), at(120_000)]);
    expect(spans.after).toBeUndefined();
    expect(spans.before.get("a")).toEqual({ index: 0, after: null, until: at(0), placement: "quiet" });
    expect(spans.before.get("b")).toEqual({ index: 1, after: at(0), until: at(60_000), placement: "attached" });
    expect(spans.before.get("c")).toEqual({ index: 2, after: at(60_000), until: at(120_000), placement: "quiet" });
    expect(spans.tail).toEqual({ index: 3, after: at(120_000), until: null, placement: "quiet" });
    expect(segnoSpans(items, { writing: true, partial: false }).tail.placement).toBe("live");
    expect(segnoSpans([], { writing: true, partial: false }).tail.placement).toBe("quiet");
  });

  it("does not read the whole conversation before the first loaded bubble while earlier history is not loaded", () => {
    const spans = segnoSpans(items, { writing: false, partial: true });
    expect(spans.after).toBe(at(0));
    expect(spans.before.get("a")?.after).toBe(at(0));
  });

  it("names each kind of wake by its own name; only a heartbeat is called one (user ffaeed47)", () => {
    expect(new Set([WAKE_LABELS.inbox, WAKE_LABELS.heartbeat, WAKE_LABELS.call]).size).toBe(3);
  });

  it("names the activity link and elapsed time in the room's language", () => {
    expect(dictionary.exact["View activity"]).toBe("활동 보기");
    expect(spanDuration(392 * 60_000, "ko-KR")).toBe("6시간 32분");
    expect(spanDuration(41_000, "en-US")).toBe("41s");
    expect(spanDuration(200, "en-US")).toBe("1s");
    expect(spanDuration(3 * 60_000, "en-US")).toBe("3m");
    expect(spanDuration(80 * 60_000, "en-US")).toBe("1h 20m");
    expect(spanDuration(41_000, "ko-KR")).toBe("41초");
  });
});

describe("splitHtmlFileLines", () => {
  it("extracts standalone local HTML links from companion replies while keeping prose and non-HTML links", () => {
    const input = [
      "이번 주 지표 정리했어.",
      "",
      "[weekly-report.html](</tmp/주간 리포트/weekly-report.html>)",
      "",
      "[summary.pdf](</tmp/summary.pdf>)",
      "",
      "[chart.htm](file:///tmp/chart%201.htm?v=2)",
    ].join("\n");
    expect(splitHtmlFileLines(input)).toEqual({
      text: "이번 주 지표 정리했어.\n\n[summary.pdf](</tmp/summary.pdf>)",
      htmlFiles: [
        { label: "weekly-report.html", path: "/tmp/주간 리포트/weekly-report.html" },
        { label: "chart.htm", path: "/tmp/chart 1.htm" },
      ],
    });
  });

  it("ignores external web URLs, inline prose links, images, and fenced code blocks", () => {
    const input = [
      "[외부 사이트](https://example.com/report.html)",
      "문장 중간 [링크](/tmp/inline.html)는 그대로 둠",
      "![pic](/tmp/pic.html)",
      "```markdown",
      "[inside-fence.html](</tmp/inside.html>)",
      "```",
    ].join("\n");
    expect(splitHtmlFileLines(input)).toEqual({
      text: input,
      htmlFiles: [],
    });
  });
});
