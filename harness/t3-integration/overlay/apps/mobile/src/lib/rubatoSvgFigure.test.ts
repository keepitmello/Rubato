import type { XmlAST } from "react-native-svg";
import { describe, expect, it } from "vite-plus/test";

import { markdownForNativeParsing } from "./markdownDocument";
import { splitRubatoMarkdownSegments } from "./rubatoMarkdownSegments";
import {
  normalizeSvgFences,
  resolveMobileSvgDisplaySize,
  safeSvgTree,
  svgFenceTitles,
} from "./rubatoSvgFigure";

const svg = '<svg viewBox="0 0 120 60"><circle cx="30" cy="30" r="20" stroke="currentColor"/></svg>';

describe("svgFenceTitles", () => {
  it("reads each svg fence's title back from the reply, keyed by its code", () => {
    const markdown = [
      "앞말",
      "",
      '```svg title="형태 차이를 설명하기 위한 개략도"',
      svg,
      "```",
      "",
      "````svg",
      "<svg/>",
      "````",
      "",
      "~~~svg title='두 번째'",
      '<svg width="10" height="10"/>',
      "~~~",
    ].join("\n");
    const titles = svgFenceTitles(markdown);
    expect(titles.get(svg)).toBe("형태 차이를 설명하기 위한 개략도");
    expect(titles.get('<svg width="10" height="10"/>')).toBe("두 번째");
    expect(titles.has("<svg/>")).toBe(false);
  });
});

describe("safeSvgTree", () => {
  // The shape react-native-svg's parser hands its middleware: attributes already camel-cased.
  const node = (tag: string, props: Record<string, unknown> = {}, children: (XmlAST | string)[] = []) =>
    ({ tag, props, children, parent: null, Tag: () => null }) as unknown as XmlAST;

  it("drops what could fetch or open anything and keeps the drawing", () => {
    const tree = safeSvgTree(
      node("svg", { viewBox: "0 0 10 10", onPress: "x" }, [
        node("defs", {}, [node("linearGradient", { id: "g" })]),
        node("rect", { fill: "url(#g)" }),
        node("rect", { fill: "url(https://x.test/a)", stroke: "currentColor" }),
        node("use", { href: "#g" }),
        node("use", { xlinkHref: "https://x.test/b#g" }),
        node("image", { href: "https://x.test/c.png" }),
        node("a", { href: "https://x.test" }, [node("text", {}, ["link"])]),
        node("style", {}, ["*{}"]),
        node("foreignObject"),
        node("text", { style: { fill: "url(https://x.test/d)" } }, ["G Pro X"]),
      ]),
    );
    const markup = JSON.stringify(tree, (key, value) => (key === "parent" || key === "Tag" ? undefined : value));
    expect(tree.props).not.toHaveProperty("onPress");
    expect(tree.children.map((child) => (typeof child === "string" ? child : child.tag))).toEqual([
      "defs",
      "rect",
      "rect",
      "use",
      "use",
      "text",
    ]);
    expect(markup).toContain("url(#g)");
    expect(markup).toContain('"href":"#g"');
    expect(markup).toContain("currentColor");
    expect(markup).toContain("G Pro X");
    expect(markup).not.toContain("x.test");
  });
});

describe("toned cells", () => {
  it("puts the tone's dot before a toned cell's words on the phone", () => {
    const markdown =
      '| 항목 | 차이 |\n|---|---|\n| 무게 | <span data-tone="good">매우 큼</span> |\n| 휠 | <span data-tone="bad">소폭 퇴보</span> |';
    const parsed = markdownForNativeParsing(markdown);
    expect(parsed).toContain("🟢 매우 큼");
    expect(parsed).toContain("🔴 소폭 퇴보");
    expect(parsed).not.toContain("<span");
  });
});

describe("resolveMobileSvgDisplaySize", () => {
  it("fills the full available width on mobile even when source width is smaller than viewport", () => {
    expect(resolveMobileSvgDisplaySize({ sourceWidth: 200, sourceHeight: 100, availableWidth: 358 })).toEqual({
      width: 358,
      height: 179,
    });
  });

  it("scales wide SVGs down cleanly to available width", () => {
    expect(resolveMobileSvgDisplaySize({ sourceWidth: 680, sourceHeight: 280, availableWidth: 340 })).toEqual({
      width: 340,
      height: 140,
    });
  });

  it("bounds very tall SVGs to the max height while keeping aspect ratio", () => {
    const size = resolveMobileSvgDisplaySize({ sourceWidth: 300, sourceHeight: 900, availableWidth: 350 });
    expect(size).not.toBeNull();
    expect(size!.height).toBeLessThanOrEqual(508);
    expect(size!.width).toBeLessThan(350);
  });

  it("keeps tiny icon-sized SVGs at their intrinsic size", () => {
    expect(resolveMobileSvgDisplaySize({ sourceWidth: 24, sourceHeight: 24, availableWidth: 358 })).toEqual({
      width: 24,
      height: 24,
    });
  });
});

describe("normalizeSvgFences", () => {
  it("repairs header-merged <svg> attributes and a missing closing fence without swallowing following prose or tables", () => {
    const broken = [
      "### 2. 유령 턴은 왜 생기는 거야?",
      "",
      '```svg title="유령 턴이 생기고 6초 이상 밀리는 실제 흐름" viewBox="0 0 660 215" xmlns="http://www.w3.org/2000/svg">',
      "  <!-- Timeline axis -->",
      '  <line x1="30" y1="36" x2="630" y2="36" stroke="currentColor" stroke-width="1.5"/>',
      '  <text x="50" y="22" fill="currentColor" font-size="11">0.0초</text>',
      "</svg>",
      "",
      "1. 말을 멈추고 0.8초 뒤 전송.",
      "",
      "| 항목 | 시간 |",
      "|---|---:|",
      "| 유령 턴 | +2.4초 |",
    ].join("\n");

    const repaired = normalizeSvgFences(broken);
    const expectedSvg = [
      '<svg viewBox="0 0 660 215" xmlns="http://www.w3.org/2000/svg">',
      "  <!-- Timeline axis -->",
      '  <line x1="30" y1="36" x2="630" y2="36" stroke="currentColor" stroke-width="1.5"/>',
      '  <text x="50" y="22" fill="currentColor" font-size="11">0.0초</text>',
      "</svg>",
    ].join("\n");

    expect(repaired).toContain('```svg title="유령 턴이 생기고 6초 이상 밀리는 실제 흐름"\n<svg viewBox="0 0 660 215" xmlns="http://www.w3.org/2000/svg">');
    expect(repaired).toContain("</svg>\n```\n\n1. 말을 멈추고 0.8초 뒤 전송.");
    expect(svgFenceTitles(repaired).get(expectedSvg)).toBe("유령 턴이 생기고 6초 이상 밀리는 실제 흐름");

    const segments = splitRubatoMarkdownSegments(repaired);
    expect(segments.some((segment) => segment.kind === "table")).toBe(true);
  });

  it("lifts a standalone title line above <svg> into the fence header", () => {
    const broken = [
      "```svg",
      'title="11월 15일 흐름"',
      '<svg viewBox="0 0 680 150" xmlns="http://www.w3.org/2000/svg">',
      '  <line x1="48" y1="20" x2="600" y2="20"/>',
      "</svg>",
      "```",
    ].join("\n");

    const repaired = normalizeSvgFences(broken);
    const expectedSvg = [
      '<svg viewBox="0 0 680 150" xmlns="http://www.w3.org/2000/svg">',
      '  <line x1="48" y1="20" x2="600" y2="20"/>',
      "</svg>",
    ].join("\n");
    expect(repaired).toBe(['```svg title="11월 15일 흐름"', expectedSvg, "```"].join("\n"));
    expect(svgFenceTitles(repaired).get(expectedSvg)).toBe("11월 15일 흐름");
  });

  it("leaves well-formed svg fences, streaming incomplete blocks, and other code fences untouched", () => {
    const wellFormed = [
      '```svg title="A -> B"',
      '<svg viewBox="0 0 100 50"><rect width="100" height="50"/></svg>',
      "```",
    ].join("\n");
    expect(normalizeSvgFences(wellFormed)).toBe(wellFormed);

    const streaming = [
      '```svg title="생성 중"',
      '<svg viewBox="0 0 100 50">',
      '  <rect width="100"',
    ].join("\n");
    expect(normalizeSvgFences(streaming)).toBe(streaming);

    const nestedInMarkdown = [
      "````markdown",
      '```svg title="예시" viewBox="0 0 100 50">',
      "  <rect/>",
      "</svg>",
      "````",
    ].join("\n");
    expect(normalizeSvgFences(nestedInMarkdown)).toBe(nestedInMarkdown);
  });
});
