import type { RootContent } from "mdast";
import { toHast } from "mdast-util-to-hast";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkCjkFriendly).use(remarkGfm).freeze();

export type ProposalBlock = { source: string; node: RootContent };
export type ProposalChange =
  | { kind: "unchanged"; blocks: ProposalBlock[] }
  | { kind: "modified"; before: ProposalBlock; after: ProposalBlock }
  | { kind: "removed"; before: ProposalBlock }
  | { kind: "added"; after: ProposalBlock };

// Use parser positions rather than splitting on blank lines: a loose list or a code fence can
// contain whole paragraphs. Keep the source for the native viewer and compare it verbatim.
function blocks(markdown: string): ProposalBlock[] {
  const text = markdown.replace(/\r\n?/g, "\n");
  return parser.parse(text).children.map((node) => ({
    source: text.slice(node.position!.start.offset, node.position!.end.offset), node,
  }));
}

// Proposals are documents to read, not active chat messages. Never run embedded HTML, load
// images or give links actions. Show their destinations so edits to the URL are visible too.
export function proposalMarkup(block: ProposalBlock) {
  return toHast({ type: "root", children: [block.node] }, {
    handlers: {
      html: (_, node) => ({ type: "text", value: node.value }),
      image: (_, node) => ({ type: "text", value: `${node.alt ?? ""} (${node.url})` }),
      link: (state, node) => ({ type: "element", tagName: "span", properties: {}, children: [
        ...state.all(node), { type: "text", value: ` (${node.url})` },
      ] }),
      definition: (_, node) => ({ type: "text", value: `${node.label ?? node.identifier}: ${node.url}` }),
    },
  });
}

// Cap LCS storage on the phone. For a very large rewrite, keep common edges and pair the
// rest in order rather than allocating an unbounded matrix or omitting any text.
function anchors(a: ProposalBlock[], b: ProposalBlock[]) {
  const matches: [number, number][] = [];
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start]!.source === b[start]!.source) {
    matches.push([start, start]);
    start++;
  }
  while (endA > start && endB > start && a[endA - 1]!.source === b[endB - 1]!.source) {
    endA--;
    endB--;
  }
  const rows = endA - start;
  const cols = endB - start;
  if (rows && cols && rows * cols <= 500_000) {
    const stride = cols + 1;
    const lengths = new Uint16Array((rows + 1) * stride);
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = cols - 1; j >= 0; j--) {
        const k = i * stride + j;
        lengths[k] = a[start + i]!.source === b[start + j]!.source
          ? 1 + lengths[k + stride + 1]! : Math.max(lengths[k + stride]!, lengths[k + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
      const k = i * stride + j;
      if (a[start + i]!.source === b[start + j]!.source) matches.push([start + i++, start + j++]);
      else if (lengths[k + stride]! >= lengths[k + 1]!) i++;
      else j++;
    }
  }
  // The final sentinel closes the last changed run, even for a complete deletion.
  while (endA <= a.length) matches.push([endA++, endB++]);
  return matches;
}

export function compareProposal(before: string, after: string) {
  const a = blocks(before);
  const b = blocks(after);
  const changes: ProposalChange[] = [];
  const counts = { modified: 0, added: 0, removed: 0 };
  let left = 0;
  let right = 0;
  for (const [i, j] of anchors(a, b)) {
    while (left < i || right < j) {
      const change: ProposalChange = left === i ? { kind: "added", after: b[right++]! }
        : right === j ? { kind: "removed", before: a[left++]! }
        : { kind: "modified", before: a[left++]!, after: b[right++]! };
      counts[change.kind]++;
      changes.push(change);
    }
    if (j === b.length) break;
    const last = changes.at(-1);
    if (last?.kind === "unchanged") last.blocks.push(b[j]!);
    else changes.push({ kind: "unchanged", blocks: [b[j]!] });
    left++;
    right++;
  }
  const preview = changes.flatMap((change) => change.kind === "unchanged"
    ? change.blocks.map((block) => ({ block, changed: false }))
    : change.kind === "removed" ? [] : [{ block: change.after, changed: true }]);
  return { changes, counts, preview };
}

export type ProposalComparison = ReturnType<typeof compareProposal>;
