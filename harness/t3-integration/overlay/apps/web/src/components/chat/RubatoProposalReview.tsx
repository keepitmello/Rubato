import { Dialog } from "@base-ui/react/dialog";
import {
  chooseAll, chooseEdit, compareProposal, inlineProposal, reviewCopy, reviewDecision, reviewGroups, reviewItems, shouldUseBlockDiff,
  type ProposalDecision, type ProposalDraft, type ProposalEdit,
} from "@t3tools/shared/rubatoProposal";
import { ChevronRightIcon, XIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { proposalText as t, uiText } from "../../rubatoI18n";
import type { CompanionProposal } from "../../state/rubatoCompanion";
import { Button } from "../ui/button";

function InlineDiff({ item }: { item: ProposalEdit }) {
  const { prefix, suffix, removed, added } = useMemo(() => inlineProposal(item), [item]);
  return (
    <div data-rubato-proposal-change="modified" translate="no">
      <p data-rubato-proposal-removed=""><span aria-label={t("Before")}>−</span><span>{prefix}<del>{removed}</del>{suffix}</span></p>
      <p data-rubato-proposal-added=""><span aria-label={t("After")}>+</span><span>{prefix}<ins>{added}</ins>{suffix}</span></p>
    </div>
  );
}

function BlockDiff({ item, words }: { item: ProposalEdit; words: ReturnType<typeof reviewCopy> }) {
  const [showFull, setShowFull] = useState(false);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const comparison = useMemo(() => compareProposal(item.before, item.after), [item.before, item.after]);
  const isWhole = item.mode === "rewrite" || item.before === "";
  const toggleLabel = showFull ? words.showDiff : isWhole ? words.showFull : words.showExcerpt;
  return (
    <div data-rubato-proposal-change="block" translate="no">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">
          {item.mode === "rewrite" ? words.rewriteBadge : item.before === "" ? words.emptyPiece : ""}
        </span>
        <button
          type="button"
          data-rubato-proposal-full-toggle=""
          className="text-xs font-medium text-primary hover:underline"
          onClick={() => setShowFull((value) => !value)}
        >
          {toggleLabel}
        </button>
      </div>
      {showFull ? (
        <pre data-rubato-proposal-full="" className="max-h-72 overflow-auto rounded bg-muted/40 p-2.5 text-xs whitespace-pre-wrap">{item.after}</pre>
      ) : (
        <div className="grid gap-1.5">
          {comparison.changes.map((change, index) => {
            if (change.kind === "unchanged") {
              const isOpen = expanded[index] === true;
              return (
                <div key={`u-${index}`} data-rubato-proposal-unchanged="">
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => setExpanded((prev) => ({ ...prev, [index]: !isOpen }))}
                  >
                    {isOpen ? words.hideUnchanged(change.blocks.length) : words.unchangedBlocks(change.blocks.length)}
                  </button>
                  {isOpen && (
                    <pre className="mt-1 rounded bg-muted/30 p-2 text-xs whitespace-pre-wrap text-muted-foreground">
                      {change.blocks.map((block) => block.source).join("\n\n")}
                    </pre>
                  )}
                </div>
              );
            }
            if (change.kind === "removed") {
              return <p key={`r-${index}`} data-rubato-proposal-removed=""><span aria-label={t("Before")}>−</span><span><del>{change.before.source}</del></span></p>;
            }
            if (change.kind === "added") {
              return <p key={`a-${index}`} data-rubato-proposal-added=""><span aria-label={t("After")}>+</span><span><ins>{change.after.source}</ins></span></p>;
            }
            return (
              <div key={`m-${index}`} className="grid gap-1">
                <p data-rubato-proposal-removed=""><span aria-label={t("Before")}>−</span><span><del>{change.before.source}</del></span></p>
                <p data-rubato-proposal-added=""><span aria-label={t("After")}>+</span><span><ins>{change.after.source}</ins></span></p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function RubatoProposalReview({ proposal, words, busy, disabled, failure, decide, askAgain }: {
  proposal: CompanionProposal;
  words: ReturnType<typeof reviewCopy>;
  busy: boolean;
  disabled: boolean;
  failure: string | null;
  decide: (decision: ProposalDecision) => Promise<boolean>;
  askAgain: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ProposalDraft>({});
  const toComposer = useRef(false);
  const { status } = proposal;
  const pending = status === "open";
  const items = reviewItems(proposal);
  // Polling can add or replace a checked item while the person is reading another one.
  // Never let the existing confirm button silently authorize the new revision.
  const revision = items.map(item => item.id).join(":");
  const [opened, setOpened] = useState(revision);
  const revised = opened !== revision;
  const decision = reviewDecision(items, draft);
  const all = decision.declineIds.length === 0;
  const confirm = async () => {
    if (await decide(decision)) {
      setDraft({});
      setOpen(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={next => { if (next) { toComposer.current = false; setOpened(revision); } setOpen(next); }}>
      <Dialog.Trigger data-rubato-proposal="" data-rubato-present-card="" data-kind="piece" data-status={status}>
        <span className="min-w-0 flex-1">
          <strong data-rubato-proposal-label="" className="block text-[15px] font-semibold">{words.card}</strong>
          <span className="mt-1 block text-xs tabular-nums text-muted-foreground" translate="no">{words.summary(proposal)}</span>
        </span>
        <span className="flex items-center gap-0.5 text-xs font-medium text-primary">
          {pending ? words.review : words.result}<ChevronRightIcon size={14} aria-hidden />
        </span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop data-rubato-present-backdrop="" />
        <Dialog.Popup data-rubato-present-modal="" data-rubato-proposal-modal="" finalFocus={() => !toComposer.current}>
          <header>
            <Dialog.Close aria-label={uiText("Close")} render={<Button size="icon-sm" variant="secondary" />}><XIcon /></Dialog.Close>
            <Dialog.Title className="text-center text-[15px] font-semibold">{pending ? words.title : words.done}</Dialog.Title>
            {pending && <button type="button" className="justify-self-end text-xs font-medium text-primary" disabled={busy || disabled}
              onClick={() => setDraft(chooseAll(draft, items, !all))}>{all ? words.clear : words.select}</button>}
          </header>
          <div data-rubato-proposal-diff="">
            {reviewGroups(items).map(({ piece, edits }) => <section key={piece}>
              <h3 translate="no" className="text-[16px] font-semibold">{piece}</h3>
              {edits.map(item => {
                const checked = pending ? draft[item.id]?.checked !== false : item.status === "applied";
                return <div key={item.id} data-rubato-proposal-item={item.id} data-checked={checked}>
                  <label>
                    <input type="checkbox" checked={checked} disabled={!pending || disabled || busy}
                      onChange={() => setDraft(chooseEdit(draft, item.id, !checked))} />
                    <strong className="font-semibold" translate="no">{item.label}</strong>
                  </label>
                  {item.resetCompanion && (
                    <div data-rubato-proposal-migration="" className="mt-1.5 grid gap-1.5 rounded bg-muted/60 px-2.5 py-1.5 text-xs text-foreground">
                      <p>{words.migrationNote}</p>
                      {item.companionBefore ? (
                        <details>
                          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
                            {words.companionRemovedLabel}
                          </summary>
                          <pre translate="no" className="mt-1 max-h-40 overflow-auto rounded bg-background/60 p-2 text-xs whitespace-pre-wrap text-muted-foreground">
                            {item.companionBefore}
                          </pre>
                        </details>
                      ) : null}
                    </div>
                  )}
                  {item.summary && (
                    <p data-rubato-proposal-summary="" className="mt-1.5 text-xs text-muted-foreground">
                      <strong className="font-medium text-foreground">{words.summaryLabel}: </strong>
                      <span translate="no">{item.summary}</span>
                    </p>
                  )}
                  {shouldUseBlockDiff(item) ? <BlockDiff item={item} words={words} /> : <InlineDiff item={item} />}
                  {pending && !checked && <textarea data-rubato-proposal-reason="" rows={1} disabled={busy || disabled}
                    aria-label={`${item.label} · ${words.reason}`} placeholder={words.reason} value={draft[item.id]?.reason ?? ""}
                    onChange={event => setDraft(chooseEdit(draft, item.id, false, event.target.value))} />}
                  {!pending && <p data-rubato-proposal-done="">
                    {checked ? words.applied : item.status === "stale" ? t("Text changed") : words.kept}
                    {item.reason && <span translate="no"> · {item.reason}</span>}
                  </p>}
                </div>;
              })}
            </section>)}
          </div>
          {(pending || status === "stale") && <footer data-rubato-present-actions="">
            <div data-rubato-proposal-actions="" aria-busy={busy}>
              {pending ? <>
                {failure && !revised && <span className="w-full text-destructive" role="alert">{failure}</span>}
                <span role="status" className="me-auto text-xs tabular-nums text-muted-foreground">{revised ? words.reopen : words.selection(decision)}</span>
                <Button size="sm" disabled={busy || disabled || revised} onClick={() => void confirm()}>{words.confirm(decision.applyIds.length)}</Button>
              </> : <>
                <span data-rubato-proposal-stale="" className="me-auto text-xs text-muted-foreground">{uiText("The text changed since this was written.")}</span>
                <Button size="sm" variant="outline" onClick={() => { toComposer.current = true; setOpen(false); askAgain(); }}>{t("Ask again")}</Button>
              </>}
            </div>
          </footer>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
