import { describe, expect, it } from "vite-plus/test";
import { compareProposal, proposalMarkup } from "./rubatoProposal.ts";

describe("proposal review", () => {
  it("aligns Markdown blocks and folds consecutive matches, including repeated paragraphs", () => {
    const { changes, counts, preview } = compareProposal(
      "## 제목\n같아\n\n삭제\n\n같아\n\n원래\n\n끝",
      "## 제목\n같아\n\n같아\n\n**바꿈**\n\n추가\n\n끝",
    );
    expect(changes.map((c) => c.kind)).toEqual(["unchanged", "removed", "unchanged", "modified", "added", "unchanged"]);
    expect(changes[0]).toMatchObject({ blocks: [{ source: "## 제목" }, { source: "같아" }] });
    expect(counts).toEqual({ modified: 1, added: 1, removed: 1 });
    expect(preview.map(({ block, changed }) => [block.source, changed])).toEqual([
      ["## 제목", false], ["같아", false], ["같아", false], ["**바꿈**", true], ["추가", true], ["끝", false],
    ]);
  });
  it("keeps loose lists, quotes and fenced code intact", () => {
    const blocks = ["- one\n\n- two", "> quote\n>\n> more", "~~~md\n## text\n\n- code\n~~~"];
    const { preview } = compareProposal("", blocks.join("\n\n").replaceAll("\n", "\r\n"));
    expect(preview.map(({ block }) => block.source)).toEqual(blocks);
    expect(preview.map(({ block }) => block.node.type)).toEqual(["list", "blockquote", "code"]);
  });
  it("shows a complete removal and an unchanged document without invented text", () => {
    expect(compareProposal("a", "").preview).toEqual([]);
    expect(compareProposal("a", "").counts.removed).toBe(1);
    expect(compareProposal("a", "a").changes).toMatchObject([{ kind: "unchanged" }]);
    expect(compareProposal("", "").changes).toEqual([]);
  });
  it("does not turn raw HTML, links or images into active content", () => {
    const { preview } = compareProposal("", "<script>alert(1)</script>\n\n[link](https://example.com) ![image](img.png)");
    const rendered = JSON.stringify(preview.map(({ block }) => proposalMarkup(block)));
    expect(rendered).not.toMatch(/"tagName":"(a|img|script)"/);
    expect(rendered).toContain("example.com");
    expect(rendered).toContain("img.png");
  });
  it("bounds large rewrites without dropping either edge or the final text", () => {
    const document = (prefix: string) => ["start", ...Array.from({ length: 800 }, (_, i) => prefix + i), "end"];
    const result = compareProposal(document("a").join("\n\n"), document("b").join("\n\n"));
    expect(result.counts.modified).toBe(800);
    expect(result.preview.map(({ block }) => block.source)).toEqual(document("b"));
  });
});
