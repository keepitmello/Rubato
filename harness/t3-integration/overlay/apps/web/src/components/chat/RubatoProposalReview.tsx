import { Dialog } from "@base-ui/react/dialog";
import { compareProposal, proposalMarkup, type ProposalBlock, type ProposalChange } from "@t3tools/shared/rubatoProposal";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { proposalText as t, uiText } from "../../rubatoI18n";
import type { CompanionPieceId, CompanionProposal } from "../../state/rubatoCompanion";
import { Button } from "../ui/button";

const pieceNames: Record<CompanionPieceId, string> = {
  preamble: "Opening", soul: "Personality", identity: "Identity", user: "About you", companion: "Work rules",
  tools: "Tools", delivery: "Delivery", memory: "Memory", coda: "Closing",
};

function Markdown({ block }: { block: ProposalBlock }) {
  const tree = proposalMarkup(block);
  return (
    <div data-rubato-proposal-markdown="" translate="no">
      {tree && toJsxRuntime(tree, { Fragment, jsx, jsxs })}
    </div>
  );
}

function Change({ change }: { change: ProposalChange }) {
  const [expanded, setExpanded] = useState(false);
  if (change.kind === "unchanged") {
    const count = change.blocks.length;
    return (
      <div data-rubato-proposal-context="">
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronDownIcon size={14} aria-hidden /> : <ChevronRightIcon size={14} aria-hidden />}
          {expanded ? t("Hide unchanged paragraphs") : count === 1 ? t("Show 1 unchanged paragraph")
            : t("Show {count} unchanged paragraphs").replace("{count}", String(count))}
        </button>
        {expanded && change.blocks.map((block, i) => <Markdown key={i} block={block} />)}
      </div>
    );
  }
  return (
    <div data-rubato-proposal-change={change.kind}>
      {"before" in change && (
        <section data-rubato-proposal-removed="">
          <h3>{change.kind === "modified" ? t("Before") : t("Removed")}</h3>
          <Markdown block={change.before} />
        </section>
      )}
      {"after" in change && (
        <section data-rubato-proposal-added="">
          <h3>{change.kind === "modified" ? t("After") : t("Added")}</h3>
          <Markdown block={change.after} />
        </section>
      )}
    </div>
  );
}

export function RubatoProposalReview({ proposal, actions }: {
  proposal: CompanionProposal;
  actions: (returnToComposer: (focus: () => void) => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(false);
  const toComposer = useRef(false);
  const { label, before, after, status, piece } = proposal;
  const { counts, preview, changes } = useMemo(() => compareProposal(before ?? "", after ?? ""), [before, after]);
  const summary = [
    counts.modified && `${t("Modified")} ${counts.modified}`,
    counts.added && `${t("Added")} ${counts.added}`,
    counts.removed && `${t("Removed")} ${counts.removed}`,
  ].filter(Boolean).join(" · ") || t("No changes");
  const title = label || uiText("Proposed change");
  return (
    <Dialog.Root open={open} onOpenChange={(next) => {
      if (next) { setFull(false); toComposer.current = false; }
      setOpen(next);
    }}>
      <Dialog.Trigger data-rubato-proposal="" data-rubato-present-card="" data-kind="piece" data-status={status}>
        <span className="flex items-center gap-3">
          <strong data-rubato-proposal-label="" className="min-w-0 flex-1 truncate font-semibold" translate="no">{title}</strong>
          <span className="flex items-center gap-0.5 text-xs font-medium text-primary">
            {status === "applied" && <CheckIcon size={13} aria-hidden />}
            {status === "open" ? uiText("Open") : status === "stale" ? t("Text changed") :
              status === "applied" ? uiText("Applied") : uiText("Not applied")}
            <ChevronRightIcon size={14} aria-hidden />
          </span>
        </span>
        <span className="mt-1 block truncate tabular-nums text-muted-foreground">{summary}</span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop data-rubato-present-backdrop="" />
        <Dialog.Popup data-rubato-present-modal="" data-rubato-proposal-modal="" finalFocus={() => !toComposer.current}>
          <header>
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-[15px] font-semibold" translate="no">{title}</Dialog.Title>
              <Dialog.Description className="text-xs text-muted-foreground">{t(piece ? pieceNames[piece] : "Prompt")}</Dialog.Description>
            </div>
            <div data-rubato-proposal-tabs="" role="group" aria-label={uiText("Proposed change")}>
              <button type="button" aria-pressed={!full} onClick={() => setFull(false)}>{t("Changes")}</button>
              <button type="button" aria-pressed={full} onClick={() => setFull(true)}>{t("Full preview")}</button>
            </div>
            <Dialog.Close aria-label={uiText("Close")} render={<Button size="icon-sm" variant="ghost" />}><XIcon /></Dialog.Close>
          </header>
          {full ? (
            <div key="preview" data-rubato-proposal-preview="">
              {preview.length === 0 && <p>{t("No text")}</p>}
              {preview.map(({ block, changed }, i) => (
                <div key={i} data-changed={changed || undefined}><Markdown block={block} /></div>
              ))}
            </div>
          ) : (
            <div key="changes" data-rubato-proposal-diff="">
              {changes.length === 0 && <p>{t("No changes")}</p>}
              {changes.map((change, i) => <Change key={i} change={change} />)}
            </div>
          )}
          <footer data-rubato-present-actions="">
            {actions((focus) => { toComposer.current = true; setOpen(false); focus(); })}
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
