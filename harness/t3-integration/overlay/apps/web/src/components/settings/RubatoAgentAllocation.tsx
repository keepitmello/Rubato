// Settings > Models > Agent allocation: standing model preferences and four model pools.
// Callers pick from the right pool
// for any role based on task, notes, and quota. The setting itself, its defaults and the text
// agents read at spawn time live in
// harness/pi-runtime/features/session-link/agent-allocation.mjs.
import { useAtomValue } from "@effect/atom-react";
import { primaryServerProvidersAtom } from "../../state/server";
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronRightIcon, MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import {
  type Allocation,
  type AllocationEffort,
  type AllocationEntry,
  type AllocationRule,
  type AllocationSeat,
  type AgentAllocationStatus,
  type DefaultsUpdateInfo,
  defaultsUpdateImpact,
  rubatoAgentAllocation,
  type SeatId,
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
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import {
  addNote,
  addSeatModel,
  EMPTY_ALLOCATION,
  EMPTY_SEAT,
  filterDefaultsToCatalogue,
  filterRecommendedToCatalogue,
  findAllocationModel,
  type NoteAllocationRule,
  POOL_SEAT_IDS,
  recommendedEntryForModel,
  removeSeatModel,
  replaceRule,
  resolveAllocationModelName,
  ruleSummary,
  SEAT_FULL_NAME,
  seatLists,
  seatRecommendedEntries,
  seatsMatch,
  seatUpstreamDefault,
  setSeatModelEffort,
  splitNotesAndRules,
  withSeat,
} from "./RubatoAgentAllocation.logic";
import { DEFAULT_CHOICES, EFFORT_LABEL, offeredLevels } from "./RubatoEffortSettings.logic";
import { RubatoGroupedCard, RubatoSettingsGroupSection, RubatoStatusTag } from "./RubatoSettingsPatterns";
import { SettingsSection } from "./settingsLayout";

export interface AllocationModel {
  readonly slug: string;
  readonly name: string;
  readonly capabilities?: unknown;
}

const POOL_DESCRIPTIONS: Readonly<Record<(typeof POOL_SEAT_IDS)[number], string>> = {
  leadLight: "Most work — design, implementation, investigation, and verification.",
  leadMain: "Unusually hard tasks where peak reasoning is worth the extra cost and latency.",
  workerMain: "Multi-site research and synthesis in the built-in browser.",
  workerLight: "Quick lookups and automation in the built-in browser, plus desktop app control.",
};

const NOT_USED_AS: Readonly<Record<SeatId, string>> = {
  leadLight: "Excluded from Standard models",
  leadMain: "Excluded from Deep models",
  owner: "Excluded from Team lead",
  verifier: "Excluded from Reviewer",
  subagentLight: "Excluded from Worker (standard)",
  subagentMain: "Excluded from Worker (deep)",
  workerMain: "Excluded from Research",
  workerLight: "Excluded from Browser & Computer Use",
};

const DEFAULT_EFFORT = "__default__";

function ModelIcon({ slug }: { readonly slug: string }) {
  const Icon = iconForProviderModel("rubato-pi" as never, { slug });
  return Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null;
}

function reportError(title: string, error: unknown) {
  console.error(title, error);
  toastManager.add({ type: "error", title, description: "Check your connection and try again." });
}

/** One folded row in a grouped card: title and subtitle, a calm value, a disclosure chevron. */
function DisclosureRow({
  title,
  subtitle,
  value,
  defaultOpen = false,
  seatId,
  children,
}: {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly value?: ReactNode;
  readonly defaultOpen?: boolean;
  readonly seatId?: SeatId;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        data-rubato-list-row=""
        data-allocation-seat={seatId}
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

/** An unordered pool of models with effort select and ＋/− controls. */
function ModelList({
  title,
  caption,
  entries,
  models,
  taken,
  recommendedEntries = [],
  onAdd,
  onRemove,
  onEffort,
}: {
  readonly title?: string;
  readonly caption?: string;
  readonly entries: readonly AllocationEntry[];
  readonly models: readonly AllocationModel[];
  readonly taken: readonly string[];
  readonly recommendedEntries?: readonly AllocationEntry[];
  readonly onAdd: (slug: string) => void;
  readonly onRemove: (slug: string) => void;
  readonly onEffort?: (slug: string, effort: AllocationEffort | null) => void;
}) {
  return (
    <div className="px-4 pt-2.5">
      {title ? (
        <div className="flex min-h-6 flex-wrap items-baseline justify-between gap-x-4">
          <h4 className="text-[13px] font-medium text-foreground">{title}</h4>
          {caption ? <span className="text-[11px] text-muted-foreground">{caption}</span> : null}
        </div>
      ) : null}
      <ul className="mt-1 divide-y divide-border/40">
        {entries.map((entry) => {
          const name = resolveAllocationModelName(entry.model, models);
          const rec = recommendedEntryForModel(recommendedEntries, entry.model);
          return (
            <li
              key={entry.model}
              className="flex min-h-9 items-center gap-2 py-0.5"
            >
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
      </div>
    </div>
  );
}

function formatRecommendedList(
  seat: AllocationSeat,
  models: readonly AllocationModel[],
): string {
  return seat.models
    .map((entry) => {
      const name = resolveAllocationModelName(entry.model, models);
      const effort = entry.effort ? (EFFORT_LABEL[entry.effort] ?? entry.effort) : null;
      return effort ? `${name} (${effort})` : name;
    })
    .join(" · ");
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
  const seat = seatLists(stored, defaults, seatId);
  const recommended = seatUpstreamDefault(defaults, seatId);
  const recommendedEntries = seatRecommendedEntries(defaults, recommendedModels, seatId);
  const hasRecommended = recommended.models.length > 0;
  const matchesRecommended = hasRecommended && seatsMatch(seat, recommended);
  const save = (next: AllocationSeat) => {
    let updated = withSeat(stored, seatId, next);
    if (seatId === "workerMain" && updated.seats.workerLight !== null) {
      updated = withSeat(updated, "workerLight", null);
    }
    onSave(updated);
  };
  const taken = seat.models.map((entry) => entry.model);

  const applySeatRecommended = () => {
    if (!hasRecommended) return;
    let updated = withSeat(stored, seatId, null);
    if (seatId === "workerMain" && updated.seats.workerLight !== null) {
      updated = withSeat(updated, "workerLight", null);
    }
    onSave(updated);
  };

  const addModel = (slug: string) => {
    const rec = recommendedEntryForModel(recommendedEntries, slug);
    save(addSeatModel(seat, { model: slug, effort: rec?.effort ?? null }));
  };

  return (
    <>
      {hasRecommended ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-foreground/[0.03] px-4 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] leading-[15px] text-muted-foreground">
            <span className="shrink-0">Rubato recommended</span>
            <span className="truncate font-medium text-foreground/90" translate="no">
              {formatRecommendedList(recommended, models)}
            </span>
          </div>
          {matchesRecommended ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">Using recommended</span>
          ) : (
            <Button size="xs" variant="outline" data-allocation-apply-recommended={seatId} onClick={applySeatRecommended}>
              Apply
            </Button>
          )}
        </div>
      ) : null}
      <ModelList
        entries={seat.models}
        models={models}
        taken={taken}
        recommendedEntries={recommendedEntries}
        onAdd={addModel}
        onRemove={(slug) => save(removeSeatModel(seat, slug))}
        onEffort={(slug, effort) => save(setSeatModelEffort(seat, slug, effort))}
      />
      {seat.models.length >= 2 ? (
        <p className="px-4 pt-1 pb-1 text-[11px] leading-[15px] text-muted-foreground">
          Agents choose from these models based on the task, notes, and quota.
        </p>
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
          <span className="text-[13px] text-foreground">Role</span>
          <Select
            value={rule.seat}
            onValueChange={(next) => {
              if (typeof next === "string" && next) onChange({ ...rule, seat: next as SeatId });
            }}
          >
            <SelectTrigger size="sm" className="w-48" aria-label="Role">
              <SelectValue>{SEAT_FULL_NAME[rule.seat]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(POOL_SEAT_IDS.some((seat) => seat === rule.seat) ? POOL_SEAT_IDS : [...POOL_SEAT_IDS, rule.seat]).map((seat) => (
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
  fixed: "Always use this model",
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
    avoid: () => ({ kind: "avoid", seat: "leadMain", models: [first] }),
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
        <SelectItem value="avoid">Excluded models</SelectItem>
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
          data-allocation-note-input=""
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
        <Button size="xs" data-allocation-note-save="" onClick={commit} disabled={!draft.trim()}>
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
        data-allocation-add-note=""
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
            {defaultsUpdateImpact(defaultsUpdate)}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
          <Button size="xs" variant="outline" data-allocation-keep-defaults="" disabled={busy} onClick={onDismiss}>
            Keep current settings
          </Button>
          <Button size="xs" data-allocation-adopt-defaults="" disabled={busy} onClick={onAdopt}>
            Use recommended defaults
          </Button>
        </div>
      </div>
    </RubatoGroupedCard>
  );
}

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
  nameOf,
}: {
  readonly seat: AllocationSeat;
  readonly nameOf: (slug: string) => string;
}) {
  if (seat.models.length === 0) {
    return <span>None</span>;
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {seat.models.map((entry, index) => (
        <span key={`${entry.model}-${index}`} className="inline-flex min-w-0 items-center gap-1.5">
          {index > 0 ? (
            <span className="shrink-0 text-[11px] text-muted-foreground/70" aria-hidden>
              ·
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
  browserOnly = false,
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
  readonly browserOnly?: boolean;
  /** Seat ids, or `rule-<index>`, shown open on first render. */
  readonly initiallyOpen?: readonly string[];
}) {
  const availableDefaults = useMemo(() => filterDefaultsToCatalogue(defaults, models), [defaults, models]);
  const availableRecommended = useMemo(
    () => filterRecommendedToCatalogue(recommendedModels, models),
    [recommendedModels, models],
  );
  const nameOf = (slug: string) => resolveAllocationModelName(slug, models);
  const effortLabel = (effort: string) => EFFORT_LABEL[effort as AllocationEffort] ?? effort;
  const { notes, exceptionRules } = splitNotesAndRules(stored.rules);
  const rulesInitiallyOpen = initiallyOpen.some((id) => id.startsWith("rule-"));
  const [rulesOpen, setRulesOpen] = useState(rulesInitiallyOpen);
  const visiblePools = POOL_SEAT_IDS.filter((id) => !browserOnly || id === "workerMain" || id === "workerLight").map((seatId) => ({
    seatId, title: SEAT_FULL_NAME[seatId], description: POOL_DESCRIPTIONS[seatId],
  }));
  const rulesSummary =
    exceptionRules.length === 0
      ? "None"
      : exceptionRules.length === 1
        ? "1 rule"
        : `${exceptionRules.length} rules`;
  const poolRows = visiblePools.map(({ seatId, title, description }) => {
    const effectiveSeat = seatLists(stored, availableDefaults, seatId);
    return (
      <DisclosureRow
        key={seatId}
        seatId={seatId}
        title={title}
        subtitle={description}
        value={<SeatValueSummary seat={effectiveSeat} nameOf={nameOf} />}
        defaultOpen={initiallyOpen.includes(seatId)}
      >
        <SeatEditor
          seatId={seatId}
          stored={stored}
          defaults={availableDefaults}
          recommendedModels={availableRecommended}
          models={models}
          onSave={onSave}
        />
      </DisclosureRow>
    );
  });
  if (browserOnly) return <RubatoGroupedCard>{poolRows}</RubatoGroupedCard>;
  return (
    <div className="space-y-(--rb-section-gap)">
      {defaultsUpdate?.available ? (
        <DefaultsUpdateBanner
          defaultsUpdate={defaultsUpdate}
          busy={updatingDefaults}
          {...(onAdoptDefaults ? { onAdopt: onAdoptDefaults } : {})}
          {...(onDismissDefaultsUpdate ? { onDismiss: onDismissDefaultsUpdate } : {})}
        />
      ) : null}
      <RubatoSettingsGroupSection id="rubato-allocation-models" title="Models">
        {poolRows}
      </RubatoSettingsGroupSection>
      <RubatoSettingsGroupSection
        id="rubato-allocation-rules"
        title="Rules"
        footer="A model you name in a request still takes priority."
      >
        <div
          data-rubato-list-row=""
          className="flex min-h-[48px] items-center justify-between gap-4 px-4 py-2.5"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="text-[13px] leading-4 text-foreground">
              Consider quota when picking models
            </div>
            <div className="text-[12px] leading-[16px] text-muted-foreground">
              Off by default to balance usage evenly. Turn on to prefer models with more quota left.
            </div>
          </div>
          <Switch
            data-allocation-quota-toggle=""
            checked={stored.considerQuota === true}
            onCheckedChange={(checked) => onSave({ ...stored, considerQuota: Boolean(checked) })}
            aria-label="Consider quota when picking models"
          />
        </div>
        <Collapsible open={rulesOpen} onOpenChange={setRulesOpen}>
          <CollapsibleTrigger
            data-rubato-list-row=""
            data-allocation-exception-count={String(exceptionRules.length)}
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
      <RubatoSettingsGroupSection
        id="rubato-allocation-notes"
        title="Model notes"
        footer="Tell Rubato your model preferences in chat (including role or task rules) and they collect here."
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
    </div>
  );
}

// Allocation and the browser backend are both served by the primary environment.
export function useAllocationCatalogue() {
  const providers = useAtomValue(primaryServerProvidersAtom);
  return useMemo(
    () => providers.find((provider) => provider.driver === "rubato-pi")?.models ?? [],
    [providers],
  );
}

export function RubatoBrowserModelAssignments({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const models = useAllocationCatalogue();
  return <RubatoAgentAllocationSection environmentId={environmentId} models={models} browserOnly />;
}

export function RubatoAgentAllocationSection({
  environmentId,
  models,
  headerAction,
  topContent,
  browserOnly = false,
}: {
  readonly browserOnly?: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly models: readonly AllocationModel[];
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
      reportError("Could not load model assignments", error);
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
      reportError("Could not save model assignments", error);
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
      {status?.hasCustomSeats && !status.defaultsUpdate?.available ? (
        <Button
          size="xs"
          variant="outline"
          disabled={updatingDefaults}
          onClick={() => void adoptDefaults()}
        >
          <RotateCcwIcon className="size-3" aria-hidden />
          Reset to defaults
        </Button>
      ) : null}
      {headerAction}
    </div>
  );

  return (
    <SettingsSection
      id="rubato-agent-allocation"
      title={browserOnly ? "ego (lite) models" : "Model defaults"}
      variant="plain"
      headerAction={browserOnly ? null : combinedHeaderAction}
    >
      {topContent}
      {status && stored ? (
        <>
          {status.configError ? (
            <RubatoGroupedCard>
              <p className="px-4 py-2.5 text-[13px] text-muted-foreground">
                Could not load saved model assignments, so defaults are in use. Saving here creates a new file.
              </p>
            </RubatoGroupedCard>
          ) : null}
          <AgentAllocationView
            browserOnly={browserOnly}
            stored={stored}
            defaults={status.defaults ?? { ...EMPTY_ALLOCATION, seats: { ...EMPTY_ALLOCATION.seats, leadMain: EMPTY_SEAT } }}
            recommendedModels={status.recommendedModels ?? null}
            models={models}
            onSave={(next) => void save(next)}
            defaultsUpdate={status.defaultsUpdate ?? null}
            updatingDefaults={updatingDefaults}
            onAdoptDefaults={() => void adoptDefaults()}
            onDismissDefaultsUpdate={() => void dismissDefaultsUpdate()}
          />
        </>
      ) : (
        <div className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          <span>Loading model assignments…</span>
        </div>
      )}
    </SettingsSection>
  );
}
