// Settings > Models > Agent allocation: which models fill each agent seat. Each seat holds usual
// models (taken in turn by quota room) and reserve models (only when every usual model is out);
// a seat with nothing of its own follows another. The setting itself, its defaults and the text
// agents read at spawn time live in harness/pi-runtime/features/session-link/agent-allocation.mjs.
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronRightIcon, MinusIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import {
  type Allocation,
  type AllocationEffort,
  type AllocationEntry,
  type AllocationRule,
  type AllocationSeat,
  type AgentAllocationStatus,
  rubatoAgentAllocation,
  SEAT_IDS,
  type SeatId,
} from "../../state/rubatoAgentAllocation";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  EMPTY_ALLOCATION,
  EMPTY_SEAT,
  findAllocationModel,
  placeModel,
  replaceRule,
  resolveAllocationModelName,
  ruleSummary,
  SEAT_FOLLOWS,
  SEAT_FULL_NAME,
  seatLists,
  withSeat,
} from "./RubatoAgentAllocation.logic";
import { DEFAULT_CHOICES, EFFORT_LABEL, offeredLevels } from "./RubatoEffortSettings.logic";
import { RubatoGroupedCard, RubatoSettingsGroupSection, RubatoStatusTag } from "./RubatoSettingsPatterns";
import { SettingResetButton, SettingsSection } from "./settingsLayout";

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
};

const SAME_AS: Readonly<Record<SeatId, string>> = {
  leadMain: "Same as Lead main",
  leadLight: "Same as Lead light",
  owner: "Same as Team owner",
  verifier: "Same as Team verifier",
  subagentMain: "Same as Subagent main",
  subagentLight: "Same as Subagent light",
};

const NOT_USED_AS: Readonly<Record<SeatId, string>> = {
  leadMain: "Not used as Lead main",
  leadLight: "Not used as Lead light",
  owner: "Not used as Team owner",
  verifier: "Not used as Team verifier",
  subagentMain: "Not used as Subagent main",
  subagentLight: "Not used as Subagent light",
};

const DEFAULT_EFFORT = "__default__";
const FOLLOW = "follow";
const OWN = "own";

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
  onChange,
}: {
  readonly slug: string;
  readonly effort: AllocationEffort | null;
  readonly models: readonly AllocationModel[];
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
            {level.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function AddModelSelect({
  models,
  taken,
  label = "Add model",
  onAdd,
}: {
  readonly models: readonly AllocationModel[];
  readonly taken: readonly string[];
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
        {addable.map((model) => (
          <SelectItem key={model.slug} value={model.slug}>
            <span className="inline-flex items-center gap-2">
              <ModelIcon slug={model.slug} />
              <span translate="no">{model.name}</span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** A titled list of models with ＋/−, and an effort for each when `onEffort` is given. */
function ModelList({
  title,
  caption,
  entries,
  models,
  taken,
  onAdd,
  onRemove,
  onEffort,
}: {
  readonly title?: string;
  readonly caption?: string;
  readonly entries: readonly AllocationEntry[];
  readonly models: readonly AllocationModel[];
  readonly taken: readonly string[];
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
      <ul className="mt-1">
        {entries.map((entry) => {
          const name = models.find((model) => model.slug === entry.model)?.name ?? entry.model;
          return (
            <li key={entry.model} className="flex min-h-9 items-center gap-2.5">
              <ModelIcon slug={entry.model} />
              <ModelName slug={entry.model} models={models} />
              {onEffort ? (
                <EffortSelect
                  slug={entry.model}
                  effort={entry.effort}
                  models={models}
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
      <div className="flex min-h-8 items-center">
        <AddModelSelect models={models} taken={taken} onAdd={onAdd} />
      </div>
    </div>
  );
}

function SeatEditor({
  seatId,
  stored,
  defaults,
  models,
  onSave,
}: {
  readonly seatId: SeatId;
  readonly stored: Allocation;
  readonly defaults: Allocation;
  readonly models: readonly AllocationModel[];
  readonly onSave: (next: Allocation) => void;
}) {
  const follows = SEAT_FOLLOWS[seatId];
  const own = stored.seats[seatId];
  const seat = seatLists(stored, defaults, seatId);
  const editable = own ?? (follows === null ? seat : null);
  const save = (next: AllocationSeat) => onSave(withSeat(stored, seatId, next));
  const taken = editable ? [...editable.usual, ...editable.reserve].map((entry) => entry.model) : [];
  const remove = (slug: string) =>
    editable &&
    save({
      usual: editable.usual.filter((entry) => entry.model !== slug),
      reserve: editable.reserve.filter((entry) => entry.model !== slug),
    });
  const setEffort = (list: "usual" | "reserve") => (slug: string, effort: AllocationEffort | null) =>
    editable && save({ ...editable, [list]: editable[list].map((entry) => (entry.model === slug ? { ...entry, effort } : entry)) });

  return (
    <>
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
      ) : own === null ? (
        <p className="px-4 pt-2.5 text-[11px] text-muted-foreground">Picked from your connected providers until you change it.</p>
      ) : (
        <div className="flex min-h-8 items-center justify-end gap-1.5 px-4 pt-2">
          <span className="text-[11px] text-muted-foreground">Back to the default from your connected providers</span>
          <SettingResetButton ariaLabel="Reset to default" onClick={() => onSave(withSeat(stored, seatId, null))} />
        </div>
      )}
      {editable ? (
        <>
          <ModelList
            title="Usual models"
            caption="Taken in turn by quota room"
            entries={editable.usual}
            models={models}
            taken={taken}
            onAdd={(slug) => save(placeModel(editable, "usual", { model: slug, effort: null }))}
            onRemove={remove}
            onEffort={setEffort("usual")}
          />
          <ModelList
            title="Reserve models"
            caption="Only when every usual model is out"
            entries={editable.reserve}
            models={models}
            taken={taken}
            onAdd={(slug) => save(placeModel(editable, "reserve", { model: slug, effort: null }))}
            onRemove={remove}
            onEffort={setEffort("reserve")}
          />
        </>
      ) : null}
    </>
  );
}

function TextField({
  value,
  label,
  placeholder,
  onCommit,
}: {
  readonly value: string;
  readonly label: string;
  readonly placeholder?: string;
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
        if (draft.trim() && draft.trim() !== value) onCommit(draft.trim());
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
        <TextField value={rule.text} label="Note" onCommit={(text) => onChange({ ...rule, text })} />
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
  return "Note";
}

function AddRuleSelect({ models, onAdd }: { readonly models: readonly AllocationModel[]; readonly onAdd: (rule: AllocationRule) => void }) {
  const first = models[0]?.slug;
  if (!first) return null;
  const make: Record<string, () => AllocationRule> = {
    fixed: () => ({ kind: "fixed", work: "Design", model: first, effort: null }),
    avoid: () => ({ kind: "avoid", seat: "verifier", models: [first] }),
    approval: () => ({ kind: "approval", models: [first] }),
    note: () => ({ kind: "note", text: "Write what agents should know when they pick a model." }),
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
        <SelectItem value="note">Note</SelectItem>
      </SelectPopup>
    </Select>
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
  const hasUsual = seat.usual.length > 0;
  const hasReserve = seat.reserve.length > 0;
  if (!hasUsual && !hasReserve) {
    return followsLabel ? (
      <RubatoStatusTag tone="accent">{followsLabel}</RubatoStatusTag>
    ) : (
      <span>None</span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {followsLabel ? <RubatoStatusTag tone="accent">{followsLabel}</RubatoStatusTag> : null}
      {seat.usual.map((entry, index) => (
        <span key={`u-${entry.model}-${index}`} className="inline-flex min-w-0 items-center gap-1">
          {index > 0 ? <span className="text-muted-foreground/60">,</span> : null}
          <ModelChip slug={entry.model} name={nameOf(entry.model)} />
        </span>
      ))}
      {hasReserve ? (
        <>
          <span className="shrink-0 text-[11px] text-muted-foreground/70" aria-hidden>
            →
          </span>
          {seat.reserve.map((entry, index) => (
            <span key={`r-${entry.model}-${index}`} className="inline-flex min-w-0 items-center gap-1">
              {index > 0 ? <span className="text-muted-foreground/60">,</span> : null}
              <ModelChip slug={entry.model} name={nameOf(entry.model)} />
            </span>
          ))}
        </>
      ) : null}
    </span>
  );
}

/** The allocation block as it renders, given loaded state; split out so it can be drawn without a server. */
export function AgentAllocationView({
  stored,
  defaults,
  models,
  onSave,
  initiallyOpen = [],
}: {
  readonly stored: Allocation;
  readonly defaults: Allocation;
  readonly models: readonly AllocationModel[];
  readonly onSave: (next: Allocation) => void;
  /** Seat ids, or `rule-<index>`, shown open on first render. */
  readonly initiallyOpen?: readonly string[];
}) {
  const nameOf = (slug: string) => resolveAllocationModelName(slug, models);
  const effortLabel = (effort: string) => EFFORT_LABEL[effort as AllocationEffort] ?? effort;
  const rulesInitiallyOpen = initiallyOpen.some((id) => id.startsWith("rule-"));
  const [rulesOpen, setRulesOpen] = useState(rulesInitiallyOpen);
  const rulesSummary =
    stored.rules.length === 0
      ? "None"
      : stored.rules.length === 1
        ? "1 rule"
        : `${stored.rules.length} rules`;
  return (
    <div className="space-y-7">
      {GROUPS.map((group) => (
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
                <SeatEditor seatId={seatId} stored={stored} defaults={defaults} models={models} onSave={onSave} />
              </DisclosureRow>
            );
          })}
        </RubatoSettingsGroupSection>
      ))}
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
              Exception rules and notes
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
              {stored.rules.map((rule, index) => (
                <DisclosureRow
                  key={`${rule.kind}-${index}`}
                  title={ruleTitle(rule)}
                  subtitle={
                    rule.kind === "fixed" || rule.kind === "approval" ? (
                      RULE_TEXT[rule.kind]
                    ) : rule.kind === "note" ? (
                      <span translate="no">{rule.text}</span>
                    ) : undefined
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
}: {
  readonly environmentId: EnvironmentId | null;
  readonly models: readonly AllocationModel[];
}) {
  const [status, setStatus] = useState<AgentAllocationStatus | null>(null);
  const [stored, setStored] = useState<Allocation | null>(null);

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

  return (
    <SettingsSection id="rubato-agent-allocation" title="Agent allocation" variant="plain">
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
            models={models}
            onSave={(next) => void save(next)}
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
