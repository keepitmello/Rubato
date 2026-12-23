import { describe, expect, it } from "vite-plus/test";
import { chooseAll, chooseEdit, compareProposal, inlineProposal, proposalMarkup, reviewCopy, reviewDecision, reviewGroups, reviewItems } from "./rubatoProposal.ts";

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

describe("persona bundle", () => {
  const one = { id: "a", label: "voice", status: "open", piece: "soul", before: "a🐺 a", after: "a🐶 a" } as const;
  const items = [one, { ...one, id: "b", piece: "identity" }, { ...one, id: "c" }];
  it("adapts flat cards and groups scattered edits in stable order", () => {
    expect(reviewItems(one)).toEqual([one]);
    expect(reviewGroups(items)).toEqual([{ piece: "Soul", edits: [one, items[2]] }, { piece: "Identity", edits: [items[1]] }]);
    expect(reviewCopy("ko").summary({ ...one, items })).toBe("Soul 2건 · Identity 1건");
    expect(inlineProposal(one)).toEqual({ prefix: "a", suffix: " a", removed: "🐺", added: "🐶" });
    expect(inlineProposal({ before: "## x\n", after: "" }).removed).toBe("## x\n");
  });
  it("keeps drafts locally but drops removed, blank and re-checked notes from the wire", () => {
    const words = reviewCopy("ko", "루");
    const initial = chooseEdit(chooseEdit({}, "old", false, "removed"), "a", false, "  이대로  ");
    const none = chooseAll(initial, items, false);
    expect(words.selection(reviewDecision(items, none))).toBe("모두 원문 유지");
    expect(words.confirm(0)).toBe("그대로 두기");
    const some = chooseEdit(chooseEdit(none, "b", true, "ignored"), "c", false, "  ");
    expect(reviewDecision(items, some)).toEqual({ applyIds: ["b"], declineIds: ["a", "c"], reasons: { a: "이대로" } });
    const all = reviewDecision(items, chooseAll(some, items, true));
    expect(all.reasons).toEqual({});
    expect(words.selection(all)).toBe("3건 모두 선택됨");
    expect(words.reason).toBe("루에게 남길 이유 (선택)");
    expect(reviewCopy("ko").reason).toBe("이유 남기기 (선택)");
  });
});
