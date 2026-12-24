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

export type ProposalStatus = "open" | "applied" | "declined" | "stale" | "superseded";
export interface ProposalEdit {
  readonly id: string;
  readonly status: ProposalStatus;
  readonly piece: string | null;
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly reason?: string;
  readonly mode?: "patch" | "rewrite";
  readonly summary?: string;
  readonly updateIds?: readonly string[];
  readonly resetCompanion?: boolean;
  readonly companionBefore?: string;
}
export type ProposalDraft = Readonly<Record<string, { checked: boolean; reason: string }>>;
export interface ProposalDecision {
  applyIds: string[];
  declineIds: string[];
  reasons: Record<string, string>;
  confirmResetCompanionIds?: string[];
}

type Review = Pick<ProposalEdit, "id" | "status" | "label"> & Partial<ProposalEdit> & { readonly items?: readonly ProposalEdit[] };

// Old flat records use the card ID as their sole item ID, including on the wire.
export function reviewItems(card: Review): readonly ProposalEdit[] {
  return card.items ?? [{ ...card, piece: card.piece ?? null, before: card.before ?? "", after: card.after ?? "" }];
}

export function reviewGroups(items: readonly ProposalEdit[]) {
  const groups = new Map<string, ProposalEdit[]>();
  for (const item of items) {
    const piece = item.piece || "prompt";
    const name = piece.charAt(0).toUpperCase() + piece.slice(1);
    const group = groups.get(name) ?? [];
    group.push(item);
    groups.set(name, group);
  }
  return Array.from(groups, ([piece, edits]) => ({ piece, edits }));
}

export function chooseEdit(draft: ProposalDraft, id: string, checked: boolean, reason = draft[id]?.reason ?? ""): ProposalDraft {
  return { ...draft, [id]: { checked, reason } };
}

export function chooseAll(draft: ProposalDraft, items: readonly ProposalEdit[], checked: boolean): ProposalDraft {
  return Object.fromEntries(items.map(({ id }) => [id, { checked, reason: draft[id]?.reason ?? "" }]));
}

export function reviewDecision(items: readonly ProposalEdit[], draft: ProposalDraft): ProposalDecision {
  const result: ProposalDecision = { applyIds: [], declineIds: [], reasons: {} };
  const confirmedResets: string[] = [];
  for (const { id, resetCompanion } of items) {
    const choice = draft[id];
    if (choice?.checked !== false) {
      result.applyIds.push(id);
      if (resetCompanion === true) confirmedResets.push(id);
    }
    else {
      result.declineIds.push(id);
      if (choice.reason.trim()) result.reasons[id] = choice.reason.trim();
    }
  }
  if (confirmedResets.length > 0) result.confirmResetCompanionIds = confirmedResets;
  return result;
}

// Keep the exact excerpts visible, including Markdown punctuation and whitespace.
// Split by code point so the highlight never tears a surrogate pair in half.
export function inlineProposal({ before, after }: Pick<ProposalEdit, "before" | "after">) {
  const a = Array.from(before);
  const b = Array.from(after);
  let start = 0;
  let end = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (end < Math.min(a.length, b.length) - start && a.at(-end - 1) === b.at(-end - 1)) end++;
  return { prefix: a.slice(0, start).join(""), suffix: a.slice(a.length - end).join(""),
    removed: a.slice(start, a.length - end).join(""), added: b.slice(start, b.length - end).join("") };
}

export function shouldUseBlockDiff(item: Pick<ProposalEdit, "before" | "after" | "mode" | "resetCompanion">): boolean {
  return (
    item.mode === "rewrite" ||
    item.resetCompanion === true ||
    item.before === "" ||
    item.before.length > 400 ||
    item.after.length > 400 ||
    item.before.includes("\n") ||
    item.after.includes("\n")
  );
}

/** Shared room copy: the same selection, consequences and result on both devices. */
export function reviewCopy(locale: string, name?: string) {
  const ko = locale.toLowerCase().startsWith("ko");
  return {
    card: ko ? "컴패니언 프로필 수정 제안" : "Proposed companion profile changes",
    review: ko ? "검토" : "Review", result: ko ? "결과" : "Results",
    title: ko ? "컴패니언 프로필 수정" : "Edit companion profile", done: ko ? "검토 결과" : "Review results",
    select: ko ? "전체 선택하기" : "Select all", clear: ko ? "전체 해제하기" : "Deselect all",
    reason: name?.trim() ? (ko ? `${name}에게 남길 이유 (선택)` : `Reason for ${name} (optional)`)
      : (ko ? "이유 남기기 (선택)" : "Leave a reason (optional)"),
    failed: ko ? "결정은 저장했지만 이유를 전달할 수 없습니다." : "Decision saved, but the reason could not be sent.",
    reopen: ko ? "제안이 바뀌었습니다. 닫았다가 다시 여세요." : "The proposal changed. Reopen to review it.",
    changed: ko ? "제안이 바뀌었습니다. 다시 확인하세요." : "The proposal changed. Review it again.",
    kept: ko ? "유지됨" : "Kept as is", applied: ko ? "적용됨" : "Applied",
    rewriteBadge: ko ? "전체 재작성" : "Full rewrite",
    migrationNote: ko
      ? "적용하면 개인 작업 규칙을 work.md에 저장하고 companion.md를 초기화해 앞으로 루바토 기본 규칙 업데이트를 자동으로 받습니다."
      : "Applying saves personal rules to work.md and resets companion.md so future Rubato updates flow automatically.",
    summaryLabel: ko ? "유지된 개인화 요약" : "Preserved personalization",
    showFull: ko ? "최종 전문 보기" : "View full new text",
    showExcerpt: ko ? "바뀐 구절 보기" : "View new excerpt",
    showDiff: ko ? "변경 사항 보기" : "Show changes",
    companionRemovedLabel: ko ? "초기화될 companion.md 원문 (기본값으로 복귀)" : "companion.md to be removed (resets to default)",
    emptyPiece: ko ? "(새로 작성됨)" : "(new file)",
    unchangedBlocks(n: number) { return ko ? `변경 없는 블록 ${n}개 펼치기` : `Show ${n} unchanged ${n === 1 ? "block" : "blocks"}`; },
    hideUnchanged(n: number) { return ko ? `변경 없는 블록 ${n}개 접기` : `Hide ${n} unchanged ${n === 1 ? "block" : "blocks"}`; },
    summary(card: Review) {
      const items = reviewItems(card);
      if (card.status === "open") return reviewGroups(items).map(({ piece, edits }) =>
        ko ? `${piece} ${edits.length}건` : `${piece} ${edits.length}`).join(" · ");
      const count = (status: ProposalStatus) => items.filter(item => item.status === status).length;
      const applied = count("applied"), kept = count("declined"), stale = count("stale");
      return [applied && (ko ? `${applied}건 적용` : `${applied} applied`), kept && (ko ? `${kept}건 유지` : `${kept} kept`),
        stale && (ko ? `${stale}건 원문 변경됨` : `${stale} outdated`)].filter(Boolean).join(" · ");
    },
    selection({ applyIds, declineIds }: ProposalDecision) {
      const n = applyIds.length, kept = declineIds.length;
      return !n ? (ko ? "모두 유지" : "Keep all") : !kept ? (ko ? `${n}건 모두 선택됨` : `All ${n} selected`)
        : ko ? `${kept}건 유지` : `Keep ${kept} unchanged`;
    },
    confirm(n: number) { return n ? (ko ? `${n}건 적용하기` : `Apply ${n}`) : ko ? "현재대로 유지하기" : "Keep current"; },
  };
}
