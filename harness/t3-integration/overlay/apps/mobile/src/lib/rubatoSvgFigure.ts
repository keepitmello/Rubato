import { boundedTextCache } from "./rubatoBoundedCache";
import type { XmlAST } from "react-native-svg";

// The phone's half of a ```svg fence drawn as a picture (reply-visuals-edits.mjs). md4c hands the
// renderer only the fence's first word, so the caption is read back from the reply's own text.

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*svg\b([^\n]*)$/i;
const ANY_FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})([^\n]*)$/;
const SVG_FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})[ \t]*svg\b([^\n]*)$/i;
const FENCE_TITLE = /(?:^|\s)(?:title|file(?:name)?)=(?:"([^"]+)"|'([^']+)'|(\S+))/i;
const FENCE_TITLE_ATTR = /(?:^|\s)((?:title|file(?:name)?)\s*=\s*(?:"[^"]*"|'[^']*'|\S+))/i;
const SVG_HEADER_ATTR_HINT = /(?:^|\s)(?:viewBox|xmlns|width|height)\s*=|>\s*$/i;
const STANDALONE_TITLE_LINE = /^\s*(title\s*=\s*(?:"[^"]*"|'[^']*'))\s*$/i;

/**
 * Repairs common malformed ```svg fences emitted by models before markdown segmentation/parsing:
 * 1. Opening `<svg ...>` attributes merged onto the fence header line (e.g. ```svg title="..." viewBox="..." xmlns="...">)
 * 2. A standalone `title="..."` line placed right below ```svg before `<svg ...>`
 * 3. A missing closing ``` fence after `</svg>` (which otherwise swallows all following prose and tables)
 */
export function normalizeSvgFences(markdown: string): string {
  if (!/svg/i.test(markdown)) return markdown;
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const out: string[] = [];
  let changed = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const anyOpen = ANY_FENCE_OPEN.exec(line);
    if (!anyOpen) {
      out.push(line);
      continue;
    }

    const svgOpen = SVG_FENCE_OPEN.exec(line);
    const indent = anyOpen[1]!;
    const fence = anyOpen[2]!;
    const close = new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);

    if (!svgOpen) {
      out.push(line);
      i += 1;
      while (i < lines.length) {
        out.push(lines[i]!);
        if (close.test(lines[i]!)) break;
        i += 1;
      }
      continue;
    }

    const rest = svgOpen[3] ?? "";
    const titleMatch = FENCE_TITLE_ATTR.exec(rest);
    let headerTitle = titleMatch ? titleMatch[1]!.trim() : "";
    const withoutTitle = titleMatch
      ? `${rest.slice(0, titleMatch.index)} ${rest.slice(titleMatch.index + titleMatch[0].length)}`.trim()
      : rest.trim();
    const hasHeaderSvgAttrs = withoutTitle.length > 0 && SVG_HEADER_ATTR_HINT.test(withoutTitle);
    const headerSvgAttrs = hasHeaderSvgAttrs
      ? withoutTitle.replace(/^<svg\b/i, "").replace(/>\s*$/, "").trim()
      : "";

    const bodyLines: string[] = [];
    let closedLine: string | null = null;
    let synthesizedClose = false;
    let end = i + 1;

    while (end < lines.length) {
      const cur = lines[end]!;
      if (close.test(cur)) {
        closedLine = cur;
        break;
      }
      bodyLines.push(cur);
      if (/<\/svg>\s*$/i.test(cur)) {
        let lookahead = end + 1;
        while (lookahead < lines.length && lines[lookahead]!.trim() === "") lookahead += 1;
        if (lookahead >= lines.length || !close.test(lines[lookahead]!)) {
          synthesizedClose = true;
          break;
        }
      }
      end += 1;
    }

    const firstNonEmptyIdx = bodyLines.findIndex((entry) => entry.trim().length > 0);
    let injectedOpenTag: string | null = null;

    if (firstNonEmptyIdx >= 0) {
      const firstNonEmpty = bodyLines[firstNonEmptyIdx]!;
      if (headerSvgAttrs && !/^\s*<svg\b/i.test(firstNonEmpty)) {
        injectedOpenTag = `<svg ${headerSvgAttrs}>`;
      } else {
        const standaloneTitle = STANDALONE_TITLE_LINE.exec(firstNonEmpty);
        if (standaloneTitle) {
          const nextNonEmptyIdx = bodyLines.findIndex(
            (entry, idx) => idx > firstNonEmptyIdx && entry.trim().length > 0,
          );
          if (nextNonEmptyIdx >= 0 && /^\s*<svg\b/i.test(bodyLines[nextNonEmptyIdx]!)) {
            if (!headerTitle) headerTitle = standaloneTitle[1]!.trim();
            bodyLines.splice(firstNonEmptyIdx, 1);
            changed = true;
          }
        }
      }
    }

    if (injectedOpenTag || synthesizedClose || changed) {
      const rebuiltHeader =
        injectedOpenTag || (headerTitle && !titleMatch)
          ? `${indent}${fence}svg${headerTitle ? ` ${headerTitle}` : ""}`
          : line;
      if (rebuiltHeader !== line || injectedOpenTag || synthesizedClose) changed = true;
      out.push(rebuiltHeader);
      if (injectedOpenTag) out.push(injectedOpenTag);
      out.push(...bodyLines);
      if (closedLine !== null) out.push(closedLine);
      else if (synthesizedClose) out.push(`${indent}${fence}`);
    } else {
      out.push(line, ...bodyLines);
      if (closedLine !== null) out.push(closedLine);
    }

    i = end;
  }

  return changed ? out.join("\n") : markdown;
}

/** Each ```svg fence's code (trimmed, as the renderer gets it) and its title="…", in the order written. */
export const svgFenceTitles = boundedTextCache(32, 48_000, computeSvgFenceTitles);
function computeSvgFenceTitles(markdown: string): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  if (!/svg/i.test(markdown)) return titles;
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const open = FENCE_OPEN.exec(lines[index]!);
    if (!open) continue;
    const fence = open[1]!;
    const close = new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);
    const code: string[] = [];
    let end = index + 1;
    while (end < lines.length && !close.test(lines[end]!)) code.push(lines[end++]!);
    const match = FENCE_TITLE.exec(open[2] ?? "");
    const title = match?.[1] ?? match?.[2] ?? match?.[3];
    if (title) titles.set(code.join("\n").trim(), title);
    index = end;
  }
  return titles;
}

const DROPPED_TAGS = new Set(["script", "style", "a", "image", "foreignObject", "iframe"]);
const LOCAL_REFERENCE = /^\s*#/;
const URL_FUNCTION = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;

function leavesDocument(value: unknown): boolean {
  if (typeof value !== "string") return false;
  for (const [, , target] of value.matchAll(URL_FUNCTION))
    if (!LOCAL_REFERENCE.test(target ?? "")) return true;
  return false;
}

/**
 * react-native-svg's parse middleware: the tree with nothing that could fetch or open anything (no
 * <image>, <a>, <foreignObject>, <script> or <style>, no href outside the document, no url() that is
 * not a local reference, no event handler). It edits the parsed tree in place before React sees it.
 */
export function safeSvgTree(node: XmlAST): XmlAST {
  for (const [name, value] of Object.entries(node.props ?? {})) {
    const unsafe =
      /^on[A-Z]/.test(name) ||
      ((name === "href" || name === "xlinkHref") && !(typeof value === "string" && LOCAL_REFERENCE.test(value))) ||
      leavesDocument(value) ||
      (value !== null && typeof value === "object" && Object.values(value).some(leavesDocument));
    if (unsafe) delete node.props[name];
  }
  node.children = node.children.filter(
    (child): child is XmlAST | string => typeof child === "string" || !DROPPED_TAGS.has(child.tag),
  );
  for (const child of node.children) if (typeof child !== "string") safeSvgTree(child);
  return node;
}

/** A tone a reply gives a table cell (`<span data-tone="good">`), as the dot the phone shows before it. */
export const RUBATO_TONE_DOTS: Readonly<Record<string, string>> = {
  good: "🟢 ",
  warn: "🟡 ",
  bad: "🔴 ",
};

/**
 * Sizes an inline SVG figure for a single full-width mobile row.
 * Scales the vector to fill `availableWidth` (instead of capping at 1x intrinsic width) so diagrams
 * stay readable on narrow phone screens, while keeping very tall drawings bounded.
 */
export function resolveMobileSvgDisplaySize(input: {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly availableWidth: number;
}): { readonly width: number; readonly height: number } | null {
  const { sourceWidth, sourceHeight, availableWidth } = input;
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    !Number.isFinite(availableWidth) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0 ||
    availableWidth <= 0
  ) {
    return null;
  }
  const maxHeight = Math.max(480, Math.round(availableWidth * 1.45));
  // Keep tiny icon-sized SVGs from blowing up into giant blurs, but fill width for diagrams/charts.
  const fillWidth = sourceWidth >= 48 || sourceHeight >= 48 ? availableWidth : sourceWidth;
  const scale = Math.min(fillWidth / sourceWidth, maxHeight / sourceHeight);
  return {
    width: Math.round(sourceWidth * scale),
    height: Math.round(sourceHeight * scale),
  };
}
