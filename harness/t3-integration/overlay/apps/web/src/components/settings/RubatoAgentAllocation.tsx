// Settings > Models > Agent allocation: which models fill each agent seat. Each seat holds a single
// ordered list of models and a selection mode (quota spread, listed order, random, round-robin, or
// custom criterion); a seat with nothing of its own follows another. Edge-case fallbacks live in
// Model notes. The setting itself, its defaults and the text agents read at spawn time live in
// harness/pi-runtime/features/session-link/agent-allocation.mjs.
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronRightIcon, GripVerticalIcon, MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import {
  type Allocation,
  type AllocationEffort,
  type AllocationEntry,
  type AllocationRule,
  type AllocationSeat,
  type AllocationSelectionMode,
  type AgentAllocationStatus,
  type DefaultsUpdateInfo,
  rubatoAgentAllocation,
  SEAT_IDS,
  type SeatId,
  SELECTION_MODES,
} from "../../state/rubatoAgentAllocation";
import {
  ALLOCATION_DEFAULTS_HANDLED_EVENT,
  emitAllocationDefaultsHandled,
} from "../desktop/RubatoAllocationDefaultsNotice";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  addNote,
  addSeatModel,
  EMPTY_ALLOCATION,
  EMPTY_SEAT,
  findAllocationModel,
  type NoteAllocationRule,
  recommendedEntryForModel,
  removeSeatModel,
  reorderSeatModels,
  replaceRule,
  resolveAllocationModelName,
  resolveWorkerGroupCaption,
  ruleSummary,
  SEAT_FOLLOWS,
  SEAT_FULL_NAME,
  seatLists,
  seatRecommendedEntries,
  seatSelectionMode,
  seatsMatch,
  seatUpstreamDefault,
  seatUsesOrder,
  setSeatModelEffort,
  shouldShowSelectionMode,
  splitNotesAndRules,
  type WorkerGroupEnvironment,
  withSeat,
  withSeatSelectionMode,
  withSeatSelectionNote,
} from "./RubatoAgentAllocation.logic";
import { DEFAULT_CHOICES, EFFORT_LABEL, offeredLevels } from "./RubatoEffortSettings.logic";
import { RubatoGroupedCard, RubatoSettingsGroupSection, RubatoStatusTag } from "./RubatoSettingsPatterns";
import { SettingsSection } from "./settingsLayout";

export interface AllocationModel {
  readonly slug: string;
  readonly name: string;
  readonly capabilities?: unknown;
}

const SEAT_TEXT: Readonly<Record<SeatId, { readonly title: string; readonly description: string }>> = {
  leadMain: { title: "Main work", description: "Takes one goal, leads a team if it needs one, and sees it through." },
  leadLight: { title: "Light work", description: "Quick work such as lookups and checks." },
  owner: { title: "Owner", description: "Builds one outcome." },
  verifier: { title: "Verifier", description: "Checks the result apart from whoever built it." },
  subagentMain: { title: "Main work", description: "Delegated work with its own brief." },
  subagentLight: { title: "Light work", description: "Quick work such as lookups and checks." },
  workerMain: { title: "Main work", description: "Multi-step browser and desktop tasks, screenshots, and recovery." },
  workerLight: { title: "Light work", description: "Quick lookups, simple clicks, and single-page checks." },
};

const SAME_AS: Readonly<Record<SeatId, string>> = {
  leadMain: "Same as Lead main",
  leadLight: "Same as Lead light",
  owner: "Same as Team owner",
  verifier: "Same as Team verifier",
  subagentMain: "Same as Subagent main",
  subagentLight: "Same as Subagent light",
  workerMain: "Same as Browser & Computer use main",
  workerLight: "Same as Browser & Computer use light",
};

const NOT_USED_AS: Readonly<Record<SeatId, string>> = {
  leadMain: "Not used as Lead main",
  leadLight: "Not used as Lead light",
  owner: "Not used as Team owner",
  verifier: "Not used as Team verifier",
  subagentMain: "Not used as Subagent main",
  subagentLight: "Not used as Subagent light",
  workerMain: "Not used as Browser & Computer use main",
  workerLight: "Not used as Browser & Computer use light",
};

const DEFAULT_EFFORT = "__default__";
const FOLLOW = "follow";
const OWN = "own";

const SELECTION_MODE_META: Readonly<
  Record<AllocationSelectionMode, { readonly label: string; readonly description: string }>
> = {
  quota: {
    label: "Spread by quota",
    description: "Picks the model with the most quota room and healthiest burn pace.",
  },
  priority: {
    label: "Listed order",
    description: "Uses models from top to bottom, moving down when one runs out.",
  },
  random: {
    label: "Random",
    description: "Picks randomly among available models in this list.",
  },
  "round-robin": {
    label: "Round-robin",
    description: "Rotates through available models on each call.",
  },
  custom: {
    label: "Custom condition",
    description: "Agents pick according to your rule below.",
  },
};

function ModelIcon({ slug }: { readonly slug: string }) {
  const Icon = iconForProviderModel("rubato-pi" as never, { slug });
  return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null;
}

function reportError(title: string, error: unknown) {
  toastManager.add({ type: "error", title, description: error instanceof Error ? error.message : String(error) });
}

/** One folded row in a grouped card: title and subtitle, a calm value, a disclosure chevron. */
function DisclosureRow({
  title,
  subtitle,
  value,
  defaultOpen = false,
  children,
}: {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly value?: ReactNode;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        data-rubato-list-row=""
        className={cn(
          "flex w-full cursor-pointer items-center gap-2.5 px-4 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          subtitle ? "min-h-[52px]" : "min-h-9",
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] leading-4 text-foreground">{title}</span>
          {subtitle ? (
            <span className="mt-0.5 block truncate text-[11px] leading-[14px] text-muted-foreground">{subtitle}</span>
          ) : null}
        </span>
        {value ? (
          <span className="flex min-w-0 max-w-[62%] items-center justify-end gap-1.5 text-[13px] leading-4 text-muted-foreground">
            {value}
          </span>
        ) : null}
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="border-t border-border/50 pb-2">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ModelName({ slug, models }: { readonly slug: string; readonly models: readonly AllocationModel[] }) {
  const known = findAllocationModel(slug, models);
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[13px] leading-4" translate="no">
        {known?.name ?? resolveAllocationModelName(slug, models)}
      </span>
      {known ? null : (
        <span className="mt-0.5 block text-[11px] leading-[14px] text-muted-foreground">Not in the current model list</span>
      )}
    </span>
  );
}

function EffortSelect({
  slug,
  effort,
  models,
  recommendedEffort = null,
  onChange,
}: {
  readonly slug: string;
  readonly effort: AllocationEffort | null;
  readonly models: readonly AllocationModel[];
  readonly recommendedEffort?: AllocationEffort | null;
  readonly onChange: (effort: AllocationEffort | null) => void;
}) {
  const known = findAllocationModel(slug, models);
  const offered = known
    ? offeredLevels(known.capabilities)
    : DEFAULT_CHOICES.map((id) => ({ id, label: EFFORT_LABEL[id] }));
  if (offered.length === 0) return null;
  const label = effort ? (offered.find((level) => level.id === effort)?.label ?? EFFORT_LABEL[effort]) : "Default";
  return (
    <Select
      value={effort ?? DEFAULT_EFFORT}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next === DEFAULT_EFFORT ? null : (next as AllocationEffort));
      }}
    >
      <SelectTrigger size="sm" className="w-32 min-w-32" aria-label={`Thinking effort for ${known?.name ?? slug}`}>
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        <SelectItem value={DEFAULT_EFFORT}>Default</SelectItem>
        {offered.map((level) => (
          <SelectItem key={level.id} value={level.id}>
            <span className="inline-flex w-full items-center justify-between gap-2">
              <span>{level.label}</span>
              {recommendedEffort === level.id ? <RubatoStatusTag tone="info">Recommended</RubatoStatusTag> : null}
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function AddModelSelect({
  models,
  taken,
  recommendedEntries = [],
  label = "Add model",
  onAdd,
}: {
  readonly models: readonly AllocationModel[];
  readonly taken: readonly string[];
  readonly recommendedEntries?: readonly AllocationEntry[];
  readonly label?: string;
  readonly onAdd: (slug: string) => void;
}) {
  const addable = models.filter((model) => !taken.includes(model.slug));
  if (addable.length === 0) return null;
  return (
    <Select
      value=""
      onValueChange={(next) => {
        if (typeof next === "string" && next) onAdd(next);
      }}
    >
      <SelectTrigger size="sm" variant="ghost" className="w-auto min-w-0 -ms-1.5 px-1.5" icon={<span />} aria-label={label}>
        <span className="inline-flex items-center gap-1.5 text-[13px]">
          <PlusIcon className="size-3.5" aria-hidden />
          {label}
        </span>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {addable.map((model) => {
          const rec = recommendedEntryForModel(recommendedEntries, model.slug);
          const recEffort = rec?.effort ? (EFFORT_LABEL[rec.effort] ?? rec.effort) : null;
          return (
            <SelectItem key={model.slug} value={model.slug}>
              <span className="inline-flex w-full items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2">
                  <ModelIcon slug={model.slug} />
                  <span translate="no">{model.name}</span>
                </span>
                {rec ? (
                  <RubatoStatusTag tone="info">
                    {recEffort ? (
                      <>
                        <span>Recommended</span>
                        <span translate="no"> · {recEffort}</span>
                      </>
                    ) : (
                      "Recommended"
                    )}
                  </RubatoStatusTag>
                ) : null}
              </span>
            </SelectItem>
          );
        })}
      </SelectPopup>
    </Select>
  );
}

/** A list of models with drag/keyboard reorder, effort select, and ＋/− controls. */
function ModelList({
  title,
  caption,
  entries,
  models,
  taken,
  recommendedEntries = [],
  showRankNumbers = false,
  reorderHint,
  onAdd,
  onRemove,
  onEffort,
  onReorder,
}: {
  readonly title?: string;
  readonly caption?: string;
  readonly entries: readonly AllocationEntry[];
  readonly models: readonly AllocationModel[];
  readonly taken: readonly string[];
  readonly recommendedEntries?: readonly AllocationEntry[];
  readonly showRankNumbers?: boolean;
  readonly reorderHint?: string;
  readonly onAdd: (slug: string) => void;
  readonly onRemove: (slug: string) => void;
  readonly onEffort?: (slug: string, effort: AllocationEffort | null) => void;
  readonly onReorder?: (fromIndex: number, toIndex: number) => void;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const canReorder = Boolean(onReorder) && entries.length >= 2;

  return (
    <div className="px-4 pt-2.5">
      {title ? (
        <div className="flex min-h-6 flex-wrap items-baseline justify-between gap-x-4">
          <h4 className="text-[13px] font-medium text-foreground">{title}</h4>
          {caption ? <span className="text-[11px] text-muted-foreground">{caption}</span> : null}
        </div>
      ) : null}
      <ul className="mt-1 divide-y divide-border/40">
        {entries.map((entry, index) => {
          const name = resolveAllocationModelName(entry.model, models);
          const rec = recommendedEntryForModel(recommendedEntries, entry.model);
          const isDragging = dragIndex === index;
          const isDropTarget = overIndex === index && dragIndex !== null && dragIndex !== index;
          return (
            <li
              key={entry.model}
              draggable={canReorder}
              onDragStart={(event) => {
                if (!canReorder) return;
                setDragIndex(index);
                setOverIndex(index);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", String(index));
              }}
              onDragOver={(event) => {
                if (!canReorder || dragIndex === null) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                if (overIndex !== index) setOverIndex(index);
              }}
              onDrop={(event) => {
                if (!canReorder || !onReorder) return;
                event.preventDefault();
                const raw = dragIndex ?? Number(event.dataTransfer.getData("text/plain"));
                if (Number.isInteger(raw) && raw !== index) onReorder(raw, index);
                setDragIndex(null);
                setOverIndex(null);
              }}
              onDragEnd={() => {
                setDragIndex(null);
                setOverIndex(null);
              }}
              className={cn(
                "flex min-h-9 items-center gap-2 py-0.5 transition-colors",
                isDragging && "opacity-55",
                isDropTarget && "rounded-[6px] bg-accent/50",
              )}
            >
              {canReorder ? (
                <button
                  type="button"
                  aria-label={`Reorder ${name}`}
                  title="Drag or press Up/Down arrows to reorder"
                  onKeyDown={(event) => {
                    if (!onReorder) return;
                    if (event.key === "ArrowUp" && index > 0) {
                      event.preventDefault();
                      onReorder(index, index - 1);
                    } else if (event.key === "ArrowDown" && index < entries.length - 1) {
                      event.preventDefault();
                      onReorder(index, index + 1);
                    }
                  }}
                  className="inline-flex size-5 shrink-0 cursor-grab items-center justify-center rounded-[4px] text-muted-foreground/65 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
                >
                  <GripVerticalIcon className="size-3.5" aria-hidden />
                </button>
              ) : null}
              {showRankNumbers ? (
                <span
                  className="w-3.5 shrink-0 text-center text-[11px] font-medium tabular-nums text-muted-foreground"
                  translate="no"
                >
                  {index + 1}
                </span>
              ) : null}
              <ModelIcon slug={entry.model} />
              <ModelName slug={entry.model} models={models} />
              {onEffort ? (
                <EffortSelect
                  slug={entry.model}
                  effort={entry.effort}
                  models={models}
                  recommendedEffort={rec?.effort ?? null}
                  onChange={(effort) => onEffort(entry.model, effort)}
                />
              ) : null}
              <Button size="icon-xs" variant="ghost" aria-label={`Remove ${name}`} onClick={() => onRemove(entry.model)}>
                <MinusIcon />
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="mt-1 flex min-h-8 items-center justify-between gap-2">
        <AddModelSelect models={models} taken={taken} recommendedEntries={recommendedEntries} onAdd={onAdd} />
        {canReorder && reorderHint ? (
          <span className="text-[11px] text-muted-foreground/75">{reorderHint}</span>
        ) : null}
      </div>
    </div>
  );
}

function formatRecommendedList(
  seat: AllocationSeat,
  models: readonly AllocationModel[],
): string {
  const sep = seatUsesOrder(seat) ? " → " : " · ";
  return seat.models
    .map((entry) => {
      const name = resolveAllocationModelName(entry.model, models);
      const effort = entry.effort ? (EFFORT_LABEL[entry.effort] ?? entry.effort) : null;
      return effort ? `${name} (${effort})` : name;
    })
    .join(sep);
}

function SeatEditor({
  seatId,
  stored,
  defaults,
  recommendedModels = null,
  models,
  onSave,
}: {
  readonly seatId: SeatId;
  readonly stored: Allocation;
  readonly defaults: Allocation;
  readonly recommendedModels?: Readonly<Record<SeatId, readonly AllocationEntry[]>> | null;
  readonly models: readonly AllocationModel[];
  readonly onSave: (next: Allocation) => void;
}) {
  const follows = SEAT_FOLLOWS[seatId];
  const own = stored.seats[seatId];
  const seat = seatLists(stored, defaults, seatId);
  const editable = own ?? (follows === null ? seat : null);
  const recommended = seatUpstreamDefault(defaults, seatId);
  const recommendedEntries = seatRecommendedEntries(defaults, recommendedModels, seatId);
  const hasRecommended = recommended.models.length > 0;
  const matchesRecommended = hasRecommended && seatsMatch(seat, recommended);
  const save = (next: AllocationSeat) => onSave(withSeat(stored, seatId, next));
  const taken = editable ? editable.models.map((entry) => entry.model) : [];
  const mode = editable ? seatSelectionMode(editable) : "quota";
  const showSelectionMode = editable ? shouldShowSelectionMode(editable) : false;
  const showRankNumbers = Boolean(editable && showSelectionMode && seatUsesOrder(editable));
  const reorderHint = showRankNumbers ? "Used from top to bottom on exhaustion" : "Drag to reorder";

  const applySeatRecommended = () => {
    if (!hasRecommended) return;
    if (follows === null) {
      onSave(withSeat(stored, seatId, null));
      return;
    }
    const parentSeat = seatLists(stored, defaults, follows);
    if (seatsMatch(parentSeat, recommended)) {
      onSave(withSeat(stored, seatId, null));
    } else {
      save(recommended);
    }
  };

  const addModel = (slug: string) => {
    if (!editable) return;
    const rec = recommendedEntryForModel(recommendedEntries, slug);
    save(addSeatModel(editable, { model: slug, effort: rec?.effort ?? null }));
  };

  return (
    <>
      {hasRecommended ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-foreground/[0.03] px-4 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] leading-[15px] text-muted-foreground">
            <span className="shrink-0">Upstream default</span>
            <span className="truncate font-medium text-foreground/90" translate="no">
              {formatRecommendedList(recommended, models)}
            </span>
          </div>
          {matchesRecommended ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">Using recommended</span>
          ) : (
            <Button size="xs" variant="outline" onClick={applySeatRecommended}>
              Apply recommended
            </Button>
          )}
        </div>
      ) : null}
      {follows !== null ? (
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 pt-2.5">
          <span className="text-[13px] text-foreground">Models</span>
          <ToggleGroup
            aria-label="Models"
            variant="segmented"
            value={[own === null ? FOLLOW : OWN]}
            onValueChange={(next) => {
              const choice = (next as string[]).find((value) => value !== (own === null ? FOLLOW : OWN));
              if (choice === FOLLOW) onSave(withSeat(stored, seatId, null));
              if (choice === OWN) save(seatLists(stored, defaults, follows));
            }}
          >
            <Toggle value={FOLLOW} className="px-2 sm:px-3">
              {SAME_AS[follows]}
            </Toggle>
            <Toggle value={OWN} className="px-2 sm:px-3">
              Own models
            </Toggle>
          </ToggleGroup>
        </div>
      ) : null}
      {editable ? (
        <>
          <ModelList
            entries={editable.models}
            models={models}
            taken={taken}
            recommendedEntries={recommendedEntries}
            showRankNumbers={showRankNumbers}
            reorderHint={reorderHint}
            onAdd={addModel}
            onRemove={(slug) => save(removeSeatModel(editable, slug))}
            onEffort={(slug, effort) => save(setSeatModelEffort(editable, slug, effort))}
            onReorder={(from, to) => save(reorderSeatModels(editable, from, to))}
          />
          {showSelectionMode ? (
            <div className="mx-4 mt-2 space-y-2 border-t border-border/50 pt-2.5 pb-1">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium leading-4 text-foreground">Selection mode</div>
                  <div className="mt-0.5 text-[11px] leading-[15px] text-muted-foreground">
                    {SELECTION_MODE_META[mode].description}
                  </div>
                </div>
                <Select
                  value={mode}
                  onValueChange={(next) => {
                    if (typeof next === "string" && (SELECTION_MODES as readonly string[]).includes(next)) {
                      save(withSeatSelectionMode(editable, next as AllocationSelectionMode));
                    }
                  }}
                >
                  <SelectTrigger size="sm" className="w-40 min-w-40" aria-label="Selection mode">
                    <SelectValue>{SELECTION_MODE_META[mode].label}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {SELECTION_MODES.map((candidate) => (
                      <SelectItem key={candidate} value={candidate}>
                        <span className="block">
                          <span className="block text-[12.5px] leading-4">{SELECTION_MODE_META[candidate].label}</span>
                          <span className="mt-0.5 block text-[11px] leading-[14px] text-muted-foreground">
                            {SELECTION_MODE_META[candidate].description}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              {mode === "custom" ? (
                <div className="space-y-1">
                  <TextField
                    value={editable.selectionNote ?? ""}
                    label="Custom selection condition"
                    placeholder="e.g. Use Astra for backend debugging, Neon for UI and docs"
                    allowEmpty
                    onCommit={(text) => save(withSeatSelectionNote(editable, text))}
                  />
                  <p className="text-[11px] leading-[14px] text-muted-foreground">
                    Automatic picks fall back to listed order.
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function TextField({
  value,
  label,
  placeholder,
  allowEmpty = false,
  onCommit,
}: {
  readonly value: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly allowEmpty?: boolean;
  readonly onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Input
      size="sm"
      value={draft}
      aria-label={label}
      {...(placeholder ? { placeholder } : {})}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => {
        const trimmed = draft.trim();
        if ((allowEmpty || trimmed) && trimmed !== value) onCommit(trimmed);
        else setDraft(value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

function RuleEditor({
  rule,
  models,
  onChange,
}: {
  readonly rule: AllocationRule;
  readonly models: readonly AllocationModel[];
  readonly onChange: (rule: AllocationRule | null) => void;
}) {
  const removeButton = (
    <Button size="xs" variant="ghost" onClick={() => onChange(null)}>
      Remove rule
    </Button>
  );
  if (rule.kind === "fixed") {
    return (
      <div className="space-y-2 px-4 pt-2.5">
        <TextField value={rule.work} label="Kind of work" onCommit={(work) => onChange({ ...rule, work })} />
        <div className="flex min-h-9 items-center gap-2.5">
          <ModelIcon slug={rule.model} />
          <Select
            value={rule.model}
            onValueChange={(next) => {
              if (typeof next === "string" && next) onChange({ ...rule, model: next, effort: null });
            }}
          >
            <SelectTrigger size="sm" className="min-w-0 flex-1" aria-label="Model">
              <SelectValue>
                <span translate="no">{models.find((model) => model.slug === rule.model)?.name ?? rule.model}</span>
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              {models.map((model) => (
                <SelectItem key={model.slug} value={model.slug}>
                  <span className="inline-flex items-center gap-2">
                    <ModelIcon slug={model.slug} />
                    <span translate="no">{model.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <EffortSelect slug={rule.model} effort={rule.effort} models={models} onChange={(effort) => onChange({ ...rule, effort })} />
        </div>
        <div className="flex justify-end">{removeButton}</div>
      </div>
    );
  }
  if (rule.kind === "note") {
    return (
      <div className="space-y-2 px-4 pt-2.5">
        <TextField value={rule.text} label="Model notes" onCommit={(text) => onChange({ ...rule, text })} />
        <div className="flex justify-end">{removeButton}</div>
      </div>
    );
  }
  const listEntries = rule.models.map((model) => ({ model, effort: null }));
  const setModels = (next: readonly string[]) =>
    next.length === 0 ? onChange(null) : onChange({ ...rule, models: next } as AllocationRule);
  return (
    <>
      {rule.kind === "avoid" ? (
        <div className="flex min-h-11 items-center justify-between gap-4 px-4 pt-2.5">
          <span className="text-[13px] text-foreground">Seat</span>
          <Select
            value={rule.seat}
            onValueChange={(next) => {
              if (typeof next === "string" && next) onChange({ ...rule, seat: next as SeatId });
            }}
          >
            <SelectTrigger size="sm" className="w-48" aria-label="Seat">
              <SelectValue>{SEAT_FULL_NAME[rule.seat]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {SEAT_IDS.map((seat) => (
                <SelectItem key={seat} value={seat}>
                  {SEAT_FULL_NAME[seat]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      <ModelList
        entries={listEntries}
        models={models}
        taken={rule.models}
        onAdd={(slug) => setModels([...rule.models, slug])}
        onRemove={(slug) => setModels(rule.models.filter((model) => model !== slug))}
      />
    </>
  );
}

const RULE_TEXT = {
  fixed: "In any seat, this model is used",
  approval: "Used only when you name it or approve it",
} as const;

/** The person's own words (a kind of work, a note) are shown as written, never translated. */
function ruleTitle(rule: AllocationRule): ReactNode {
  if (rule.kind === "fixed") return <span translate="no">{rule.work}</span>;
  if (rule.kind === "avoid") return NOT_USED_AS[rule.seat];
  if (rule.kind === "approval") return "Only with permission";
  return "Model notes";
}

function AddRuleSelect({ models, onAdd }: { readonly models: readonly AllocationModel[]; readonly onAdd: (rule: AllocationRule) => void }) {
  const first = models[0]?.slug;
  if (!first) return null;
  const make: Record<string, () => AllocationRule> = {
    fixed: () => ({ kind: "fixed", work: "Design", model: first, effort: null }),
    avoid: () => ({ kind: "avoid", seat: "verifier", models: [first] }),
    approval: () => ({ kind: "approval", models: [first] }),
  };
  return (
    <Select
      value=""
      onValueChange={(next) => {
        if (typeof next === "string" && make[next]) onAdd(make[next]!());
      }}
    >
      <SelectTrigger size="sm" variant="ghost" className="w-auto min-w-0 -ms-1.5 px-1.5" icon={<span />} aria-label="Add rule">
        <span className="inline-flex items-center gap-1.5 text-[13px]">
          <PlusIcon className="size-3.5" aria-hidden />
          Add rule
        </span>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        <SelectItem value="fixed">A fixed model for a kind of work</SelectItem>
        <SelectItem value="avoid">Models kept out of a seat</SelectItem>
        <SelectItem value="approval">Models used only with permission</SelectItem>
      </SelectPopup>
    </Select>
  );
}

function NoteRow({
  note,
  onChange,
  onRemove,
}: {
  readonly note: NoteAllocationRule;
  readonly onChange: (text: string) => void;
  readonly onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.text);
  useEffect(() => {
    if (!editing) setDraft(note.text);
  }, [editing, note.text]);

  const commit = () => {
    const trimmed = draft.trim();
    setEditing(false);
    if (trimmed && trimmed !== note.text) onChange(trimmed);
    else setDraft(note.text);
  };

  if (editing) {
    return (
      <div data-rubato-list-row="" className="flex min-h-11 items-center gap-2 px-4 py-2">
        <Input
          size="sm"
          autoFocus
          translate="no"
          aria-label="Edit note"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape") {
              setDraft(note.text);
              setEditing(false);
            }
          }}
        />
      </div>
    );
  }

  return (
    <div data-rubato-list-row="" className="flex min-h-11 items-center gap-2.5 px-4 py-2">
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="min-w-0 flex-1 cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-[4px]"
      >
        <span translate="no" className="block whitespace-pre-wrap break-words text-[13px] leading-[18px] text-foreground">
          {note.text}
        </span>
      </button>
      <Button size="icon-xs" variant="ghost" aria-label="Remove note" onClick={onRemove}>
        <MinusIcon />
      </Button>
    </div>
  );
}

function AddNoteRow({ onAdd }: { readonly onAdd: (text: string) => void }) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed) onAdd(trimmed);
    setDraft("");
    setAdding(false);
  };

  if (adding) {
    return (
      <div className="flex min-h-11 items-center gap-2 px-4 py-2">
        <Input
          size="sm"
          autoFocus
          translate="no"
          aria-label="New note"
          placeholder="Write a standing model preference…"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape") {
              setDraft("");
              setAdding(false);
            }
          }}
        />
        <Button size="xs" onClick={commit} disabled={!draft.trim()}>
          Save
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            setDraft("");
            setAdding(false);
          }}
        >
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-9 items-center px-4 py-1">
      <Button
        size="sm"
        variant="ghost"
        className="-ms-1.5 h-8 px-1.5 text-[13px] font-normal"
        onClick={() => setAdding(true)}
      >
        <PlusIcon className="size-3.5" aria-hidden />
        Add note
      </Button>
    </div>
  );
}

function DefaultsUpdateBanner({
  defaultsUpdate,
  busy = false,
  onAdopt,
  onDismiss,
}: {
  readonly defaultsUpdate: DefaultsUpdateInfo;
  readonly busy?: boolean;
  readonly onAdopt?: () => void;
  readonly onDismiss?: () => void;
}) {
  return (
    <RubatoGroupedCard>
      <div className="space-y-2.5 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <RubatoStatusTag tone="info">Update</RubatoStatusTag>
          <span className="text-[13px] font-medium leading-4 text-foreground">
            New recommended defaults available
          </span>
        </div>
        <div className="space-y-1">
          {defaultsUpdate.summary ? (
            <p className="text-[12px] leading-[17px] text-foreground/90">{defaultsUpdate.summary}</p>
          ) : null}
          <p className="text-[11px] leading-[16px] text-muted-foreground">
            Your customized seats were kept. Adopting updates seats to the new defaults while preserving your rules and notes.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
          <Button size="xs" variant="outline" disabled={busy} onClick={onDismiss}>
            Keep current settings
          </Button>
          <Button size="xs" disabled={busy} onClick={onAdopt}>
            Use recommended defaults
          </Button>
        </div>
      </div>
    </RubatoGroupedCard>
  );
}

const GROUPS: ReadonlyArray<{ readonly title: string; readonly caption: string; readonly seats: readonly SeatId[] }> = [
  { title: "Lead", caption: "When a companion starts one", seats: ["leadMain", "leadLight"] },
  { title: "Team", caption: "When a lead builds one", seats: ["owner", "verifier"] },
  { title: "Subagents", caption: "When a lead or owner starts one", seats: ["subagentMain", "subagentLight"] },
];

function ModelChip({ slug, name }: { readonly slug: string; readonly name: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] leading-4 text-foreground/90">
      <ModelIcon slug={slug} />
      <span className="truncate" translate="no">
        {name}
      </span>
    </span>
  );
}

function SeatValueSummary({
  seat,
  followsLabel,
  nameOf,
}: {
  readonly seat: AllocationSeat;
  readonly followsLabel: string | null;
  readonly nameOf: (slug: string) => string;
}) {
  if (seat.models.length === 0) {
    return followsLabel ? (
      <RubatoStatusTag tone="neutral">{followsLabel}</RubatoStatusTag>
    ) : (
      <span>None</span>
    );
  }
  const sep = seatUsesOrder(seat) ? "→" : "·";
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {followsLabel ? <RubatoStatusTag tone="neutral">{followsLabel}</RubatoStatusTag> : null}
      {seat.models.map((entry, index) => (
        <span key={`${entry.model}-${index}`} className="inline-flex min-w-0 items-center gap-1.5">
          {index > 0 ? (
            <span className="shrink-0 text-[11px] text-muted-foreground/70" aria-hidden>
              {sep}
            </span>
          ) : null}
          <ModelChip slug={entry.model} name={nameOf(entry.model)} />
        </span>
      ))}
    </span>
  );
}

/** The allocation block as it renders, given loaded state; split out so it can be drawn without a server. */
export function AgentAllocationView({
  stored,
  defaults,
  recommendedModels = null,
  models,
  onSave,
  defaultsUpdate,
  updatingDefaults = false,
  onAdoptDefaults,
  onDismissDefaultsUpdate,
  browserBackend = null,
  computerUseSupported = null,
  initiallyOpen = [],
}: {
  readonly stored: Allocation;
  readonly defaults: Allocation;
  readonly recommendedModels?: Readonly<Record<SeatId, readonly AllocationEntry[]>> | null;
  readonly models: readonly AllocationModel[];
  readonly onSave: (next: Allocation) => void;
  readonly defaultsUpdate?: DefaultsUpdateInfo | null;
  readonly updatingDefaults?: boolean;
  readonly onAdoptDefaults?: () => void;
  readonly onDismissDefaultsUpdate?: () => void;
  readonly browserBackend?: WorkerGroupEnvironment["browserBackend"];
  readonly computerUseSupported?: WorkerGroupEnvironment["computerUseSupported"];
  /** Seat ids, or `rule-<index>`, shown open on first render. */
  readonly initiallyOpen?: readonly string[];
}) {
  const nameOf = (slug: string) => resolveAllocationModelName(slug, models);
  const effortLabel = (effort: string) => EFFORT_LABEL[effort as AllocationEffort] ?? effort;
  const { notes, exceptionRules } = splitNotesAndRules(stored.rules);
  const rulesInitiallyOpen = initiallyOpen.some((id) => id.startsWith("rule-"));
  const [rulesOpen, setRulesOpen] = useState(rulesInitiallyOpen);
  const workerCaption = resolveWorkerGroupCaption({ browserBackend, computerUseSupported });
  const groups = workerCaption
    ? [
        ...GROUPS,
        {
          title: "Browser & Computer use",
          caption: workerCaption,
          seats: ["workerMain", "workerLight"] as readonly SeatId[],
        },
      ]
    : GROUPS;
  const rulesSummary =
    exceptionRules.length === 0
      ? "None"
      : exceptionRules.length === 1
        ? "1 rule"
        : `${exceptionRules.length} rules`;
  return (
    <div className="space-y-7">
      {defaultsUpdate?.available ? (
        <DefaultsUpdateBanner
          defaultsUpdate={defaultsUpdate}
          busy={updatingDefaults}
          {...(onAdoptDefaults ? { onAdopt: onAdoptDefaults } : {})}
          {...(onDismissDefaultsUpdate ? { onDismiss: onDismissDefaultsUpdate } : {})}
        />
      ) : null}
      {groups.map((group) => (
        <RubatoSettingsGroupSection
          key={group.title}
          title={group.title}
          headerAction={<span className="text-[11px] font-normal text-muted-foreground">{group.caption}</span>}
        >
          {group.seats.map((seatId) => {
            const follows = SEAT_FOLLOWS[seatId];
            const isFollowing = stored.seats[seatId] === null && follows !== null;
            const effectiveSeat = seatLists(stored, defaults, seatId);
            return (
              <DisclosureRow
                key={seatId}
                title={SEAT_TEXT[seatId].title}
                subtitle={SEAT_TEXT[seatId].description}
                value={
                  <SeatValueSummary
                    seat={effectiveSeat}
                    followsLabel={isFollowing ? SEAT_FULL_NAME[follows] : null}
                    nameOf={nameOf}
                  />
                }
                defaultOpen={initiallyOpen.includes(seatId)}
              >
                <SeatEditor
                  seatId={seatId}
                  stored={stored}
                  defaults={defaults}
                  recommendedModels={recommendedModels}
                  models={models}
                  onSave={onSave}
                />
              </DisclosureRow>
            );
          })}
        </RubatoSettingsGroupSection>
      ))}
      <RubatoSettingsGroupSection
        title="Model notes"
        footer="Standing model preferences agents read before picking a model."
      >
        {notes.length === 0 ? (
          <p className="px-4 py-2.5 text-[12px] leading-[17px] text-muted-foreground">
            No notes yet. Tell Rubato your model preferences in chat or add one here.
          </p>
        ) : (
          notes.map(({ index, rule }) => (
            <NoteRow
              key={`note-${index}`}
              note={rule}
              onChange={(text) => onSave(replaceRule(stored, index, { kind: "note", text }))}
              onRemove={() => onSave(replaceRule(stored, index, null))}
            />
          ))
        )}
        <AddNoteRow onAdd={(text) => onSave(addNote(stored, text))} />
      </RubatoSettingsGroupSection>
      <RubatoSettingsGroupSection
        title="Rules"
        footer="A model you name in a request still wins over this allocation."
      >
        <Collapsible open={rulesOpen} onOpenChange={setRulesOpen}>
          <CollapsibleTrigger
            data-rubato-list-row=""
            className="flex min-h-[44px] w-full cursor-pointer items-center gap-2.5 px-4 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="min-w-0 flex-1 text-[13px] leading-4 text-foreground">
              Exception rules
            </span>
            <span className="shrink-0 text-[12px] text-muted-foreground">{rulesSummary}</span>
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-150 motion-reduce:transition-none",
                rulesOpen && "rotate-90",
              )}
            />
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="divide-y divide-border/50 border-t border-border/50">
              {exceptionRules.map(({ rule, index }) => (
                <DisclosureRow
                  key={`${rule.kind}-${index}`}
                  title={ruleTitle(rule)}
                  subtitle={
                    rule.kind === "fixed" || rule.kind === "approval" ? RULE_TEXT[rule.kind] : undefined
                  }
                  value={ruleSummary(rule, nameOf, effortLabel)}
                  defaultOpen={initiallyOpen.includes(`rule-${index}`)}
                >
                  <RuleEditor rule={rule} models={models} onChange={(next) => onSave(replaceRule(stored, index, next))} />
                </DisclosureRow>
              ))}
              <div className="flex min-h-9 items-center px-4 py-1">
                <AddRuleSelect models={models} onAdd={(rule) => onSave({ ...stored, rules: [...stored.rules, rule] })} />
              </div>
            </div>
          </CollapsiblePanel>
        </Collapsible>
      </RubatoSettingsGroupSection>
    </div>
  );
}

export function RubatoAgentAllocationSection({
  environmentId,
  models,
  browserBackend = null,
  computerUseSupported = null,
  headerAction,
  topContent,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly models: readonly AllocationModel[];
  readonly browserBackend?: WorkerGroupEnvironment["browserBackend"];
  readonly computerUseSupported?: WorkerGroupEnvironment["computerUseSupported"];
  readonly headerAction?: ReactNode;
  readonly topContent?: ReactNode;
}) {
  const [status, setStatus] = useState<AgentAllocationStatus | null>(null);
  const [stored, setStored] = useState<Allocation | null>(null);
  const [updatingDefaults, setUpdatingDefaults] = useState(false);

  const load = useCallback(async () => {
    if (environmentId === null) return;
    try {
      const next = await rubatoAgentAllocation.status(environmentId);
      setStatus(next);
      setStored(next.stored ?? EMPTY_ALLOCATION);
    } catch (error) {
      reportError("Could not read the agent allocation", error);
    }
  }, [environmentId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const onHandled = () => {
      void load();
    };
    window.addEventListener(ALLOCATION_DEFAULTS_HANDLED_EVENT, onHandled);
    return () => window.removeEventListener(ALLOCATION_DEFAULTS_HANDLED_EVENT, onHandled);
  }, [load]);

  const save = async (next: Allocation) => {
    const previous = stored;
    setStored(next);
    try {
      const saved = await rubatoAgentAllocation.update(environmentId, next);
      setStatus(saved);
      setStored(saved.stored ?? EMPTY_ALLOCATION);
    } catch (error) {
      setStored(previous);
      reportError("Could not save the agent allocation", error);
    }
  };

  const adoptDefaults = async () => {
    if (updatingDefaults) return;
    setUpdatingDefaults(true);
    try {
      const saved = await rubatoAgentAllocation.adoptDefaults(environmentId);
      setStatus(saved);
      setStored(saved.stored ?? EMPTY_ALLOCATION);
      emitAllocationDefaultsHandled(saved.defaultsUpdate?.version);
      toastManager.add({
        type: "success",
        title: "Recommended defaults applied",
        description: "Your rules and notes were kept.",
      });
    } catch (error) {
      reportError("Could not apply recommended defaults", error);
    } finally {
      setUpdatingDefaults(false);
    }
  };

  const dismissDefaultsUpdate = async () => {
    if (updatingDefaults) return;
    setUpdatingDefaults(true);
    try {
      const saved = await rubatoAgentAllocation.dismissDefaultsUpdate(environmentId);
      setStatus(saved);
      setStored(saved.stored ?? EMPTY_ALLOCATION);
      emitAllocationDefaultsHandled(saved.defaultsUpdate?.version);
    } catch (error) {
      reportError("Could not save your choice", error);
    } finally {
      setUpdatingDefaults(false);
    }
  };

  const combinedHeaderAction = (
    <div className="flex items-center gap-1.5">
      {status ? (
        <Button
          size="xs"
          variant="outline"
          disabled={updatingDefaults}
          onClick={() => void adoptDefaults()}
        >
          <RotateCcwIcon className="size-3" aria-hidden />
          Use recommended defaults
        </Button>
      ) : null}
      {headerAction}
    </div>
  );

  return (
    <SettingsSection
      id="rubato-agent-allocation"
      title="Agent allocation"
      variant="plain"
      headerAction={combinedHeaderAction}
    >
      {topContent}
      {status && stored ? (
        <>
          {status.configError ? (
            <RubatoGroupedCard>
              <p className="px-4 py-2.5 text-[13px] text-muted-foreground">
                The saved allocation could not be read, so the default is in use. Saving here writes a new one.
              </p>
            </RubatoGroupedCard>
          ) : null}
          <AgentAllocationView
            stored={stored}
            defaults={status.defaults ?? { ...EMPTY_ALLOCATION, seats: { ...EMPTY_ALLOCATION.seats, leadMain: EMPTY_SEAT } }}
            recommendedModels={status.recommendedModels ?? null}
            models={models}
            onSave={(next) => void save(next)}
            defaultsUpdate={status.defaultsUpdate ?? null}
            updatingDefaults={updatingDefaults}
            onAdoptDefaults={() => void adoptDefaults()}
            onDismissDefaultsUpdate={() => void dismissDefaultsUpdate()}
            browserBackend={browserBackend}
            computerUseSupported={computerUseSupported}
          />
        </>
      ) : (
        <div className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          <span>Loading the agent allocation…</span>
        </div>
      )}
    </SettingsSection>
  );
}
