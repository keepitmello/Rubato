import { describe, expect, it } from "vite-plus/test";

import {
  buildMobileHtmlPreviewDocument,
  centerAlertBody,
  computeMobileTableLayout,
  hasRubatoBlockSegments,
  mobileHtmlPreviewHeight,
  parseTableCell,
  splitRubatoMarkdownSegments,
} from "./rubatoMarkdownSegments";

describe("splitRubatoMarkdownSegments", () => {
  it("extracts GFM tables with data-tone spans and preserves surrounding prose", () => {
    const md = [
      "12일 치인데 **체감 차이가 꽤 커.**",
      "",
      "| 영역 | 패치 수 | 체감 변화 | 핵심 내용 |",
      "|---|---:|---|---|",
      '| 서버·Git·메모리 | 46개 | <span data-tone="good">매우 큼</span> | 턴 종료 즉시 완료 |',
      '| 모바일 | 11개 | <span data-tone="warn">모바일 한정</span> | 목록 스크롤 버벅임 제거 |',
      "",
      "일상 사용에서 제일 크게 느껴질 4가지",
    ].join("\n");

    expect(hasRubatoBlockSegments(md)).toBe(true);
    const segments = splitRubatoMarkdownSegments(md);
    expect(segments.map((s) => s.kind)).toEqual(["markdown", "table", "markdown"]);

    const table = segments[1]!;
    expect(table.kind).toBe("table");
    if (table.kind !== "table") return;
    expect(table.headers.map((h) => h.plainText)).toEqual([
      "영역",
      "패치 수",
      "체감 변화",
      "핵심 내용",
    ]);
    expect(table.alignments).toEqual(["left", "right", "left", "left"]);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]![2]).toMatchObject({
      plainText: "매우 큼",
      tone: "good",
      runs: [{ text: "매우 큼", tone: "good", bold: true }],
    });
    expect(table.rows[1]![2]).toMatchObject({
      plainText: "모바일 한정",
      tone: "warn",
    });
  });

  it("ignores tables and <details> inside fenced code blocks", () => {
    const md = [
      "예시:",
      "```markdown",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
      "<details><summary>안쪽</summary>본문</details>",
      "```",
    ].join("\n");

    const segments = splitRubatoMarkdownSegments(md);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.kind).toBe("markdown");
  });

  it("extracts <details> blocks with summary, body, and open state", () => {
    const md = [
      "결론 한 줄.",
      "",
      "<details>",
      "<summary>자세히 보기</summary>",
      "",
      "- 첫 번째 근거",
      "- 두 번째 근거",
      "</details>",
      "",
      "<details open><summary>펼친 항목</summary>내용</details>",
    ].join("\n");

    const segments = splitRubatoMarkdownSegments(md);
    expect(segments.map((s) => s.kind)).toEqual(["markdown", "details", "details"]);
    expect(segments[1]).toMatchObject({
      kind: "details",
      summary: "자세히 보기",
      defaultOpen: false,
    });
    expect(segments[2]).toMatchObject({
      kind: "details",
      summary: "펼친 항목",
      body: "내용",
      defaultOpen: true,
    });
  });
});

describe("parseTableCell", () => {
  it("parses inline code, bold, links, line breaks, and tone spans", () => {
    const cell = parseTableCell(
      '**굵게** `code` <span data-tone="bad">퇴보</span> [링크](https://example.com)<br>다음줄',
    );
    expect(cell.tone).toBe("bad");
    expect(cell.runs).toEqual([
      { text: "굵게", bold: true },
      { text: " " },
      { text: "code", code: true },
      { text: " " },
      { text: "퇴보", tone: "bad", bold: true },
      { text: " " },
      { text: "링크", href: "https://example.com" },
      { text: "\n" },
      { text: "다음줄" },
    ]);
  });
});

describe("computeMobileTableLayout", () => {
  it("uses fit mode (zero horizontal scroll) for 2..4 column tables on a 358pt phone width", () => {
    const headers = ["영역", "패치 수", "체감 변화", "핵심 내용"].map(parseTableCell);
    const rows = [
      ["서버·Git·메모리", "46개", "매우 큼", "턴 종료 즉시 완료, Git 호출 대폭 축소"].map(
        parseTableCell,
      ),
      ["모바일", "11개", "모바일 한정", "목록 스크롤 버벅임 제거"].map(parseTableCell),
    ];
    const layout = computeMobileTableLayout(headers, rows, 358, 12);
    expect(layout.mode).toBe("fit");
    if (layout.mode !== "fit") return;
    const sum = layout.columnWidths.reduce((a, b) => a + b, 0);
    expect(sum).toBe(358);
    // Description column gets the widest share.
    expect(layout.columnWidths[3]!).toBeGreaterThan(layout.columnWidths[1]!);
  });

  it("uses sticky first-column mode for 5+ column tables", () => {
    const headers = ["모델", "입력", "출력", "속도", "컨텍스트", "체감"].map(parseTableCell);
    const rows = [
      ["Claude Opus", "$15", "$75", "보통", "200K", "최상"].map(parseTableCell),
      ["Gemini Neon", "$1.25", "$5", "매우 빠름", "1M", "가성비"].map(parseTableCell),
    ];
    const layout = computeMobileTableLayout(headers, rows, 358, 12);
    expect(layout.mode).toBe("sticky");
    if (layout.mode !== "sticky") return;
    expect(layout.firstColumnWidth).toBeGreaterThanOrEqual(84);
    expect(layout.firstColumnWidth).toBeLessThanOrEqual(132);
    expect(layout.otherColumnWidths).toHaveLength(5);
  });
});

describe("html preview segments", () => {
  it("keeps the inline frame still when the browser reports the viewport back", () => {
    let height = 320;
    for (let report = 0; report < 30; report++) height = mobileHtmlPreviewHeight(height, 1024);
    expect(height).toBe(320);
    expect(mobileHtmlPreviewHeight(422.2, 1024)).toBe(423);
    expect(mobileHtmlPreviewHeight(100, 1024)).toBe(180);
    expect(mobileHtmlPreviewHeight(803, 375)).toBe(206);
    expect(mobileHtmlPreviewHeight(320, 402)).toBe(221);
    expect(mobileHtmlPreviewHeight(100, 300)).toBe(165);
    expect(mobileHtmlPreviewHeight(803, 1024)).toBe(560);
  });
  it("splits ```html preview and ```html-preview fences while keeping plain ```html as markdown", () => {
    const md = [
      "앞 설명",
      "",
      '```html preview title="프레임리스 PIP 시안"',
      "<div><button>확인</button></div>",
      "```",
      "",
      "```html",
      "<p>plain code</p>",
      "```",
      "",
      "~~~html-preview title='두 번째 시안'",
      "<!doctype html><html><body>Hi</body></html>",
      "~~~",
    ].join("\n");

    expect(hasRubatoBlockSegments(md)).toBe(true);
    const segments = splitRubatoMarkdownSegments(md);
    expect(segments.map((s) => s.kind)).toEqual(["markdown", "html-preview", "markdown", "html-preview"]);
    const first = segments[1]!;
    expect(first.kind).toBe("html-preview");
    if (first.kind === "html-preview") {
      expect(first.title).toBe("프레임리스 PIP 시안");
      expect(first.isComplete).toBe(true);
      expect(first.code).toBe("<div><button>확인</button></div>");
    }
    const middle = segments[2]!;
    expect(middle.kind).toBe("markdown");
    if (middle.kind === "markdown") {
      expect(middle.content).toContain("```html\n<p>plain code</p>\n```");
    }
    const second = segments[3]!;
    expect(second.kind).toBe("html-preview");
    if (second.kind === "html-preview") {
      expect(second.title).toBe("두 번째 시안");
      expect(second.isComplete).toBe(true);
    }
  });

  it("marks an unclosed html preview fence as streaming (isComplete: false)", () => {
    const md = '```html preview title="스트리밍"\n<div>loading';
    const segments = splitRubatoMarkdownSegments(md);
    expect(segments).toHaveLength(1);
    const seg = segments[0]!;
    expect(seg.kind).toBe("html-preview");
    if (seg.kind === "html-preview") {
      expect(seg.isComplete).toBe(false);
      expect(seg.title).toBe("스트리밍");
    }
  });

  it("wraps html preview documents with strict CSP and ReactNativeWebView height reporter", () => {
    const wrapped = buildMobileHtmlPreviewDocument("<div>Hello</div>", { dark: true, background: "#101418", foreground: "#e8eaee" });
    expect(wrapped).toContain("Content-Security-Policy");
    expect(wrapped).toContain("default-src 'none'");
    expect(wrapped).toContain("color-scheme:dark");
    expect(wrapped).toContain("background: #101418;");
    expect(wrapped).toContain("color: #e8eaee;");
    expect(wrapped).toContain("ReactNativeWebView");
    expect(wrapped).toContain("<div>Hello</div>");

    const fullDoc = buildMobileHtmlPreviewDocument("<!doctype html><html><head><title>T</title></head><body><p>A</p></body></html>", { dark: false, background: "#fafafa", foreground: "#202024" });
    expect(fullDoc).toContain("Content-Security-Policy");
    expect(fullDoc).toContain("color-scheme:light");
    expect(fullDoc).toContain("rubato-html-height");
  });
});

describe("markdown alerts", () => {
  it("centers a short paragraph but not structured or long bodies", () => {
    expect(centerAlertBody("**백업**이 끝날 때까지 기다려 주세요.")).toBe(true);
    for (const body of ["first\n\nsecond", "- item", "1. item", "```js\nf()\n```", "    code", "long prose ".repeat(15)]) {
      expect(centerAlertBody(body)).toBe(false);
    }
  });

  it.each(["note", "tip", "important", "warning", "caution"])("segments %s and keeps body markdown", (alert) => {
    const markdown = `before\r\n > [!${alert.toUpperCase()}]\r\n > **bold**\r\n >\r\n > - [link](https://example.org)\r\nafter`;
    expect(hasRubatoBlockSegments(markdown)).toBe(true);
    expect(splitRubatoMarkdownSegments(markdown)).toMatchObject([
      { kind: "markdown", content: "before" },
      { kind: "alert", alert, body: "**bold**\n\n- [link](https://example.org)" },
      { kind: "markdown", content: "after" },
    ]);
  });

  it("keeps examples and ordinary quotes intact", () => {
    const content = "~~~md\n> [!TIP]\n> hello\n~~~\n> quote\n> [!NOTE] inline\n> [!OTHER]\n    > [!TIP]";
    expect(splitRubatoMarkdownSegments(content)).toMatchObject([{ kind: "markdown", content }]);
  });

  it("separates adjacent and streaming alerts without splitting quoted code", () => {
    const content = ">[!tip]\n> ```md\n> [!WARNING]\n> ```\n> [!NOTE]";
    expect(splitRubatoMarkdownSegments(content)).toMatchObject([
      { kind: "alert", alert: "tip", body: "```md\n[!WARNING]\n```" },
      { kind: "alert", alert: "note", body: "" },
    ]);
  });

  it("recognizes the assistant's insight delimiters and resumes ordinary markdown", () => {
    expect(splitRubatoMarkdownSegments("`★ Insight ───`\nhello\n`───`\nafter")).toMatchObject([
      { kind: "alert", alert: "insight", body: "hello" }, { kind: "markdown", content: "after" },
    ]);
  });
});
