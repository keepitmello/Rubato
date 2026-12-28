import { expect, it, vi } from "vite-plus/test";
import { pollSnapshot } from "./rubatoPollSnapshot";
import { boundedTextCache } from "./rubatoBoundedCache";

it.each(["proposals", "spans", "calls", "items"])("shares %s across unchanged and legacy polls", field => {
  const rows = [{id: 1}, {id: 2}];
  const first = pollSnapshot(undefined, { [field]: rows, revision: "a" }, field);
  const decode = vi.fn(() => []);
  expect(pollSnapshot(first, { unchanged: true, revision: "a" }, field, decode)).toBe(first);
  expect(decode).not.toHaveBeenCalled();
  expect(pollSnapshot(first, structuredClone(rows), field).rows).toBe(first.rows);
  const changed = pollSnapshot(first, { [field]: [{id: 1}, {id: 3}], revision: "b" }, field);
  expect(changed.rows[0]).toBe(first.rows[0]);
  expect(changed.rows[1]).not.toBe(first.rows[1]);
});
it("evicts cold entries and bypasses oversized documents", () => {
  const parse = boundedTextCache(2, 10, text => ({text}));
  const a = parse("a"); const b = parse("b");
  expect(parse("a")).toBe(a);
  parse("c");
  expect(parse("b")).not.toBe(b);
  expect(parse("x".repeat(11))).not.toBe(parse("x".repeat(11)));
});

import { INLINE_TABLE_ROWS, mergeTableHeights } from "./rubatoMarkdownSegments";
import { svgFenceTitles } from "./rubatoSvgFigure";
import { markdownWithLiteralSingleTildes } from "./rubatoSingleTilde";
it("merges both sticky sides without invalidating unchanged rows", () => {
  expect(INLINE_TABLE_ROWS).toBeLessThanOrEqual(25);
  const start = mergeTableHeights({}, {0: {left: 18, right: 20}, 1: {left: 44}});
  expect(mergeTableHeights(start, {1: {left: 44}})).toBe(start);
  const next = mergeTableHeights(start, {1: {right: 41}});
  expect(next[1]).toEqual({left: 44, right: 41});
  expect(next[0]).toBe(start[0]);
});
it("caches SVG titles and keeps strikethrough and escaped tildes intact", () => {
  const markdown = '```svg title="test"\n<svg/>\n```';
  expect(svgFenceTitles(markdown)).toBe(svgFenceTitles(markdown));
  const double = "~~strike~~ \\~";
  expect(markdownWithLiteralSingleTildes(double)).toBe(double);
  expect(markdownWithLiteralSingleTildes("a~b")).toBe("a\\~b");
});
